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

/** The live compiled command set for this binary. */
export function listCompiledActionCliCommands(): readonly CompiledActionCliCommand[] {
  compiledCommandsCache ??= compileActionCliCommandSet();
  return compiledCommandsCache.commands;
}

/** Declared commands this binary could not compile, with the exact reason each was skipped. */
export function listCompiledActionCliCommandDiagnostics(): readonly CompiledActionCliCommandDiagnostic[] {
  compiledCommandsCache ??= compileActionCliCommandSet();
  return compiledCommandsCache.diagnostics;
}

/** The longest declared friendly pattern that prefixes `words`, or `null`. */
export function findCompiledActionCliCommand(
  words: readonly string[],
  commands: readonly CompiledActionCliCommand[] = listCompiledActionCliCommands(),
): CompiledActionCliCommand | null {
  return findActionCliCommandPattern(words, commands.map((command) => ({ command, pattern: actionCliCommandPattern(command) })))?.command ?? null;
}
