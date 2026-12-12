import { PluginCommandActionInputRegistry, PLUGIN_COMMAND_INPUT_JSON_ALIASES, PluginCommandActionInputContract, normalizePluginCommandActionInputTokens, readActionInputJsonSchema, readActionInputHints, resolvePluginCommandActionInputContract } from './pluginCommandInputContract';
export { PLUGIN_COMMAND_INPUT_JSON_ALIASES, normalizePluginCommandActionInputTokens, resolvePluginCommandActionInputContract } from './pluginCommandInputContract';
export type { PluginCommandActionInputRegistry, PluginCommandActionInputContract } from './pluginCommandInputContract';
import { type ActionInputHints, type JsonSchemaObject } from '@happier-dev/protocol';

import {
  compileActionCliFieldsFromJsonSchema,
  type ActionCliField,
} from '@/cli/actions/fieldCompiler';
import {
  resolveActionCliInputCompletionCandidates,
  resolveActionCliInputCompletionCandidatesWithDynamicOptions,
  type ActionCliDynamicOptionsResolver,
} from '@/cli/actions/commandCompletion';
import {
  type ActionCliFlagCollision,
  validateActionCliFlagCollisions,
} from '@/cli/actions/parseCommandInput';
import type { PluginCommandProjection } from './pluginCommandProjection';
import { findPluginCommandCompletionCommand } from './pluginCommandMetadata';








function resolvePluginCommandCompletionTarget(params: Readonly<{
  registry: PluginCommandActionInputRegistry;
  projection: PluginCommandProjection;
  committed: readonly string[];
}>): Readonly<{
  command: PluginCommandProjection['commands'][number];
  actionInput: PluginCommandActionInputContract | null;
}> | null {
  const command = findPluginCommandCompletionCommand(params.projection, params.committed);
  if (!command) return null;
  return Object.freeze({
    command,
    actionInput: resolvePluginCommandActionInputContract({
      registry: params.registry,
      qualifiedActionId: command.qualifiedActionId,
    }),
  });
}

function collectPluginCommandStaticCompletion(params: Readonly<{
  target: NonNullable<ReturnType<typeof resolvePluginCommandCompletionTarget>>;
  committed: readonly string[];
  prefix: string;
  fallback: readonly string[];
}>): Readonly<{
  candidates: Set<string>;
  actionCommitted: readonly string[] | null;
}> {
  const { command, actionInput } = params.target;
  if (!actionInput) {
    return {
      candidates: new Set(
        command.path.length === params.committed.length
          ? params.fallback.filter((candidate) => candidate.startsWith(params.prefix))
          : [],
      ),
      actionCommitted: null,
    };
  }
  if (actionInput.flagCollision) return { candidates: new Set(), actionCommitted: null };

  const actionCommitted = params.committed.slice(command.path.length);
  const candidates = new Set(resolveActionCliInputCompletionCandidates({
    target: { fields: actionInput.fields, positionals: [] },
    committed: actionCommitted,
    prefix: params.prefix,
  }));
  // `--input` is the installed plugin-command compatibility spelling for the
  // canonical parser's `--input-json`. It remains an adapter, not Action input.
  const usedWholeInput = actionCommitted.some((token) => (
    token === '--input'
    || token.startsWith('--input=')
    || token === '--input-json'
    || token.startsWith('--input-json=')
  ));
  if (
    !actionCommitted.includes('--')
    && !usedWholeInput
    && '--input'.startsWith(params.prefix)
    && (params.prefix === '' || params.prefix.startsWith('-'))
  ) {
    candidates.add('--input');
  }
  return { candidates, actionCommitted };
}

/**
 * Completion for an exact available plugin command. The command contribution
 * owns its path while the contributed Action owns fields, aliases, and static
 * choices through the same helper used by first-party friendly commands.
 */
export function resolvePluginCommandCompletionCandidates(params: Readonly<{
  registry: PluginCommandActionInputRegistry;
  projection: PluginCommandProjection;
  committed: readonly string[];
  prefix: string;
  fallback: readonly string[];
}>): readonly string[] {
  const target = resolvePluginCommandCompletionTarget(params);
  if (!target) return Object.freeze([]);
  const { candidates } = collectPluginCommandStaticCompletion({
    target,
    committed: params.committed,
    prefix: params.prefix,
    fallback: params.fallback,
  });
  return Object.freeze([...candidates].sort());
}

/** Dynamic contributed-command completion through the same options Action as built-ins. */
export async function resolvePluginCommandCompletionCandidatesWithDynamicOptions(params: Readonly<{
  registry: PluginCommandActionInputRegistry;
  projection: PluginCommandProjection;
  committed: readonly string[];
  prefix: string;
  fallback: readonly string[];
  resolveDynamicOptions: ActionCliDynamicOptionsResolver;
}>): Promise<readonly string[]> {
  const target = resolvePluginCommandCompletionTarget(params);
  if (!target) return Object.freeze([]);
  const { command, actionInput } = target;
  const { candidates, actionCommitted } = collectPluginCommandStaticCompletion({
    target,
    committed: params.committed,
    prefix: params.prefix,
    fallback: params.fallback,
  });
  if (!actionInput || actionInput.flagCollision || !actionCommitted) {
    return Object.freeze([...candidates].sort());
  }
  const normalizedCommitted = normalizePluginCommandActionInputTokens(actionCommitted);
  for (const candidate of await resolveActionCliInputCompletionCandidatesWithDynamicOptions({
    target: { fields: actionInput.fields, positionals: [] },
    actionId: command.qualifiedActionId,
    committed: normalizedCommitted,
    prefix: params.prefix,
    resolveDynamicOptions: params.resolveDynamicOptions,
  })) {
    candidates.add(candidate);
  }
  return Object.freeze([...candidates].sort());
}
