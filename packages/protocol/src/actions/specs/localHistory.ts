import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import {
  LocalHistoryCleanupPreviewInputV1Schema,
  LocalHistoryCleanupPreviewResultV1Schema,
  LocalHistoryCleanupSetInputV1Schema,
  LocalHistoryCleanupSetResultV1Schema,
  LocalHistoryDueListInputV1Schema,
  LocalHistoryDueListResultV1Schema,
  LocalHistoryItemsInputV1Schema,
  LocalHistoryItemsResultV1Schema,
  LocalHistoryRetentionSetInputV1Schema,
  LocalHistoryRetentionSetResultV1Schema,
  LocalHistorySessionsListInputV1Schema,
  LocalHistorySessionsListResultV1Schema,
  LocalHistoryStatusInputV1Schema,
  LocalHistoryStatusResultV1Schema,
  localHistoryCleanupNeedsReview,
} from '../../storage/localHistoryV1.js';
import { LOCAL_HISTORY_ACTION as ids } from './localHistoryActionIdsV1.js';

export const LOCAL_HISTORY_ACTION_INPUT_SCHEMAS_V1 = {
  [ids.status]: LocalHistoryStatusInputV1Schema,
  [ids.due]: LocalHistoryDueListInputV1Schema,
  [ids.list]: LocalHistorySessionsListInputV1Schema,
  [ids.preview]: LocalHistoryCleanupPreviewInputV1Schema,
  [ids.setCleanup]: LocalHistoryCleanupSetInputV1Schema,
  [ids.keep]: LocalHistoryItemsInputV1Schema,
  [ids.letGo]: LocalHistoryItemsInputV1Schema,
  [ids.setRetention]: LocalHistoryRetentionSetInputV1Schema,
} as const;

export const LOCAL_HISTORY_ACTION_OUTPUT_SCHEMAS_V1 = {
  [ids.status]: LocalHistoryStatusResultV1Schema,
  [ids.due]: LocalHistoryDueListResultV1Schema,
  [ids.list]: LocalHistorySessionsListResultV1Schema,
  [ids.preview]: LocalHistoryCleanupPreviewResultV1Schema,
  [ids.setCleanup]: LocalHistoryCleanupSetResultV1Schema,
  [ids.keep]: LocalHistoryItemsResultV1Schema,
  [ids.letGo]: LocalHistoryItemsResultV1Schema,
  [ids.setRetention]: LocalHistoryRetentionSetResultV1Schema,
} as const;

/** Direct default only against the observed value carried to the effect owner. */
function cleanupReview(input: unknown): boolean {
  const parsed = LocalHistoryCleanupSetInputV1Schema.safeParse(input);
  return !parsed.success || localHistoryCleanupNeedsReview(parsed.data.olderThanDays, parsed.data.expectedCurrentDays);
}

function retentionReview(input: unknown): boolean {
  const parsed = LocalHistoryRetentionSetInputV1Schema.safeParse(input);
  return !parsed.success || (parsed.data.days !== 'never'
    && localHistoryCleanupNeedsReview(parsed.data.days, parsed.data.expectedCurrentDays));
}

type LocalHistoryActionId = keyof typeof LOCAL_HISTORY_ACTION_INPUT_SCHEMAS_V1;
type LocalHistoryActionSpec<Id extends LocalHistoryActionId> =
  Omit<PreNormalizedActionSpec, 'id' | 'inputSchema' | 'outputSchema'> & {
    id: Id;
    inputSchema: (typeof LOCAL_HISTORY_ACTION_INPUT_SCHEMAS_V1)[Id];
    outputSchema: (typeof LOCAL_HISTORY_ACTION_OUTPUT_SCHEMAS_V1)[Id];
  };

function define<const Id extends LocalHistoryActionId>(
  id: Id, title: string, description: string, sideEffectClass: 'read' | 'write',
  review?: (input: unknown) => boolean,
): LocalHistoryActionSpec<Id> {
  const inputSchema = LOCAL_HISTORY_ACTION_INPUT_SCHEMAS_V1[id];
  return {
    id, title, description, sideEffectClass, changesAccount: sideEffectClass === 'write' && id !== ids.keep && id !== ids.letGo, returnsContent: 'none', safety: 'safe', executionPlacement: 'machine', placements: [],
    approval: { result: 'required', ...(sideEffectClass === 'write' ? { flow: 'deferred' } : {}) },
    ...(review ? {
      safetyForInput: (input: unknown) => review(input) ? 'danger' as const : 'safe' as const,
      approvalPolicy: { agentDefaultForInput: review, uiConfirmationForInput: id === ids.letGo ? () => false : review },
    } : {}),
    bindings: { rpcMethod: id, mcpToolName: id.replaceAll('.', '_') },
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: id !== ids.setCleanup, rpc: true },
    inputSchema, outputSchema: LOCAL_HISTORY_ACTION_OUTPUT_SCHEMAS_V1[id],
    inputHints: { description, fields: [] },
    invocationServerIdForInput: (input: unknown) => inputSchema.safeParse(input).data?.serverId,
    cli: { acceptsServerId: true, commands: [{
      path: id.split('.').map(segment => segment.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)),
      visibility: 'canonical',
    }] },
  };
}

export const LOCAL_HISTORY_ACTION_SPECS = [
  define(ids.status, 'Read local Agent history settings', 'Read retention and optional session totals for the selected Machine.', 'read'),
  define(ids.due, 'Read kept Sessions leaving soon', 'List kept native sessions that are due for another decision.', 'read'),
  define(ids.list, 'List local Agent Sessions', 'Read a page of native Agent session logs on the selected Machine.', 'read'),
  define(ids.preview, 'Preview Agent Session cleanup', 'Count eligible sessions and bytes before changing automatic cleanup.', 'read'),
  define(ids.setCleanup, 'Set automatic Agent Session cleanup', 'Turn cleanup off or choose when old sessions move to Trash. Read a cleanup preview before enabling or shortening it.', 'write', cleanupReview),
  define(ids.keep, 'Keep local Agent Sessions longer', 'Snooze the removal of selected native sessions.', 'write'),
  define(ids.letGo, 'Let kept Agent Sessions go', 'Stop snoozing the selected sessions. Their Agent may remove them at its normal cleanup.', 'write', () => true),
  define(ids.setRetention, 'Set Agent log retention', 'Change an Agent’s built-in log retention. Read the current period and shortening count before proposing the change.', 'write', retentionReview),
] as const;
