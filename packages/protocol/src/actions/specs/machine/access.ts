import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { MACHINE_ACCESS_ACTION_IDS, MACHINE_ACCESS_HTTP_ACTION_IDS, MACHINE_ACCESS_LEAVE_ACTION_ID_V1 } from './accessActionIdsV1.js';
export { MACHINE_ACCESS_ACTION_IDS, MACHINE_WORK_SUMMARY_ACTION_IDS } from './accessActionIdsV1.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import {
  MachineAccessGrantsListInputV1Schema, MachineAccessGrantsListResultV1Schema,
  MachineAccessGrantSetInputV1Schema, MachineAccessGrantRemoveInputV1Schema,
  MachineAccessLeaveInputV1Schema, MachineAccessPrepareKeysInputV1Schema,
  MachineAccessMutationResultV1Schema, MachineKeyPreparationResultV1Schema,
  MachineAccessGrantsListResultV1Reader,
} from '../../../machines/machineAccessV1.js';
import type { PreNormalizedActionSpec } from '../../actionSpecs.js';
import { actionInputServerId } from '../definition.js';
import { MachineWorkSummaryGetInputV1Schema, MachineWorkSummaryGetResultV1Schema } from '../../../machines/machineWorkSummaryV1.js';
import { asProtocolZod } from '../../../plugins/actions/internalProtocolZodAdapter.js';
import { RPC_METHODS } from '../../../rpc/methods.js';
import { presentMachineAuthorityV1 } from '../../../machines/machineAuthorityV1.js';
export type MachineAccessActionId = typeof MACHINE_ACCESS_ACTION_IDS[number];
export const MachineAccessActionIdSchema = lazyZodSchema(() => z.enum(MACHINE_ACCESS_ACTION_IDS));
export type MachineAccessHttpActionId = typeof MACHINE_ACCESS_HTTP_ACTION_IDS[number];
export const MachineAccessHttpActionIdSchema = lazyZodSchema(() => z.enum(MACHINE_ACCESS_HTTP_ACTION_IDS));

export function machineAccessTrustedOsDisclosure(machine: string): string {
  return `The owner of ${machine} can inspect keys and selected credential material delivered there, including after members have separate operating-system users. Until member separation is observed effective, members and the owner's isolated Agent share an Agent user and can copy selected credentials, Direct-delivered keys and readable Session context. Enabled or pending setup is not proof of separation. Can manage includes trusted administration that can defeat isolation. Use a dedicated team machine and trust its administrators.`;
}

export function machineAccessApprovalDisclosure(actionId: string, input: unknown) {
  if (actionId !== 'machines.access.grant.set' && actionId !== 'machines.access.prepareKeys') return null;
  const parsed = MachineAccessPrepareKeysInputV1Schema.safeParse(
    input && typeof input === 'object' ? { serverId: Reflect.get(input, 'serverId'), machineId: Reflect.get(input, 'machineId') } : input,
  );
  if (!parsed.success) return null;
  const visibility = presentMachineAuthorityV1({ sharedMachine: true }).deliveredMaterial;
  return {
    machineId: parsed.data.machineId, ownerCanInspectDeliveredMaterial: visibility.ownerVisible,
    sharedAgentUidExposesSelectedMaterial: visibility.sharedUserPeerVisible,
    isolationRequiresObservedReadiness: true, trustedAdministrationCanDefeatIsolation: true,
    dedicatedMachineRecommended: true,
    // This sentence is stored in the request and read by people: the id stays in `machineId`.
    description: machineAccessTrustedOsDisclosure('this machine'),
  } as const;
}

/** A member's own preference and a verified grant reduction apply without the share dialog. */
export function machineAccessGrantSetRequiresUiConfirmation(input: unknown, committedAccess?: unknown): boolean {
  const change = MachineAccessGrantSetInputV1Schema.safeParse(input);
  if (change.success && change.data.restrictSelf !== undefined) return false;
  const current = MachineAccessGrantsListResultV1Reader.safeParse(committedAccess);
  return !(change.success && current.success && !('kind' in current.data) && current.data.canManage
    && current.data.machineId === change.data.machineId && change.data.level === 'view'
    && change.data.accessClass === undefined
    && current.data.grants.some(grant => grant.level === 'admin'
      // Both principals use the protocol schema, including its key order.
      && JSON.stringify(grant.principal) === JSON.stringify(change.data.principal)));
}

// A person's own restriction carries no level: it changes nobody's access.
const changesAccess = { op: 'not', predicate: { op: 'or', any: [
  { op: 'truthy', path: 'restrictSelf' }, { op: 'eq', path: 'restrictSelf', value: false },
] } } as const;

const targetFields = [
  { path: 'serverId', title: 'Home ID', widget: 'text', required: true },
  { path: 'machineId', title: 'Machine ID', widget: 'text', required: true },
] as const;
const surfaces = { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false } as const;
const accessPath = '/v1/machines/:machineId/access';
const disclosure = machineAccessTrustedOsDisclosure('this machine');

/** A finished request still says whose access to which Machine it changed; these operands hold no secret. */
const retainedReview = (schema: Readonly<{ parse(input: unknown): unknown }>) => ({
  projectInput: (input: unknown) => schema.parse(input), retainInputOnSettlement: true as const,
});

