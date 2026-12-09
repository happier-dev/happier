import { listActionCliCommandDeclarations } from '@happier-dev/protocol/actions/actionSpecs';
import { actionCliCommandPattern, findActionCliCommandPattern } from './commandPatterns';
import {
  actionCliCommandUsagePath,
  compileActionCliCommandSet as compileActionCliCommandSetFromDeclarations,
  compileActionCliFields,
  compileActionCliFieldsFromJsonSchema,
  type ActionCliCommandDeclaration,
  type ActionCliField,
  type ActionCliFieldKind,
  type CompiledActionCliCommand,
  type CompiledActionCliCommandDiagnostic,
  type CompiledActionCliCommandSet,
  type CompiledActionCliFields,
} from './compileSingleCommand';

export {
  actionCliCommandPattern,
  actionCliCommandUsagePath,
  compileActionCliFields,
  compileActionCliFieldsFromJsonSchema,
};
export type {
  ActionCliCommandDeclaration,
  ActionCliField,
  ActionCliFieldKind,
  CompiledActionCliCommand,
  CompiledActionCliCommandDiagnostic,
  CompiledActionCliCommandSet,
  CompiledActionCliFields,
};

/**
 * One descriptor per declared friendly path. Dispatch, help, completion and
 * execution all read this same object, so a flag cannot exist in help without
 * existing in the parser.
 *
 * Compilation is per spec, not per surface: one Action whose schema cannot be
 * projected is reported as a diagnostic and skipped, so an unrelated command a
 * user types still exists.
 */
export function compileActionCliCommandSet(
  declarations: ReturnType<typeof listActionCliCommandDeclarations> = listActionCliCommandDeclarations(),
): CompiledActionCliCommandSet {
  return compileActionCliCommandSetFromDeclarations(declarations);
}

export function compileActionCliCommands(
  declarations: ReturnType<typeof listActionCliCommandDeclarations> = listActionCliCommandDeclarations(),
): readonly CompiledActionCliCommand[] {
  return compileActionCliCommandSet(declarations).commands;
}

let compiledCommandsCache: CompiledActionCliCommandSet | null = null;
let declarationsByRootCache: ReadonlyMap<string, readonly ActionCliCommandDeclaration[]> | null = null;
const singleDeclarationCompileCache = new WeakMap<ActionCliCommandDeclaration, CompiledActionCliCommand | null>();
const compiledPatternIndexCache = new WeakMap<
  readonly CompiledActionCliCommand[],
  ReadonlyMap<string, readonly Readonly<{ command: CompiledActionCliCommand; pattern: readonly (string | ActionCliField)[] }>[]>
>();

function getDeclarationsByRoot(): ReadonlyMap<string, readonly ActionCliCommandDeclaration[]> {
  if (declarationsByRootCache) return declarationsByRootCache;
  const byRoot = new Map<string, ActionCliCommandDeclaration[]>();
  for (const declaration of listActionCliCommandDeclarations()) {
    const root = declaration.binding.path[0]!;
    const bucket = byRoot.get(root);
    if (bucket) bucket.push(declaration);
    else byRoot.set(root, [declaration]);
  }
  declarationsByRootCache = byRoot;
  return byRoot;
}

function compileSingleDeclarationCached(declaration: ActionCliCommandDeclaration): CompiledActionCliCommand | null {
  if (singleDeclarationCompileCache.has(declaration)) {
    return singleDeclarationCompileCache.get(declaration) ?? null;
  }
  const compiled = compileActionCliCommandSetFromDeclarations([declaration]).commands[0] ?? null;
  singleDeclarationCompileCache.set(declaration, compiled);
  return compiled;
}

function declarationPatternMatchesWords(
  words: readonly string[],
  declaration: ActionCliCommandDeclaration,
): number {
  const { path, positionalsBeforeLastSegment } = declaration.binding;
  const beforeCount = positionalsBeforeLastSegment?.length ?? 0;
  const prefixCount = path.length - 1;
  const patternLength = path.length + beforeCount;
  if (patternLength > words.length) return -1;
  for (let i = 0; i < prefixCount; i += 1) {
    if (words[i] !== path[i]) return -1;
  }
  for (let i = 0; i < beforeCount; i += 1) {
    const word = words[prefixCount + i];
    if (!word || word.startsWith('-')) return -1;
  }
  if (words[prefixCount + beforeCount] !== path[prefixCount]) return -1;
  return patternLength;
}

