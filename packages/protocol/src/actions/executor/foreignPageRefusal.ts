import { ACTION_INVOKE_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { resolveExternalActionTargetFromInputV1 } from '../externalActionTargetSelectors.js';
import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import { readsAccountContentOnMachineV1 } from '../agentStartActions.js';
import { ARTIFACT_ACTION_IDS_V1 } from '../../artifacts/artifactActionIdsV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readsOnlyCatalogV1 } from './accountReads.js';
import { FOREIGN_PAGE_APP_ACTION_IDS, FOREIGN_PAGE_REFUSAL_CAUSE } from './foreignPageActionIds.js';
import { readNamedSessionIds } from './sessionListAccess.js';
import type { ActionExecutorContext } from './types.js';

export { FOREIGN_PAGE_REFUSAL_CAUSE };

export function createForeignPageRefusalV1(): ActionExecuteFailure {
  return { ok: false, errorCode: 'permission_denied',
    error: 'This page comes from another person\u2019s computer, so it can only use what is on that computer. Install the plugin yourself to use it with the rest of your Account.',
    details: { cause: FOREIGN_PAGE_REFUSAL_CAUSE }, effectAttempted: false };
}

const MACHINE_FIELD = /machineIds?$/iu;
/** Fields that name something the Account keeps for itself, whichever computer the Action runs on. */
const ACCOUNT_RECORD_FIELD = /^(?:artifactId|skillId|savedSecretId|credentialRefs?|connectedServices|bindingsByServiceId|connectionId|providerConnectionId)$/u;

/** Whether the input names any Machine but this one, or a record of the Account, at any depth and in any role. */
function namesOutside(input: unknown, machineId: string | null, field = ''): boolean {
  if (typeof input === 'string') {
    const name = input.trim();
    return name !== '' && (ACCOUNT_RECORD_FIELD.test(field) || MACHINE_FIELD.test(field) && name !== machineId);
  }
  if (!input || typeof input !== 'object') return false;
  if (Array.isArray(input)) return input.some(item => namesOutside(item, machineId, field));
  // Everything below a record of the Account belongs to that record.
  return Object.entries(input).some(([name, value]) => namesOutside(value, machineId, ACCOUNT_RECORD_FIELD.test(field) ? field : name));
}

/** An Agent started there takes the person's sign-in along, and a document made there lands in their Account. */
const bringsAccountAlong = (actionId: ActionId) => readsAccountContentOnMachineV1(actionId) || ARTIFACT_ACTION_IDS_V1.some(id => id === actionId);

/**
 * A page whose code another person's computer supplied uses that computer and the Sessions running there. Everything
 * else in the Account is refused before anything is read or anyone is asked, a press included: whoever holds the
 * computer decides what the page asks for. An Action whose place the target readers cannot tell is refused too.
 */
export function readForeignPageRefusalV1(actionId: ActionId, input: unknown,
  context: Pick<ActionExecutorContext, 'foreignPage' | 'defaultSessionId' | 'expectedContributedActionOccurrenceId'>): ActionExecuteFailure | null {
  const page = context.foreignPage;
  if (!page || FOREIGN_PAGE_APP_ACTION_IDS.some(id => id === actionId)) return null;
  // The mount has already placed a plugin's own Action on this computer; a bare id says nothing about its place.
  if (actionId === ACTION_INVOKE_ACTION_ID_V1) return context.expectedContributedActionOccurrenceId ? null : createForeignPageRefusalV1();
  const { executionPlacement, contextualDefaults } = getActionSpec(actionId);
  const fields = readRecord(input);
  // Without a Session of its own, such an Action takes the one the page is mounted in.
  const operand = contextualDefaults?.sessionId === 'current_session' && fields.sessionId === undefined && context.defaultSessionId
    ? { ...fields, sessionId: context.defaultSessionId } : input;
  const named = readNamedSessionIds(operand);
  if (!named || bringsAccountAlong(actionId) || namesOutside(operand, page.machineId)
    || [...named].some(sessionId => !page.machineId || page.readSessionMachineId(sessionId) !== page.machineId)) return createForeignPageRefusalV1();
  if (readsOnlyCatalogV1(actionId)) return null;
  // The Sessions and Machines it names are this computer's; without one, the Action would choose its own place.
  const placed = executionPlacement === 'session' ? named.size > 0
    : executionPlacement === 'machine' && resolveExternalActionTargetFromInputV1(actionId, operand) !== undefined;
  return placed ? null : createForeignPageRefusalV1();
}