function createMachineAccessActionSpecs() {
  return [
  {
    id: 'machines.work.summary.get', approval: {result: 'required'}, title: 'Read machine work summary',
    originalExecution: { requesterCredentials: 'none' },
    description: 'Read current requester identities and numeric work counts as the custodian or someone with current Manage access. No work titles, identifiers, paths or content are returned.',
    safety: 'safe', sideEffectClass: 'read', executionPlacement: 'machine', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_work_summary_get', voiceClientToolName: 'getMachineWorkSummary', rpcMethod: RPC_METHODS.MACHINES_WORK_SUMMARY_GET },
    inputSchema: MachineWorkSummaryGetInputV1Schema, outputSchema: asProtocolZod(MachineWorkSummaryGetResultV1Schema),
    invocationServerIdForInput: actionInputServerId(MachineWorkSummaryGetInputV1Schema, input => input.serverId),
    inputHints: { description: 'See who has work on this Machine and how much, with work details kept private.', fields: targetFields },
  },
  {
    id: 'machines.access.grants.list', approval: {result: 'required'}, title: 'Read machine sharing',
    description: 'Read the current audience as a manager, or your own effective access and readiness as a recipient. No key envelopes or other people’s work are returned.',
    safety: 'safe', sideEffectClass: 'read', executionPlacement: 'account', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_access_grants_list', voiceClientToolName: 'listMachineAccessGrants' },
    serverTransport: { method: 'GET', path: accessPath },
    inputSchema: MachineAccessGrantsListInputV1Schema, outputSchema: MachineAccessGrantsListResultV1Schema,
    inputHints: { description: 'Read the current audience as a manager, or your own effective access and readiness as a recipient. No key envelopes or other people’s work are returned.', fields: targetFields },
  },
  {
    id: 'machines.access.grant.set', approvalPolicy: { uiConfirmation: 'direct', uiConfirmationForInput: machineAccessGrantSetRequiresUiConfirmation }, approval: {result: 'required'}, title: 'Share a machine',
    description: `Save or change a current person, Team or group grant. Can manage includes sharing and owner-equivalent machine administration. ${disclosure}`,
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, executionPlacement: 'account', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_access_grant_set', voiceClientToolName: 'setMachineAccessGrant' },
    serverTransport: { method: 'PUT', path: accessPath },
    inputSchema: MachineAccessGrantSetInputV1Schema, outputSchema: MachineAccessMutationResultV1Schema,
    approvalPresentation: retainedReview(MachineAccessGrantSetInputV1Schema),
    inputHints: { description: 'Give the selected person, Team or Group access to this Machine. Manage access includes administration and sharing.', fields: [...targetFields, { path: 'principal', title: 'Person, Team or group', widget: 'json', required: true },
      { path: 'level', title: 'Access', widget: 'select', required: true, visibleWhen: changesAccess, options: [{ value: 'view', label: 'Can use' }, { value: 'admin', label: 'Can manage' }] },
      { path: 'accessClass', title: 'Account access', widget: 'select', options: [{ value: 'restricted', label: 'Restricted', labelKey: 'machines.sharing.accessClass.restricted' }, { value: 'full', label: 'Full', labelKey: 'machines.sharing.accessClass.full' }] },
      { path: 'restrictSelf', title: 'Restricted for me', widget: 'boolean' }] },
  },
  {
    id: 'machines.access.grant.remove', approvalPolicy: { uiConfirmation: 'direct' }, approval: {result: 'required'}, title: 'Remove machine access',
    description: 'Remove or cancel this exact audience grant. Running and queued work loses access only when no independent grant remains.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, executionPlacement: 'account', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_access_grant_remove', voiceClientToolName: 'removeMachineAccessGrant' },
    serverTransport: { method: 'DELETE', path: accessPath },
    inputSchema: MachineAccessGrantRemoveInputV1Schema, outputSchema: MachineAccessMutationResultV1Schema,
    approvalPresentation: retainedReview(MachineAccessGrantRemoveInputV1Schema),
    inputHints: { description: 'Remove the selected person, Team or Group’s grant to this Machine.', fields: [...targetFields, { path: 'principal', title: 'Person, Team or group', widget: 'json', required: true }] },
  },
  {
    id: MACHINE_ACCESS_LEAVE_ACTION_ID_V1, approvalPolicy: { uiConfirmation: 'direct' }, approval: {result: 'required'}, title: 'Leave a machine share',
    description: 'Remove your own direct Machine grant. Inherited Team or group access remains; this does not leave a Team.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, executionPlacement: 'account', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_access_leave', voiceClientToolName: 'leaveMachineShare' },
    serverTransport: { method: 'DELETE', path: accessPath },
    inputSchema: MachineAccessLeaveInputV1Schema, outputSchema: MachineAccessMutationResultV1Schema,
    approvalPresentation: retainedReview(MachineAccessLeaveInputV1Schema),
    inputHints: { description: 'Remove your own direct Machine grant. Inherited Team or group access remains; this does not leave a Team.', fields: targetFields },
  },
  {
    id: 'machines.access.prepareKeys', approvalPolicy: { uiConfirmation: 'policy' }, approval: {result: 'required'}, title: 'Prepare secure machine access',
    confirmVerb: { key: 'common.retry', fallback: 'Retry' },
    description: `Retry current recipient-key delivery using an authorized key holder. No raw keys are accepted or returned. ${disclosure}`,
    safety: 'danger', sideEffectClass: 'danger', changesAccount: true, executionPlacement: 'machine', placements: [], surfaces,
    bindings: { mcpToolName: 'machines_access_prepare_keys', voiceClientToolName: 'prepareMachineAccessKeys' },
    inputSchema: MachineAccessPrepareKeysInputV1Schema, outputSchema: MachineKeyPreparationResultV1Schema,
    inputHints: { description: 'Retry preparing access keys for the selected Machine’s approved recipients.', fields: targetFields },
  },
] as const satisfies readonly PreNormalizedActionSpec[];
}

export const MACHINE_ACCESS_ACTION_SPECS: ReturnType<typeof createMachineAccessActionSpecs> = lazyActionSpecArray(createMachineAccessActionSpecs);
