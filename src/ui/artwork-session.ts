import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import type { BackupRestoreResult, StickerAsset, StudioCommand, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayArtworkMeta } from '../render/replay-player';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../storage/backup-codec';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';

const SNAPSHOT_DEBOUNCE_MS = 2500;

/**
 * Coordinates Safari-safe eager command persistence, 2.5s active-stroke-deferred thumbnail
 * snapshots, lazy custom asset hydration, artwork loading, and atomic JSON backups.
 */
export class ArtworkSessionManager {
  private snapshotTimer = 0;
  private snapshotEpoch = 0;
  private flushingCount = 0;

  constructor(
    private db: StudioDatabase,
    private stack: CanvasStack
  ) {}

  private registerStickerOrColoring(asset: StickerAsset): void {
    if (asset.id.startsWith('custom-coloring-')) {
      this.stack.registerCustomColoringAsset(asset);
    } else {
      this.stack.registerCustomSticker(asset);
    }
  }

  async hydrateCustomAssets(): Promise<void> {
    try {
      const [stickers, patterns] = await Promise.all([
        this.db.listVisibleStickers(),
        this.db.listVisiblePatterns(),
      ]);
      for (const s of stickers) this.registerStickerOrColoring(s);
      for (const p of patterns) this.stack.setActivePattern(p.id, p);
      this.stack.setActivePattern(null);
    } catch {
      // Ignore in storage-restricted contexts
    }
  }

  async hydrateAssetsForCommands(
    commands: readonly StudioCommand[],
    coloringSheetId?: string | null,
    referencedAssetIds?: readonly string[]
  ): Promise<void> {
    const neededStickerIds = new Set<string>();
    const neededPatternIds = new Set<string>();
    if (coloringSheetId?.startsWith('custom-coloring-')) neededStickerIds.add(coloringSheetId);
    for (const id of referencedAssetIds ?? []) {
      if (id.startsWith('pat-') || id.startsWith('custom-pat-')) neededPatternIds.add(id);
      else neededStickerIds.add(id);
    }
    for (const cmd of commands) {
      if (cmd.kind === 'place_sticker') neededStickerIds.add(cmd.instance.assetId);
      else if (cmd.kind === 'set_coloring' && cmd.pageId?.startsWith('custom-coloring-')) {
        neededStickerIds.add(cmd.pageId);
      } else if (cmd.kind === 'pattern_fill' || (cmd.kind === 'stroke' && cmd.patternId)) {
        const pid = cmd.kind === 'pattern_fill' ? cmd.patternId : cmd.patternId;
        if (pid) neededPatternIds.add(pid);
      }
    }

    const missingStickers = [...neededStickerIds].filter((id) => !this.stack.stickers.getCustomAsset(id));
    await Promise.all(
      missingStickers.map(async (id) => {
        try {
          const asset = await this.db.getStickerAsset(id);
          if (asset) this.registerStickerOrColoring(asset);
        } catch {
          // Non-fatal
        }
      })
    );

    const missingPatterns = [...neededPatternIds].filter((id) => !this.stack.customPatternTiles.has(id));
    if (missingPatterns.length > 0) {
      try {
        const allPatterns = await this.db.listAllPatterns();
        for (const pat of allPatterns) {
          if (neededPatternIds.has(pat.id)) {
            this.stack.setActivePattern(pat.id, pat);
          }
        }
        this.stack.setActivePattern(null);
      } catch {
        // Non-fatal
      }
    }
  }

