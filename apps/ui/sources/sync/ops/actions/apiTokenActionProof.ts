import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, AccountApiTokenEncryptionAccessResponseV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { openExternalActionResponseV2, sealLimitedApiTokenRequestV1 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitSessionSpawnNewTargetedAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerFetch } from '@/sync/http/client';

/** What an Embed gives its visitor's frame, so the owner's computer accepts the frame's calls on an encrypted Account. */
export type ApiTokenActionProof = Readonly<{
    secret: Uint8Array;
    /** What the Embed stated about this credential. */
    statement: string;
    permissionKeyHash: string;
    accountId: string;
    tokenId: string;
    readSessionDataKey?: () => Uint8Array | null;
}>;

/** One sealed and proven call. Null when the owner's statement doesn't cover it or can't be read. */
export async function sealProvenApiTokenAction(params: Readonly<{
    request: ServerFetch; proof: ApiTokenActionProof; actionId: ActionId; input: unknown; target: ExternalActionTargetV1; signal?: AbortSignal;
}>): Promise<Readonly<{ requestId: string; envelope: object; open: (raw: unknown) => ActionExecuteResult | null }> | null> {
    const { actionId, input, proof, target } = params;
    const response = await params.request(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, { method: 'POST', signal: params.signal,
        headers: { 'content-type': 'application/json' }, body: '{}' }, { retry: 'none' });
    const access = response.ok ? AccountApiTokenEncryptionAccessResponseV1Schema.safeParse(await response.json()) : undefined;
    const owner = access?.success ? access.data.encryptionAccess : undefined;
    if (owner?.v !== 3 || !owner.embedSessionRecipientBinding) return null;
    const requestId = randomUUID();
    const binding = { serverIdentityId: owner.serverIdentityId, accountId: proof.accountId, credentialId: proof.tokenId, actionId, requestId, target };
    const sessionSpawnAdmission = actionId === 'session.spawn_new' && target.kind === 'machine'
        ? projectApiTokenSessionSpawnAdmissionV1(admitSessionSpawnNewTargetedAuthoringInputV2(SessionSpawnNewMachineActionInputV2Schema.parse({
            ...input as object, executionTarget: { serverId: owner.serverIdentityId, machineId: target.machineId } }))) : undefined;
    let sessionDataKey: Uint8Array | null = null;
    try {
        if (target.kind === 'session') {
            sessionDataKey = proof.readSessionDataKey?.() ?? null;
            if (!sessionDataKey) return null;
        }
        const sealed = await sealLimitedApiTokenRequestV1({ binding, input, recipientBinding: owner.embedSessionRecipientBinding,
            childStatement: proof.statement, permissionKeyHash: proof.permissionKeyHash, tokenSecret: proof.secret,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            ...(sessionSpawnAdmission ? { sessionSpawnAdmission } : {}),
            ...(sessionDataKey ? { sessionDataKey } : {}), nowMs: Date.now(), randomBytes: getRandomBytes });
        return sealed && { requestId, envelope: sealed.envelope,
            open: raw => openExternalActionResponseV2({ envelope: raw, binding, request: sealed.envelope, material: sealed.material }) };
    } finally {
        sessionDataKey?.fill(0);
    }
}
