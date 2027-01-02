import { SESSION_MODEL_SET_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { ExternalActionExecutionAuthorizationV1 } from '../../actions/externalActionApi.js';
import { isExternalActionAuthorizationBoundToEnvelope } from '../../actions/externalActionExecutionAuthorization.js';
import type { ExternalActionEncryptionBindingV2 } from '../../actions/externalActionEncryption.js';
import { sealExternalActionRequestV2 } from '../../actions/externalActionEncryption.js';
import { projectExternalActionMachineRuntimeDemandV1 } from '../../actions/actionSpecs.js';
import type { SessionDataKeyCipher } from '../../crypto/sessionDataKeyBundleV0.js';
import {
    RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER,
    SessionSecretGrantResultV1Schema,
    type SessionSecretGrantRequestV1,
} from '../../deployments/machineSessionSecretGrantV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { projectTeamDirectMaterialReconnectDenialV1, type TeamCredentialDirectMaterialOpenResult } from '../../teams/credentials/directMaterialOpenerV1.js';
import type { TeamCredentialProviderModelSelectionV1 } from '../../teams/credentials/providerModelSelectionV1.js';
import type { SessionTeamCredentialBindingMetadataPatchV1 } from '../../teams/credentials/sessionBindingV1.js';
import { SessionMetadataVersionConflictV1Schema } from '../metadata/sessionMetadataSchemasV1.js';
import { checkActionDeliveryInstallationRecipientV1, projectGuestInstallationRefusalV1, sealRestrictedSpawnSelectedGrantsV1 } from './sessionCreationAuthorizationV1.js';

type GrantResponse = Readonly<{ status: number; body: unknown }>;
type GrantRequest = (path: string, body: SessionSecretGrantRequestV1, headers: Readonly<Record<string, string>>) => Promise<GrantResponse>;

export type SessionDirectTeamModelCommitV1 = (patch: SessionTeamCredentialBindingMetadataPatchV1) => Promise<GrantResponse>;

export function prepareSessionDirectTeamModelAuthorizationV1(params: Readonly<{
    serverIdentityId: string;
    accountId: string;
    authentication: Extract<ExternalActionEncryptionBindingV2, { authentication: unknown }>['authentication'];
    requestId: string;
    sessionId: string;
    machineId: string;
    selection: TeamCredentialProviderModelSelectionV1;
    crypto: Pick<Parameters<typeof sealExternalActionRequestV2>[0], 'material' | 'writePolicy' | 'randomBytes'> | null;
}>) {
    const binding = {
        serverIdentityId: params.serverIdentityId, accountId: params.accountId,
        authentication: { kind: params.authentication.kind, tokenEpoch: params.authentication.tokenEpoch },
        actionId: SESSION_MODEL_SET_ACTION_ID_V1, requestId: params.requestId,
        target: { kind: 'session' as const, sessionId: params.sessionId },
    };
    const input = { sessionId: params.sessionId, teamCredentialModel: params.selection };
    const envelope = params.crypto
        ? sealExternalActionRequestV2({ ...params.crypto, binding, input, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })
        : { v: 1 as const, requestId: params.requestId, target: binding.target, input };
    return {
        request: { v: 1 as const, machineId: params.machineId, envelope },
        matches(authorization: ExternalActionExecutionAuthorizationV1) {
            const root = authorization.binding;
            return root.accountId === binding.accountId && root.serverIdentityId === binding.serverIdentityId
                && 'authentication' in root && root.authentication.kind === binding.authentication.kind
                && root.authentication.tokenEpoch === binding.authentication.tokenEpoch
                && isExternalActionAuthorizationBoundToEnvelope(root, { actionId: binding.actionId, machineId: params.machineId, envelope })
                && (root.sessionDirectTeamModel === undefined
                    ? root.sessionDirectTeamModelNeedsGrant !== true
                    : sameStrictJsonValue(root.sessionDirectTeamModel, params.selection));
        },
    };
}

function refusal(code: string, reason?: string) {
    return Object.assign(createActionExecuteFailureError({
        ok: false, errorCode: code, error: code, ...(reason ? { details: { reason } } : {}),
    }), reason ? { reason } : {});
}

/** Prepare the replacement once, then use the existing tuple CAS result for every commit attempt. */
export async function prepareSessionDirectTeamModelCommitV1(input: Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    sessionId: string;
    sessionCipher: SessionDataKeyCipher | null;
    teamCredentialBindings: SessionTeamCredentialBindingMetadataPatchV1['teamCredentialBindings'];
    randomBytes: (length: number) => Uint8Array;
    assertCurrent(): void;
    request: GrantRequest;
    open(headers: Readonly<Record<string, string>>): Promise<TeamCredentialDirectMaterialOpenResult>;
}>): Promise<SessionDirectTeamModelCommitV1> {
    const { authorization: { binding, installationRecipient, token }, sessionId, request, assertCurrent } = input;
    const selection = binding.sessionDirectTeamModel;
    if (binding.actionId !== SESSION_MODEL_SET_ACTION_ID_V1 || binding.sessionDirectTeamModelNeedsGrant !== true
        || binding.target.kind !== 'session' || binding.target.sessionId !== sessionId || !selection
        || !installationRecipient) {
        throw refusal('admission_unavailable');
    }
    const recipient = await checkActionDeliveryInstallationRecipientV1(input.authorization);
    if (!recipient.ok) throw createActionExecuteFailureError(projectGuestInstallationRefusalV1(recipient.reason));
    const headers = { [RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER]: token };
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/machine-secret-grants`;
    const send = async (body: SessionSecretGrantRequestV1) => {
        assertCurrent();
        const response = await request(path, body, headers);
        const result = SessionSecretGrantResultV1Schema.safeParse(response.body);
        if (result.success && !result.data.ok) {
            if (result.data.reason) throw refusal('session_team_credential_binding_rejected', result.data.reason);
            throw refusal(result.data.error);
        }
        if (response.status !== 200 || !result.success || !result.data.ok) {
            const failure = parseActionExecuteFailure(response.body);
            throw failure ? createActionExecuteFailureError(failure) : refusal('admission_unavailable');
        }
        return result.data;
    };
    await send({ operation: 'pick', sessionId, machineId: binding.machineId, installationId: binding.installationId,
        modelChange: true, teamCredentialBindings: input.teamCredentialBindings });
    assertCurrent();
    const grants = await sealRestrictedSpawnSelectedGrantsV1({
        binding, installation: installationRecipient, sessionId, sessionCipher: input.sessionCipher,
        randomBytes: input.randomBytes,
        selected: [{
            credential: { kind: 'teamCredential', teamId: selection.teamId, resourceId: selection.resourceId,
                resourceRevision: selection.expectedResourceRevision },
            open: async () => {
                const opened = await input.open(headers);
                assertCurrent();
                if (opened.ok) return { kind: 'teamCredential', payload: opened.payload };
                if ('operationError' in opened) {
                    const { error: code } = opened.operationError;
                    const teamCredential = projectTeamDirectMaterialReconnectDenialV1(selection.resourceId, opened.operationError);
                    throw teamCredential
                        ? createActionExecuteFailureError({ ok: false, errorCode: code, error: code, details: { teamCredential } })
                        : refusal(code);
                }
                throw refusal('session_team_credential_binding_rejected', opened.reason);
            },
        }],
    });
    if (!grants) throw refusal('content_unavailable');
    return async modelChange => {
        const { metadataWrite } = await send({ ...grants, modelChange });
        if (!metadataWrite) throw refusal('admission_unavailable');
        return { status: SessionMetadataVersionConflictV1Schema.safeParse(metadataWrite).success ? 409 : 200, body: metadataWrite };
    };
}