  async persistCommand(artworkId: string, cmd: StudioCommand, prefs: StudioPreferences): Promise<number> {
    const dims = this.stack.getDimensions();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const startEpoch = this.snapshotEpoch;
    const count = await this.db.appendReplayCommand(artworkId, cmd, 1337, {
      width: dims.width,
      height: dims.height,
      layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
      paperId: this.stack.getActivePaper(),
      coloringSheetId,
    });
    if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
      this.scheduleSnapshotSave(artworkId, prefs);
    }
    return count;
  }

  async syncReplayCommands(
    artworkId: string,
    commands: readonly StudioCommand[],
    prefs: StudioPreferences
  ): Promise<number> {
    const startEpoch = this.snapshotEpoch;
    try {
      const dims = this.stack.getDimensions();
      const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
      const count = await this.db.saveReplayCommands(artworkId, commands, 1337, {
        width: dims.width,
        height: dims.height,
        layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
        paperId: this.stack.getActivePaper(),
        coloringSheetId,
      });
      if (this.flushingCount === 0 && this.snapshotEpoch === startEpoch) {
        this.scheduleSnapshotSave(artworkId, prefs);
      }
      return count;
    } catch {
      return commands.length;
    }
  }

  cancelPendingSnapshot(): void {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
    this.snapshotEpoch += 1;
  }

  scheduleSnapshotSave(artworkId: string, prefs: StudioPreferences): void {
    this.cancelPendingSnapshot();
    const epoch = this.snapshotEpoch;
    this.snapshotTimer = window.setTimeout(() => {
      if (epoch !== this.snapshotEpoch) return;
      if (this.stack.getActiveStrokeCount() > 0) {
        this.scheduleSnapshotSave(artworkId, prefs);
        return;
      }
      void this.flushSnapshotNow(artworkId, prefs);
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  async flushSnapshotNow(artworkId: string, prefs: StudioPreferences): Promise<void> {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
    const epoch = ++this.snapshotEpoch;
    this.flushingCount += 1;
    try {
      const dims = this.stack.getDimensions();
      const paperId = this.stack.getActivePaper();
      const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
      const refs = new Set<string>();
      for (const inst of this.stack.stickers.getInstances()) {
        refs.add(inst.assetId);
      }
      const pat = this.stack.getActivePatternId();
      if (pat) refs.add(pat);
      const snaps = await this.stack.captureSnapshotBuffers();
      if (!snaps || epoch !== this.snapshotEpoch) return;
      await this.db.saveArtworkSnapshot(artworkId, snaps.thumbnailBytes, snaps.compositeBytes, paperId, {
        width: dims.width,
        height: dims.height,
        layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
        coloringSheetId,
        referencedAssetIds: Array.from(refs),
      });
    } catch {
      // Non-fatal in private browsing without IDB
    } finally {
      this.flushingCount = Math.max(0, this.flushingCount - 1);
    }
  }

  async enforceStorageQuotaGuard(): Promise<void> {
    try {
      await this.db.purgeExpiredDeletedArtworks(7 * 24 * 3600 * 1000);
      const est = await this.db.getStorageEstimate();
      if (est.ratio > 0.8) {
        await this.db.purgeExpiredDeletedArtworks(0);
      }
    } catch {
      // Non-fatal fallback
    }
  }

  async loadReplayPayload(artworkId: string): Promise<{
    replay: NonNullable<Awaited<ReturnType<StudioDatabase['getReplay']>>>;
    meta: ReplayArtworkMeta;
  } | null> {
    const [replay, artMeta, stickers, patterns] = await Promise.all([
      this.db.getReplay(artworkId),
      this.db.getArtworkMeta(artworkId),
      this.db.listAllStickers(),
      this.db.listAllPatterns(),
    ]);
    if (!replay) return null;
    return {
      replay,
      meta: {
        width: artMeta?.width,
        height: artMeta?.height,
        paperId: artMeta?.paperId,
        coloringSheetId: artMeta?.coloringSheetId,
        layerCount: artMeta?.layerCount,
        customStickers: stickers,
        customPatterns: patterns,
      },
    };
  }

  async exportBackupJson(prefs: StudioPreferences): Promise<string> {
    const records = await this.db.exportAllRecords();
    return serializeStudioBackup({
      preferences: prefs,
      artworks: records.artworks,
      replays: records.replays,
      stickers: records.stickers,
      patterns: records.patterns,
    });
  }

  async importBackupJson(
    jsonText: string,
    onApplyPreferences: (prefs: StudioPreferences) => void
  ): Promise<BackupRestoreResult> {
    const parsed = parseAndValidateStudioBackup(jsonText);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error, artworks: 0, stickers: 0, patterns: 0 };
    }
    await this.db.replaceAllRecordsAtomic({
      artworks: parsed.artworks,
      replays: parsed.replays,
      stickers: parsed.stickers,
      patterns: parsed.patterns,
      preferences: parsed.preferences,
    });
    savePreferences(parsed.preferences);
    onApplyPreferences(parsed.preferences);
    await this.hydrateCustomAssets();
    return {
      ok: true,
      artworks: parsed.artworks.length,
      stickers: parsed.stickers.length,
      patterns: parsed.patterns.length,
    };
  }
}
