import { describe, expect, it } from 'vitest';
import { projectApprovalRequestForPublicRead } from '../actions/actionApprovalPresentation.js';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1, resolveActionExecutionPlacementForInput } from '../actions/actionSpecs.js';
import { buildApprovalExecutionOriginV1 } from '../actions/executor/approvalOrigins.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../actions/externalActionExecutionAuthorization.js';
import { sealExternalActionRequestV2 } from '../actions/externalActionEncryption.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID } from '../usage/usageActionIdsV1.js';
import { ApprovalRequestV2Schema } from './approvalRequestV1.js';
import { resolveApprovalExecutor } from './resolveApprovalExecutor.js';

const reference = { query: { period: { relative: '7days' } }, evidenceKey: 'observed-finding' };
const cases = [
  { actionId: USAGE_COACH_APPLY_ACTION_ID, input: reference },
  { actionId: USAGE_COACH_UNDO_ACTION_ID, input: { ...reference, reversal: {
    kind: 'setting', anchor: 'usage.coachPreferences', appliedValue: {}, owner: {
      scope: { serverId: 'home', accountId: 'requester' }, beforeVersion: 10, appliedVersion: 11,
      before: { unset: true }, applied: { value: {} },
    },
  } } },
] as const;

describe('Coach approval replay placement', () => {
  it.each(cases)('replays $actionId on the Machine that admitted the encrypted API request', ({ actionId, input }) => {
    const target = { kind: 'machine', machineId: 'admitting-machine' } as const;
    const binding = { serverIdentityId: 'srv_home', accountId: 'requester', credentialId: '00000000-0000-4000-8000-000000000001',
      actionId, requestId: 'request', target };
    const originalActionEnvelope = sealExternalActionRequestV2({
      binding, input, material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(9) },
      randomBytes: length => new Uint8Array(length).fill(2),
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      apiTokenContentAccess: { contentPublicKey: Buffer.alloc(32, 1).toString('base64'),
        wrappingSecret: Buffer.alloc(32, 2).toString('base64url') },
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
    });
    const origin = buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context: {
      surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: binding.serverIdentityId, runtimeAccountId: binding.accountId,
      actionRequestId: binding.requestId, externalActionTarget: target, originalActionEnvelope,
      signExternalActionApprovalInput: () => 'a'.repeat(4_412),
      externalActionCredential: { accountId: binding.accountId, credentialId: binding.credentialId,
        principalId: 'principal', grant: API_TOKEN_FULL_GRANT_V1 },
      externalActionExecutionAuthorization: { v: 1, token: 'home-signed', binding: {
        ...binding, machineId: target.machineId, accountEncryptionMode: 'e2ee', custodianAccountId: 'requester',
        installationId: 'installation', principalId: 'principal', grant: API_TOKEN_FULL_GRANT_V1,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope),
      } },
    } });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, requestedSurface: 'api', actionId, actionArgs: input,
      summary: 'Coach effect', approval: { flow: 'deferred', result: 'required' }, executionOriginV1: origin });
    const projected = ApprovalRequestV2Schema.parse(projectApprovalRequestForPublicRead(request));
    expect(request.executionOriginV1.originalActionEnvelope).toEqual(originalActionEnvelope);
    expect(projected.executionOriginV1.originalActionEnvelope).toBeUndefined();
    expect(resolveApprovalExecutor(request)).toEqual({ kind: 'daemon', machineId: target.machineId });
    expect(resolveApprovalExecutor(projected)).toEqual({ kind: 'daemon', machineId: target.machineId });
    expect(resolveActionExecutionPlacementForInput(getActionSpec(actionId), request.actionArgs, origin.caller, origin.surface)).toBe('account');

    const person = ApprovalRequestV2Schema.parse({ ...request, requestedSurface: 'ui', executionOriginV1:
      buildApprovalExecutionOriginV1({ actionId, input, targetSessionId: null, context: {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
        serverIdentityId: binding.serverIdentityId, runtimeAccountId: binding.accountId,
        actionRequestId: 'person-request', externalActionTarget: target,
      } }),
    });
    expect(resolveApprovalExecutor(person)).toEqual({ kind: 'app', placement: 'client' });
  });
});
