import { createRequire } from 'node:module';
import { BUNDLED_ACTION_CLI_COMMAND_ROOTS } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { actionCliCommandPattern, findActionCliCommandPattern, listActionCliCommandsByRoot } from './commandPatterns';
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

type ActionSpecsCliDeclarationsModule = Readonly<{
  listActionCliCommandDeclarations: () => readonly ActionCliCommandDeclaration[];
}>;

let actionSpecsCliDeclarationsModule: ActionSpecsCliDeclarationsModule | null = null;

function loadActionCliCommandDeclarations(): readonly ActionCliCommandDeclaration[] {
  actionSpecsCliDeclarationsModule ??= createRequire(import.meta.url)(
    '@happier-dev/protocol/actions/actionSpecs',
  ) as ActionSpecsCliDeclarationsModule;
  return actionSpecsCliDeclarationsModule.listActionCliCommandDeclarations();
}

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
  declarations: readonly ActionCliCommandDeclaration[] = loadActionCliCommandDeclarations(),
): CompiledActionCliCommandSet {
  return compileActionCliCommandSetFromDeclarations(declarations);
}

export function compileActionCliCommands(
  declarations: readonly ActionCliCommandDeclaration[] = loadActionCliCommandDeclarations(),
): readonly CompiledActionCliCommand[] {
  return compileActionCliCommandSet(declarations).commands;
}

let compiledCommandsCache: CompiledActionCliCommandSet | null = null;
let declarationsByRootCache: ReadonlyMap<string, readonly ActionCliCommandDeclaration[]> | null = null;
const singleDeclarationCompileCache = new WeakMap<ActionCliCommandDeclaration, CompiledActionCliCommand | null>();
const asyncSingleCommandCompileCache = new Map<string, CompiledActionCliCommand | null>();
const compiledPatternIndexCache = new WeakMap<
  readonly CompiledActionCliCommand[],
  ReadonlyMap<string, readonly Readonly<{ command: CompiledActionCliCommand; pattern: readonly (string | ActionCliField)[] }>[]>
>();

function getDeclarationsByRoot(): ReadonlyMap<string, readonly ActionCliCommandDeclaration[]> {
  if (declarationsByRootCache) return declarationsByRootCache;
  const byRoot = new Map<string, ActionCliCommandDeclaration[]>();
  for (const declaration of loadActionCliCommandDeclarations()) {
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
  if (path.length > 0 && !Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, path[0]!)) {
    return Object.freeze([]);
  }
  const candidates = path.length > 0
    ? (getDeclarationsByRoot().get(path[0]!) ?? [])
    : loadActionCliCommandDeclarations();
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
  const root = words[0]!;
  if (!Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root)) return null;
  const route = BUNDLED_ACTION_CLI_COMMAND_ROOTS[root]!;
  if (route.secondWords && !route.secondWords.includes(words[1] ?? '')) return null;
  const declarations = getDeclarationsByRoot().get(root);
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

/**
 * Async single-command lookup routed through generated CLI paths and per-family
 * `@happier-dev/protocol/actions/actionSpecsAsync` without loading monolithic `actionSpecs`.
 */
export async function findCompiledActionCliCommandAsync(
  words: readonly string[],
  commands?: readonly CompiledActionCliCommand[],
): Promise<CompiledActionCliCommand | null> {
  if (words.length === 0) return null;
  const resolvedCommands = commands ?? compiledCommandsCache?.commands;
  if (resolvedCommands) {
    return findCompiledActionCliCommand(words, resolvedCommands);
  }
  const root = words[0]!;
  if (!Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, root)) return null;
  const route = BUNDLED_ACTION_CLI_COMMAND_ROOTS[root]!;
  if (route.secondWords && !route.secondWords.includes(words[1] ?? '')) return null;
  const { BUNDLED_ACTION_CLI_COMMAND_PATHS } = await import(
    '@/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths'
  );
  const matched = findActionCliCommandPattern(words, BUNDLED_ACTION_CLI_COMMAND_PATHS);
  if (!matched) return null;
  const cacheKey = `${matched.actionId}\0${matched.path.join('\0')}`;
  if (asyncSingleCommandCompileCache.has(cacheKey)) {
    return asyncSingleCommandCompileCache.get(cacheKey) ?? null;
  }
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const spec = await loadActionSpecAsync(matched.actionId);
  const binding = spec?.cli?.commands?.find((candidate) => (
    candidate.path.length === matched.path.length
    && candidate.path.every((segment, index) => segment === matched.path[index])
  ));
  if (!spec || !binding) {
    asyncSingleCommandCompileCache.set(cacheKey, null);
    return null;
  }
  const compiled = compileActionCliCommandSetFromDeclarations([{ spec, binding }]).commands[0] ?? null;
  asyncSingleCommandCompileCache.set(cacheKey, compiled);
  return compiled;
}

/**
 * Async root-scoped command compilation routed through generated CLI paths and
 * per-family `@happier-dev/protocol/actions/actionSpecsAsync` without loading monolithic `actionSpecs`.
 */
export async function listCompiledActionCliCommandsForRootAsync(
  path: readonly string[],
): Promise<readonly CompiledActionCliCommand[]> {
  if (compiledCommandsCache) {
    return listCompiledActionCliCommandsForRoot(path);
  }
  if (path.length > 0 && !Object.hasOwn(BUNDLED_ACTION_CLI_COMMAND_ROOTS, path[0]!)) {
    return Object.freeze([]);
  }
  const { BUNDLED_ACTION_CLI_COMMAND_PATHS } = await import(
    '@/plugins/projection/registry/sources/generatedBundledActionCliCommandPaths'
  );
  const scopedPaths = path.length > 0
    ? listActionCliCommandsByRoot(BUNDLED_ACTION_CLI_COMMAND_PATHS, path[0]!)
    : BUNDLED_ACTION_CLI_COMMAND_PATHS;
  const matchingPaths = scopedPaths.filter((entry) => (
    entry.visibility !== 'hidden'
    && entry.path.length >= path.length
    && path.every((segment, index) => entry.path[index] === segment)
  ));
  if (matchingPaths.length === 0) return Object.freeze([]);
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const uniqueActionIds = [...new Set(matchingPaths.map((entry) => entry.actionId))];
  const specs = new Map<string, NonNullable<Awaited<ReturnType<typeof loadActionSpecAsync>>>>();
  await Promise.all(uniqueActionIds.map(async (actionId) => {
    const spec = await loadActionSpecAsync(actionId);
    if (spec) specs.set(actionId, spec);
  }));
  const compiled: CompiledActionCliCommand[] = [];
  for (const entry of matchingPaths) {
    const cacheKey = `${entry.actionId}\0${entry.path.join('\0')}`;
    if (asyncSingleCommandCompileCache.has(cacheKey)) {
      const cached = asyncSingleCommandCompileCache.get(cacheKey);
      if (cached) compiled.push(cached);
      continue;
    }
    const spec = specs.get(entry.actionId);
    const binding = spec?.cli?.commands?.find((candidate) => (
      candidate.path.length === entry.path.length
      && candidate.path.every((segment, index) => segment === entry.path[index])
    ));
    if (!spec || !binding) {
      asyncSingleCommandCompileCache.set(cacheKey, null);
      continue;
    }
    const command = compileActionCliCommandSetFromDeclarations([{ spec, binding }]).commands[0] ?? null;
    asyncSingleCommandCompileCache.set(cacheKey, command);
    if (command) compiled.push(command);
  }
  return compiled;
}
