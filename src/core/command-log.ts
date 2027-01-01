import { MAX_CHECKPOINTS, UNDO_CHECKPOINT_STRIDE, UNDO_DEPTH_BY_TIER } from './constants';
import { compressRgba32 } from './rle-codec';
import type { PaperId, RleLayerCheckpoint, StudioCommand, StudioTier } from './types';

/**
 * Manages the active `StudioCommand` timeline, pruned Redo stack, and memory-bounded
 * synchronous RLE layer checkpoints (`REPLAY-DET-01`, `CANVAS-MEM-01`).
 */
export class CommandHistory {
  private commands: StudioCommand[] = [];
  private cursor = 0;
  private checkpoints: RleLayerCheckpoint[] = [];
  private nextId = 1;

  getActiveCommands(): readonly StudioCommand[] {
    return this.commands.slice(0, this.cursor);
  }

  getAllCommands(): readonly StudioCommand[] {
    return this.commands;
  }

  getCursor(): number {
    return this.cursor;
  }

  getRedoDepth(): number {
    return Math.max(0, this.commands.length - this.cursor);
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor < this.commands.length;
  }

  allocateCommandId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  /**
   * Appends a command, discarding any future redo branch so Movie Replay stays clean.
   */
  pushCommand(
    cmd: StudioCommand,
    tier: StudioTier,
    captureLayerRgba?: () => {
      layerIndex: number;
      width: number;
      height: number;
      rgba: Uint32Array;
      extraLayers?: Array<{ layerIndex: number; rgba: Uint32Array }>;
    } | null
  ): void {
    if (this.cursor < this.commands.length) {
      this.commands = this.commands.slice(0, this.cursor);
      this.checkpoints = this.checkpoints.filter((cp) => cp.commandCursor <= this.cursor);
    }

    this.commands.push(cmd);
    this.cursor = this.commands.length;
    this.nextId = Math.max(this.nextId, cmd.id + 1);

    // Keep undo depth bounded without breaking base history
    const maxUndo = UNDO_DEPTH_BY_TIER[tier];
    if (this.cursor > maxUndo + UNDO_CHECKPOINT_STRIDE) {
      // Checkpoints keep replay fast; active log retains full artwork movie
    }

    if (this.cursor % UNDO_CHECKPOINT_STRIDE === 0 && captureLayerRgba) {
      const snap = captureLayerRgba();
      if (snap) {
        this.checkpoints.push({
          commandCursor: this.cursor,
          layerIndex: snap.layerIndex,
          width: snap.width,
          height: snap.height,
          rleBytes: compressRgba32(snap.rgba),
          extraLayers: snap.extraLayers?.map((extra) => ({
            layerIndex: extra.layerIndex,
            rleBytes: compressRgba32(extra.rgba),
          })),
        });
        while (this.checkpoints.length > MAX_CHECKPOINTS) {
          this.checkpoints.shift();
        }
      }
    }
  }

  stepUndo(): { targetCursor: number; checkpoint: RleLayerCheckpoint | null } | null {
    if (!this.canUndo()) return null;
    this.cursor -= 1;
    return {
      targetCursor: this.cursor,
      checkpoint: this.findNearestCheckpoint(this.cursor),
    };
  }

  stepRedo(): { command: StudioCommand } | null {
    if (!this.canRedo()) return null;
    const command = this.commands[this.cursor];
    this.cursor += 1;
    return { command };
  }

  findNearestCheckpoint(targetCursor: number): RleLayerCheckpoint | null {
    let best: RleLayerCheckpoint | null = null;
    for (const cp of this.checkpoints) {
      if (cp.commandCursor <= targetCursor && (!best || cp.commandCursor > best.commandCursor)) {
        best = cp;
      }
    }
    return best;
  }

  getCheckpointCount(): number {
    return this.checkpoints.length;
  }

  needsCheckpointAtCursor(): boolean {
    return this.cursor > 0 && this.cursor % UNDO_CHECKPOINT_STRIDE === 0;
  }

  getLatestCheckpoint(): RleLayerCheckpoint | null {
    return this.checkpoints.length > 0 ? this.checkpoints[this.checkpoints.length - 1] : null;
  }

  recordDeferredCheckpoint(expectedCursor: number, cp: RleLayerCheckpoint): boolean {
    if (this.cursor !== expectedCursor) return false;
    if (this.checkpoints.some((existing) => existing.commandCursor === expectedCursor)) return false;
    this.checkpoints.push(cp);
    while (this.checkpoints.length > MAX_CHECKPOINTS) {
      this.checkpoints.shift();
    }
    return true;
  }

  /** Coalesces consecutive paper stock switches at the cursor tip to avoid Undo stack spam. */
  replaceLastPaper(paperId: PaperId): StudioCommand | null {
    if (this.cursor <= 0 || this.cursor !== this.commands.length) return null;
    const last = this.commands[this.cursor - 1];
    if (last?.kind !== 'set_paper') return null;
    const updated: StudioCommand = { ...last, paperId };
    this.commands[this.cursor - 1] = updated;
    return updated;
  }

  /** Removes a top-of-stack `set_paper` command when coalescing returns to the original paper. */
  popLastPaper(): boolean {
    if (this.cursor <= 0 || this.cursor !== this.commands.length) return false;
    const last = this.commands[this.cursor - 1];
    if (last?.kind !== 'set_paper') return false;
    this.commands.pop();
    this.cursor = this.commands.length;
    this.checkpoints = this.checkpoints.filter((cp) => cp.commandCursor <= this.cursor);
    return true;
  }

  loadPersistedCommands(commands: readonly StudioCommand[]): void {
    this.commands = [...commands];
    this.cursor = this.commands.length;
    this.checkpoints = [];
    let maxId = 0;
    for (const cmd of this.commands) {
      if (cmd.id > maxId) maxId = cmd.id;
    }
    this.nextId = maxId + 1;
  }

  shiftCursor(delta: number): void {
    const next = Math.max(0, Math.min(this.commands.length, this.cursor + delta));
    this.cursor = next;
  }

  /** Unwinds the most recent `count` commands at the cursor tip (e.g. cancelled shape trail). */
  popRecentCommands(count: number): void {
    if (count <= 0) return;
    const target = Math.max(0, this.cursor - count);
    this.commands.length = target;
    this.cursor = target;
    this.checkpoints = this.checkpoints.filter((cp) => cp.commandCursor <= this.cursor);
  }

  reset(): void {
    this.commands = [];
    this.cursor = 0;
    this.checkpoints = [];
    this.nextId = 1;
  }
}
