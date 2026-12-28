type TurnDiffOutput = {
  unified_diff?: string;
  files?: Array<{
    file_path: string;
    unified_diff?: string;
    oldText?: string;
    newText?: string;
    description?: string;
    confidence?: 'best_effort';
  }>;
};

type TextDiffSignal = Readonly<{
  filePath: string;
  oldText: string;
  newText: string;
  unifiedDiff?: string;
  textIsFragment?: boolean;
  description?: string;
}>;

type UnifiedDiffSignal = Readonly<{
  filePath?: string;
  unifiedDiff: string;
  description?: string;
}>;

type UnifiedDiffSnapshotSignal = Readonly<{
  unifiedDiff: string;
}>;

type Entry =
  | Readonly<{
      kind: 'text';
      filePath: string;
      oldText: string;
      newText: string;
      unifiedDiff?: string;
      textIsFragment?: boolean;
      description?: string;
      order: number;
    }>
  | Readonly<{
      kind: 'unified';
      filePath: string;
      unifiedDiff: string;
      description?: string;
      order: number;
    }>
  | Readonly<{
      kind: 'fragments';
      filePath: string;
      fragments: string[];
      description?: string;
      order: number;
    }>;

function readObservedFragment(signal: Pick<TextDiffSignal, 'oldText' | 'newText' | 'unifiedDiff'>): string {
  return signal.unifiedDiff ?? [
    '@@',
    ...signal.oldText.split('\n').map(line => `-${line}`),
    ...signal.newText.split('\n').map(line => `+${line}`),
  ].join('\n');
}

export type TurnDiffEmitterOptions = Readonly<{
  /**
   * When enabled, `observeUnifiedDiffSnapshot()` stores a single `unified_diff` snapshot for the
   * whole turn. This is appropriate for providers like Codex that emit turn-level unified diffs.
   *
   * When disabled, snapshot signals are ignored.
   */
  snapshotUnifiedDiff?: boolean;
}>;

/**
 * Shared "turn diff" coalescer.
 *
 * Goal: emit a reliable per-turn representation of file changes:
 * - Prefer net text diffs (old/new full text pairs) when available.
 * - Retain separate observations as best effort when a net edit cannot be established.
 * - Optionally keep a single turn-level unified diff snapshot for snapshot providers.
 */
export class TurnDiffEmitter {
  private readonly snapshotUnifiedDiff: boolean;
  private orderCounter = 0;
  private readonly byFilePath = new Map<string, Entry>();
  private unifiedSnapshot: string | null = null;

  constructor(opts?: TurnDiffEmitterOptions) {
    this.snapshotUnifiedDiff = opts?.snapshotUnifiedDiff === true;
  }

  beginTurn(): void {
    this.orderCounter = 0;
    this.byFilePath.clear();
    this.unifiedSnapshot = null;
  }

  observeTextDiff(signal: TextDiffSignal): void {
    const filePath = signal.filePath.trim();
    if (!filePath) return;

    const existing = this.byFilePath.get(filePath);
    const order = existing?.order ?? this.orderCounter++;
    const description = signal.description ?? existing?.description;
    if (existing?.kind === 'text') {
      if (existing.oldText === signal.oldText && existing.newText === signal.newText
        && existing.unifiedDiff === signal.unifiedDiff && existing.textIsFragment === signal.textIsFragment) return;

      if (!existing.textIsFragment && !signal.textIsFragment && existing.newText === signal.oldText) {
        this.byFilePath.set(filePath, {
          kind: 'text', filePath, order, description, oldText: existing.oldText, newText: signal.newText,
        });
        return;
      }
    }

    if (existing?.kind === 'text' || existing?.kind === 'fragments') {
      const fragments = existing.kind === 'text' ? [readObservedFragment(existing)] : existing.fragments;
      fragments.push(readObservedFragment(signal));
      this.byFilePath.set(filePath, { kind: 'fragments', filePath, order, description, fragments });
      return;
    }

    // A real text observation supersedes a unified-only placeholder.
    this.byFilePath.set(filePath, { ...signal, kind: 'text', filePath, order, description });
  }

  observeUnifiedDiff(signal: UnifiedDiffSignal): void {
    const rawPath = signal.filePath?.trim() ?? '';
    const filePath = rawPath;
    if (!filePath) return;

    const existing = this.byFilePath.get(filePath);
    // Preserve text observations and accumulated fragments over unified-only fallback.
    if (existing && existing.kind !== 'unified') return;

    if (!existing) {
      this.byFilePath.set(filePath, {
        kind: 'unified',
        filePath,
        unifiedDiff: signal.unifiedDiff,
        description: signal.description,
        order: this.orderCounter++,
      });
      return;
    }

    if (existing.kind === 'unified' && existing.unifiedDiff === signal.unifiedDiff) return;
    this.byFilePath.set(filePath, {
      kind: 'unified',
      filePath,
      unifiedDiff: signal.unifiedDiff,
      description: signal.description ?? existing.description,
      order: existing.order,
    });
  }

  observeUnifiedDiffSnapshot(signal: UnifiedDiffSnapshotSignal): void {
    if (!this.snapshotUnifiedDiff) return;
    if (this.unifiedSnapshot === signal.unifiedDiff) return;
    this.unifiedSnapshot = signal.unifiedDiff;
  }

  flushTurn(): TurnDiffOutput {
    const snapshot = this.unifiedSnapshot;
    const entries = Array.from(this.byFilePath.values()).sort((a, b) => a.order - b.order);

    this.byFilePath.clear();
    this.unifiedSnapshot = null;

    if (entries.length > 0) {
      return {
        files: entries.map((entry) => {
          if (entry.kind === 'text') {
            return {
              file_path: entry.filePath,
              oldText: entry.oldText,
              newText: entry.newText,
              ...(entry.unifiedDiff ? { unified_diff: entry.unifiedDiff } : {}),
              ...(entry.description ? { description: entry.description } : {}),
            };
          }
          return {
            file_path: entry.filePath,
            ...(entry.kind === 'fragments'
              ? {
                  unified_diff: entry.fragments.map(fragment => fragment.endsWith('\n') ? fragment : `${fragment}\n`).join(''),
                  confidence: 'best_effort' as const,
                }
              : { unified_diff: entry.unifiedDiff }),
            ...(entry.description ? { description: entry.description } : {}),
          };
        }),
      };
    }

    if (snapshot && snapshot.trim().length > 0) {
      return { unified_diff: snapshot };
    }

    return {};
  }
}
