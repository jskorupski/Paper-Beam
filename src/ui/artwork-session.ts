import { MAX_PAINT_LAYERS_BY_TIER } from '../core/constants';
import type { BackupRestoreResult, StudioCommand, StudioPreferences } from '../core/types';
import type { CanvasStack } from '../render/canvas-stack';
import type { ReplayArtworkMeta } from '../render/replay-player';
import { parseAndValidateStudioBackup, serializeStudioBackup } from '../storage/backup-codec';
import { savePreferences } from '../storage/prefs-store';
import type { StudioDatabase } from '../storage/studio-db';

/**
 * Coordinates Safari-safe eager command persistence, 800ms debounced PNG thumbnail/composite
 * snapshots, custom sticker/pattern hydration, artwork loading, and atomic JSON backups.
 */
export class ArtworkSessionManager {
  private snapshotTimer = 0;

  constructor(
    private db: StudioDatabase,
    private stack: CanvasStack
  ) {}

  async hydrateCustomAssets(): Promise<void> {
    try {
      const [stickers, patterns] = await Promise.all([this.db.listAllStickers(), this.db.listAllPatterns()]);
      for (const s of stickers) {
        if (s.id.startsWith('custom-coloring-')) {
          this.stack.registerCustomColoringAsset(s);
        } else {
          this.stack.registerCustomSticker(s);
        }
      }
      for (const p of patterns) {
        this.stack.setActivePattern(p.id, p);
      }
      this.stack.setActivePattern(null);
    } catch {
      // Ignore in storage-restricted contexts
    }
  }

  async persistCommand(artworkId: string, cmd: StudioCommand, prefs: StudioPreferences): Promise<number> {
    const dims = this.stack.getDimensions();
    const coloringSheetId = this.stack.getActiveColoringPageId() ?? undefined;
    const count = await this.db.appendReplayCommand(artworkId, cmd, 1337, {
      width: dims.width,
      height: dims.height,
      layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
      paperId: this.stack.getActivePaper(),
      coloringSheetId,
    });
    this.scheduleSnapshotSave(artworkId, prefs);
    return count;
  }

  async syncReplayCommands(
    artworkId: string,
    commands: readonly StudioCommand[],
    prefs: StudioPreferences
  ): Promise<number> {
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
      this.scheduleSnapshotSave(artworkId, prefs);
      return count;
    } catch {
      return commands.length;
    }
  }

  cancelPendingSnapshot(): void {
    window.clearTimeout(this.snapshotTimer);
    this.snapshotTimer = 0;
  }

  scheduleSnapshotSave(artworkId: string, prefs: StudioPreferences): void {
    this.cancelPendingSnapshot();
    this.snapshotTimer = window.setTimeout(() => {
      void this.flushSnapshotNow(artworkId, prefs);
    }, 800);
  }

  async flushSnapshotNow(artworkId: string, prefs: StudioPreferences): Promise<void> {
    this.cancelPendingSnapshot();
    try {
      // Capture synchronous artboard metadata BEFORE awaiting `toBlob` so quick sheet switches never race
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
      if (!snaps) return;
      await this.db.saveArtworkSnapshot(artworkId, snaps.thumbnailBytes, snaps.compositeBytes, paperId, {
        width: dims.width,
        height: dims.height,
        layerCount: MAX_PAINT_LAYERS_BY_TIER[prefs.tier],
        coloringSheetId,
        referencedAssetIds: Array.from(refs),
      });
      void this.enforceStorageQuotaGuard();
    } catch {
      // Non-fatal in private browsing without IDB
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
    const [replay, artMeta, all] = await Promise.all([
      this.db.getReplay(artworkId),
      this.db.getArtworkMeta(artworkId),
      this.db.exportAllRecords(),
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
        customStickers: all.stickers,
        customPatterns: all.patterns,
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
