import type { ActionCliField } from './fieldCompiler';

/** Literal words and caller slots, shared by compiled and published commands. */
export type ActionCliCommandPattern = readonly (string | ActionCliField)[];

export type ActionCliCommandPathDeclaration = Readonly<{
  actionId: string;
  path: readonly string[];
  visibility: 'canonical' | 'alias' | 'hidden';
  pattern: ActionCliCommandPattern;
}>;

export function actionCliCommandPattern<T>(command: Readonly<{
  path: readonly string[];
  positionalsBeforeLastSegment: readonly T[];
}>): readonly (string | T)[] {
  return [...command.path.slice(0, -1), ...command.positionalsBeforeLastSegment, command.path.at(-1)!];
}

type IndexedEntry<T> = Readonly<{ command: T; index: number }>;
type RootPatternIndex = Readonly<{
  byRoot: ReadonlyMap<string, readonly IndexedEntry<unknown>[]>;
  wildcards: readonly IndexedEntry<unknown>[];
}>;

const rootPatternIndexCache = new WeakMap<readonly unknown[], RootPatternIndex>();

function getRootPatternIndex<T extends Readonly<{ pattern: ActionCliCommandPattern }>>(
  commands: readonly T[],
): RootPatternIndex {
  const cached = rootPatternIndexCache.get(commands);
  if (cached) return cached;
  const byRoot = new Map<string, IndexedEntry<T>[]>();
  const wildcards: IndexedEntry<T>[] = [];
  for (let i = 0; i < commands.length; i += 1) {
    const command = commands[i]!;
    const first = command.pattern[0];
    const entry: IndexedEntry<T> = { command, index: i };
    if (typeof first === 'string') {
      const bucket = byRoot.get(first);
      if (bucket) bucket.push(entry);
      else byRoot.set(first, [entry]);
    } else {
      wildcards.push(entry);
    }
  }
  const built: RootPatternIndex = { byRoot, wildcards };
  rootPatternIndexCache.set(commands, built);
  return built;
}

/** O(bucket) lookup of commands starting with `root` (plus any wildcard-root commands). */
export function listActionCliCommandsByRoot<T extends Readonly<{ pattern: ActionCliCommandPattern }>>(
  commands: readonly T[],
  root: string,
): readonly T[] {
  const index = getRootPatternIndex(commands);
  const bucket = index.byRoot.get(root) as readonly IndexedEntry<T>[] | undefined;
  const wildcards = index.wildcards as readonly IndexedEntry<T>[];
  if (!bucket && wildcards.length === 0) return Object.freeze([]);
  if (wildcards.length === 0) return bucket!.map((entry) => entry.command);
  if (!bucket) return wildcards.map((entry) => entry.command);
  const merged = [...bucket, ...wildcards].sort((left, right) => left.index - right.index);
  return merged.map((entry) => entry.command);
}

function patternMatchesWords(words: readonly string[], pattern: ActionCliCommandPattern): boolean {
  for (let i = 0; i < pattern.length; i += 1) {
    const segment = pattern[i];
    const word = words[i];
    if (typeof segment === 'string') {
      if (word !== segment) return false;
    } else if (!word || word.startsWith('-')) {
      return false;
    }
  }
  return true;
}

/** The longest canonical friendly pattern that prefixes the supplied words. */
export function findActionCliCommandPattern<T extends Readonly<{ pattern: ActionCliCommandPattern }>>(
  words: readonly string[], commands: readonly T[],
): T | null {
  if (words.length === 0 || commands.length === 0) return null;
  const index = getRootPatternIndex(commands);
  const bucket = index.byRoot.get(words[0]!) as readonly IndexedEntry<T>[] | undefined;
  const wildcards = index.wildcards as readonly IndexedEntry<T>[];
  let best: T | null = null;
  let bestLength = -1;
  let bestIndex = Number.POSITIVE_INFINITY;

  const scanBucket = (entries: readonly IndexedEntry<T>[] | undefined): void => {
    if (!entries) return;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const pattern = entry.command.pattern;
      if (pattern.length > words.length) continue;
      if (pattern.length < bestLength) continue;
      if (pattern.length === bestLength && entry.index > bestIndex) continue;
      if (!patternMatchesWords(words, pattern)) continue;
      best = entry.command;
      bestLength = pattern.length;
      bestIndex = entry.index;
    }
  };

  scanBucket(bucket);
  if (wildcards.length > 0) scanBucket(wildcards);
  return best;
}

function committedMatchesPatternPrefix(
  committed: readonly string[],
  pattern: ActionCliCommandPattern,
): boolean {
  if (pattern.length <= committed.length) return false;
  for (let i = 0; i < committed.length; i += 1) {
    const segment = pattern[i];
    const word = committed[i]!;
    if (segment === undefined) return false;
    if (typeof segment === 'string') {
      if (segment !== word) return false;
    } else if (word.startsWith('-')) {
      return false;
    }
  }
  return true;
}

/** Next literal words only; caller fields and their values stay compiler-owned. */
export function resolveActionCliCommandPathCompletionCandidates(params: Readonly<{
  commands: readonly Pick<ActionCliCommandPathDeclaration, 'visibility' | 'pattern'>[];
  committed: readonly string[];
  prefix: string;
}>): readonly string[] {
  const candidates = new Set<string>();
  const { commands, committed, prefix } = params;
  if (commands.length === 0) return Object.freeze([]);

  const scan = (list: readonly Pick<ActionCliCommandPathDeclaration, 'visibility' | 'pattern'>[]) => {
    for (let i = 0; i < list.length; i += 1) {
      const command = list[i]!;
      if (command.visibility === 'hidden') continue;
      if (!committedMatchesPatternPrefix(committed, command.pattern)) continue;
      const next = command.pattern[committed.length];
      if (typeof next === 'string' && next.startsWith(prefix)) candidates.add(next);
    }
  };

  if (committed.length === 0) {
    scan(commands);
  } else {
    const index = getRootPatternIndex(commands);
    const bucket = index.byRoot.get(committed[0]!) as readonly IndexedEntry<Pick<ActionCliCommandPathDeclaration, 'visibility' | 'pattern'>>[] | undefined;
    if (bucket) {
      for (let i = 0; i < bucket.length; i += 1) {
        const command = bucket[i]!.command;
        if (command.visibility === 'hidden') continue;
        if (!committedMatchesPatternPrefix(committed, command.pattern)) continue;
        const next = command.pattern[committed.length];
        if (typeof next === 'string' && next.startsWith(prefix)) candidates.add(next);
      }
    }
    const wildcards = index.wildcards as readonly IndexedEntry<Pick<ActionCliCommandPathDeclaration, 'visibility' | 'pattern'>>[];
    for (let i = 0; i < wildcards.length; i += 1) {
      const command = wildcards[i]!.command;
      if (command.visibility === 'hidden') continue;
      if (!committedMatchesPatternPrefix(committed, command.pattern)) continue;
      const next = command.pattern[committed.length];
      if (typeof next === 'string' && next.startsWith(prefix)) candidates.add(next);
    }
  }
  return Object.freeze([...candidates].sort());
}
