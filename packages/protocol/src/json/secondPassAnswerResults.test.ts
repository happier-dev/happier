import { expect, it } from 'vitest';

import { DaemonLocalServiceLauncherStartResponseV1Schema } from '../local/services/launcher/v1.js';
import { MachineAccessRefusalV1Schema } from '../machines/machineAccessV1.js';
import { ManagedListOutputV1Schema } from '../machines/managed/actionsV1.js';
import { MachineStorageWatchResultV1Schema } from '../storage/storageV1.js';
import { UsageSourceDeleteResultV1Schema } from '../usage/usageSources.js';
import { ActionOperationGetV1ResponseSchema } from '../actions/operations/v1.js';
import { SessionToolsCallOutputV1Schema } from '../actions/specs/sessionTools.js';
import {
  DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema, DaemonPluginSettingsWatchResponseSchema,
} from '../daemon/contributionRegistryProjection.js';
import { DaemonWorkspaceFileSearchResponseSchema } from '../machines/workspaceFiles.js';
import { ExternalSessionBackgroundFollowActionResultV1Schema } from '../sessions/external/daemonRpcV1.js';
import {
  ExternalSessionMaterializeStartResponseV1Schema, ExternalSessionOperationActionResponseV1Schema,
} from '../sessions/external/operationActionSchemasV1.js';
import {
  MessageActionDurableResolutionAnswerV1Schema, MessageActionDurableResolutionV1Schema,
} from '../sessions/messages/messageActionReferenceV1.js';

const operationRefusal = { ok: false, error: { code: 'not_allowed', message: 'Unavailable' } };
const cases = [
  ['storage watch', MachineStorageWatchResultV1Schema, { changed: false }, { summary: {} }],
  ['Action operation', ActionOperationGetV1ResponseSchema, { kind: 'not_found' }, { operation: {} }],
  ['Session tools', SessionToolsCallOutputV1Schema, { ok: false, errorCode: 'not_allowed' }, { result: {} }],
  ['Connected Account options', DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema,
    { ok: false, code: 'not_available' }, { options: [] }],
  ['workspace file search', DaemonWorkspaceFileSearchResponseSchema, { ok: false, code: 'root_not_allowed' }, { files: [] }],
  ['external Session operation', ExternalSessionOperationActionResponseV1Schema, operationRefusal, { progress: {} }],
  ['native Session materialization', ExternalSessionMaterializeStartResponseV1Schema, operationRefusal, { conversion: {} }],
  ['background follow', ExternalSessionBackgroundFollowActionResultV1Schema,
    { ok: false, errorCode: 'agent_unavailable', error: 'Unavailable' }, { leaseActive: true }],
] as const;

it.each(cases)('keeps the %s refusal when a success field is present', (_kind, schema, refusal, successFields) => {
  expect(schema.parse({ ...refusal, ...successFields })).toEqual(refusal);
});

it.each(['ready', 'changed', 'idle'])('keeps the %s settings-watch state with an additive field', status => {
  const result = { status, revision: 'settings-2' };
  expect(DaemonPluginSettingsWatchResponseSchema.parse({ ...result, values: { endpoint: 'internal' } })).toEqual(result);
});

it('projects message data only through the durable-resolution answer reader', () => {
  const stale = { status: 'stale' };
  const additive = { ...stale, message: {} };
  expect(MessageActionDurableResolutionV1Schema.safeParse(additive).success).toBe(false);
  expect(MessageActionDurableResolutionAnswerV1Schema.parse(additive)).toEqual(stale);
});


it.each([
  ['local service launcher', DaemonLocalServiceLauncherStartResponseV1Schema, {
    protocolVersion: 1, machineId: 'machine', targetId: 'target', status: 'denied', reasonCode: 'permission_denied',
    snapshot: { v: 1, machineId: 'machine', updatedAt: 0, targets: [] },
  }, { process: {} }],
  ['Machine access', MachineAccessRefusalV1Schema, { kind: 'refused', code: 'machine_unavailable' }, { unpublishedMachine: {} }],
  ['managed inventory', ManagedListOutputV1Schema, { machines: [] }, { instanceReceipt: {} }],
  ['usage deletion', UsageSourceDeleteResultV1Schema, { success: true, deletedEventCount: 2 }, { retentionRule: {} }],
] as const)('projects the %s answer', (_name, schema, answer, additive) => {
  expect(schema.parse({ ...answer, ...additive })).toEqual(answer);
});
