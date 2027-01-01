import { SESSION_WORK_STATE_GET_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import { QualifiedPluginActionIdSchema, parseQualifiedPluginActionId, type QualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { matchesWorkflowAcceptedDefinitionV1 } from '../workflowValidationV1.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { input, result } from './definitionParts.js';

/** The Account reference carried by an admitted contributed fixed-read operand. */
export function readWorkflowFixedReadActionAccountRefV1({ actionId, input }: Readonly<{ actionId: string; input: unknown }>) {
  if (!parseQualifiedPluginActionId(actionId)) return undefined;
  const { binding } = readRecord(readRecord(input).instance);
  const account = QualifiedConnectedAccountRefSchema.safeParse(readRecord(binding).account);
  return account.success ? account.data : undefined;
}


export const WORK_SUGGESTION_JOIN_BLOCK_ID = 'read-sources';

export type WorkSuggestionSessionSelectionV1 = Readonly<{ sessionId: string; itemId: string }>;
export type WorkSuggestionSourceSelectionV1 = Readonly<{ actionId: QualifiedPluginActionId; sourceRead: JsonValue }>;

type WorkSuggestionRecipe = Readonly<{ sessionCount: number; sourceActionIds: readonly QualifiedPluginActionId[] }>;

export function workSuggestionSessionReadV1(index: number) {
  return { branchId: 'session-' + index, blockId: 'read-work-state-' + index };
}

export function workSuggestionSourceReadV1(index: number) {
  return { branchId: 'connected-' + index, blockId: 'read-connected-source-' + index };
}

function createWorkSuggestionDefinition({ sessionCount, sourceActionIds }: WorkSuggestionRecipe): WorkflowDefinitionV1 {
  const reading = result(WORK_SUGGESTION_JOIN_BLOCK_ID);
  return {
    version: 1,
    inputs: [
      { name: 'sessions', valueType: 'json', required: true },
      { name: 'sourceReads', valueType: 'json', required: true },
    ],
    defaults: {},
    blocks: [{ kind: 'parallel', id: WORK_SUGGESTION_JOIN_BLOCK_ID, failurePolicy: 'collect_outcomes', branches: [
      ...Array.from({ length: sessionCount }, (_, index) => {
        const { branchId, blockId } = workSuggestionSessionReadV1(index);
        return { id: branchId, blocks: [{ kind: 'action' as const, id: blockId,
          actionId: SESSION_WORK_STATE_GET_ACTION_ID_V1, input: { sessionId: input('sessions', [index, 'sessionId']) } }] };
      }),
      ...sourceActionIds.map((actionId, index) => {
        const { branchId, blockId } = workSuggestionSourceReadV1(index);
        return { id: branchId, blocks: [{ kind: 'action' as const, id: blockId, actionId, input: {
          v: input('sourceReads', [index, 'v']),
          instance: input('sourceReads', [index, 'instance']),
          page: input('sourceReads', [index, 'page']),
        } }] };
      }),
    ] }],
    observationFingerprint: reading,
    finalOutput: reading,
  };
}

/** Run now and schedule use the same selected reads. An identical selection has the same comparison scope. */
export function buildSessionWorkSuggestionTargetV1({ sessions, sources }: Readonly<{
  sessions: readonly WorkSuggestionSessionSelectionV1[];
  sources: readonly WorkSuggestionSourceSelectionV1[];
}>) {
  const chosenSessions = [...new Map(sessions.map(session => [session.sessionId, session])).values()]
    .sort((left, right) => left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0);
  const chosenSources = [...new Map(sources.map(source => [
    JSON.stringify([source.actionId, readWorkSuggestionSourceInstanceIdV1(source.sourceRead)]), source,
  ])).entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([, source]) => source);
  return {
    definition: createWorkSuggestionDefinition({ sessionCount: chosenSessions.length, sourceActionIds: chosenSources.map(source => source.actionId) }),
    inputs: { sessions: chosenSessions, sourceReads: chosenSources.map(source => source.sourceRead) },
  };
}

export function readWorkSuggestionSourceInstanceIdV1(sourceRead: unknown): string | undefined {
  const id = readRecord(readRecord(readRecord(sourceRead).instance).instance).sourceInstanceId;
  return typeof id === 'string' ? id : undefined;
}

/** Accept only the fixed recipe, including each branch's bound input and every contributed Action. */
export function readSessionWorkSuggestionRecipeV1(definition: WorkflowDefinitionV1): WorkSuggestionRecipe | undefined {
  const joined = definition.blocks[0];
  if (definition.blocks.length !== 1 || joined?.kind !== 'parallel' || joined.id !== WORK_SUGGESTION_JOIN_BLOCK_ID) return undefined;
  let sessionCount = 0;
  const sourceActionIds: QualifiedPluginActionId[] = [];
  for (const branch of joined.branches) {
    const leaf = branch.blocks[0];
    if (leaf?.kind !== 'action') return undefined;
    if (leaf.actionId === SESSION_WORK_STATE_GET_ACTION_ID_V1) {
      sessionCount++;
    } else {
      const parsed = QualifiedPluginActionIdSchema.safeParse(leaf.actionId);
      if (!parsed.success) return undefined;
      sourceActionIds.push(parsed.data);
    }
  }
  const recipe = { sessionCount, sourceActionIds };
  return sessionCount && matchesWorkflowAcceptedDefinitionV1(definition, createWorkSuggestionDefinition(recipe)) ? recipe : undefined;
}

export function readSessionWorkSuggestionSelectionV1(recipe: WorkSuggestionRecipe, inputs: unknown) {
  const { sessions, sourceReads } = readRecord(inputs);
  if (!Array.isArray(sessions) || sessions.length !== recipe.sessionCount
    || !Array.isArray(sourceReads) || sourceReads.length !== recipe.sourceActionIds.length) return undefined;
  const selected: WorkSuggestionSessionSelectionV1[] = [];
  const sessionIds = new Set<string>();
  for (const session of sessions) {
    const { sessionId, itemId } = readRecord(session);
    if (typeof sessionId !== 'string' || typeof itemId !== 'string' || sessionIds.has(sessionId)) return undefined;
    sessionIds.add(sessionId);
    selected.push({ sessionId, itemId });
  }
  const sourceIds = new Set<string>();
  const sources: { actionId: QualifiedPluginActionId; sourceRead: JsonValue; sourceInstanceId: string }[] = [];
  for (const [index, actionId] of recipe.sourceActionIds.entries()) {
    const sourceRead: JsonValue = sourceReads[index];
    const sourceInstanceId = readWorkSuggestionSourceInstanceIdV1(sourceRead);
    if (sourceInstanceId === undefined) return undefined;
    const key = JSON.stringify([actionId, sourceInstanceId]);
    if (sourceIds.has(key)) return undefined;
    sourceIds.add(key);
    sources.push({ actionId, sourceRead, sourceInstanceId });
  }
  return { sessions: selected, sources };
}