function getCompiledPatternIndex(
  commands: readonly CompiledActionCliCommand[],
): ReadonlyMap<string, readonly Readonly<{ command: CompiledActionCliCommand; pattern: readonly (string | ActionCliField)[] }>[]> {
  const index = compiledPatternIndexCache.get(commands);
  if (index) return index;
  const byRoot = new Map<string, Array<Readonly<{ command: CompiledActionCliCommand; pattern: readonly (string | ActionCliField)[] }>>>();
  for (const command of commands) {
    const pattern = actionCliCommandPattern(command);
    const root = typeof pattern[0] === 'string' ? pattern[0] : '';
    const bucket = byRoot.get(root);
    const entry = { command, pattern };
    if (bucket) bucket.push(entry);
    else byRoot.set(root, [entry]);
  }
  compiledPatternIndexCache.set(commands, byRoot);
  return byRoot;
}

/** The live compiled command set for this binary. */
export function listCompiledActionCliCommands(): readonly CompiledActionCliCommand[] {
  compiledCommandsCache ??= compileActionCliCommandSet();
  return compiledCommandsCache.commands;
}

/** Declared commands under `path` compiled lazily when the full set is not yet materialized. */
export function listCompiledActionCliCommandsForRoot(
  path: readonly string[],
): readonly CompiledActionCliCommand[] {
  if (compiledCommandsCache) {
    return compiledCommandsCache.commands.filter((command) => (
      command.visibility !== 'hidden'
      && command.path.length >= path.length
      && path.every((segment, index) => command.path[index] === segment)
    ));
  }
  const candidates = path.length > 0
    ? (getDeclarationsByRoot().get(path[0]!) ?? [])
    : listActionCliCommandDeclarations();
  const compiled: CompiledActionCliCommand[] = [];
  for (const declaration of candidates) {
    if (
      declaration.binding.visibility === 'hidden'
      || declaration.binding.path.length < path.length
      || !path.every((segment, index) => declaration.binding.path[index] === segment)
    ) {
      continue;
    }
    const command = compileSingleDeclarationCached(declaration);
    if (command) compiled.push(command);
  }
  return compiled;
}

/** Declared commands this binary could not compile, with the exact reason each was skipped. */
export function listCompiledActionCliCommandDiagnostics(): readonly CompiledActionCliCommandDiagnostic[] {
  compiledCommandsCache ??= compileActionCliCommandSet();
  return compiledCommandsCache.diagnostics;
}

/** The longest declared friendly pattern that prefixes `words`, or `null`. */
export function findCompiledActionCliCommand(
  words: readonly string[],
  commands?: readonly CompiledActionCliCommand[],
): CompiledActionCliCommand | null {
  if (words.length === 0) return null;
  const resolvedCommands = commands ?? compiledCommandsCache?.commands;
  if (resolvedCommands) {
    const byRoot = getCompiledPatternIndex(resolvedCommands);
    const bucket = byRoot.get(words[0]!);
    const wildcardBucket = byRoot.get('');
    if (!bucket && !wildcardBucket) return null;
    const candidates = bucket && wildcardBucket ? [...bucket, ...wildcardBucket] : (bucket ?? wildcardBucket!);
    return findActionCliCommandPattern(words, candidates)?.command ?? null;
  }
  const declarations = getDeclarationsByRoot().get(words[0]!);
  if (!declarations || declarations.length === 0) return null;
  const matches: Array<Readonly<{ declaration: ActionCliCommandDeclaration; length: number }>> = [];
  for (const declaration of declarations) {
    const length = declarationPatternMatchesWords(words, declaration);
    if (length >= 0) matches.push({ declaration, length });
  }
  if (matches.length === 0) return null;
  // Preserve first-wins tie breaking on equal pattern length, matching findActionCliCommandPattern.
  matches.sort((left, right) => right.length - left.length);
  for (const match of matches) {
    const compiled = compileSingleDeclarationCached(match.declaration);
    if (compiled) return compiled;
  }
  return null;
}
