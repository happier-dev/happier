import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import {
    sealMachineSessionSecretGrantV1,
    SessionLentAccountsResponseV1Schema,
    SessionSecretGrantResultV1Schema,
    type SessionProjectSelectionV1,
    type SessionSecretGrantRequestV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { createSentWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { verifyGuestSessionInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSavedSecretComputerInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readStartProjectOnDevice } from '@/sync/api/projects/projectRequestDevice';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { openOwnSessionOwnerMetadata } from '@/sync/encryption/openOwnSessionOwnerMetadata';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import {
    captureActionAccountTransport,
    captureLazyActionAccountContext,
    withActionAccountRequestSignal,
    type LazyActionAccountContext,
} from '@/sync/ops/actions/actionAccountContext';
import { resolveScopedSessionCryptoContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';

type SessionProjectInput = Readonly<{ scope: ServerAccountScope; sessionId: string; signal?: AbortSignal }>;
export type SessionProjectSelection = Pick<SessionProjectSelectionV1, 'machineId' | 'installationId' | 'hasProject' | 'workspaceRef'>;

function grantPath(sessionId: string): string {
    return `/v1/sessions/${encodeURIComponent(sessionId)}/machine-secret-grants`;
}

async function readTarget(account: Pick<LazyActionAccountContext, 'request' | 'serverIdentityId'>,
    accountId: string, sessionId: string, signal?: AbortSignal): Promise<SessionProjectSelectionV1 | null> {
    const response = await account.request(`${grantPath(sessionId)}/lent?project=1`, { method: 'GET', signal });
    if (!response.ok) return null;
    const parsed = SessionLentAccountsResponseV1Schema.safeParse(await response.json());
    const selected = parsed.success ? parsed.data.projectSelection : null;
    return selected && selected.homeId === account.serverIdentityId && selected.custodianAccountId !== accountId ? selected : null;
}

/** One read when the Session menu opens the Project picker. */
export async function readSessionProjectSelection({ scope, sessionId, signal }: SessionProjectInput): Promise<SessionProjectSelection | null> {
    const account = await captureActionAccountTransport(scope, signal);
    try {
        return await withActionAccountRequestSignal(account, signal, async requested => {
            const target = await readTarget(account, scope.accountId, sessionId, requested);
            if (!target) return null;
            const { machineId, installationId, hasProject, workspaceRef } = target;
            return { machineId, installationId, hasProject, workspaceRef };
        });
    } finally {
        account.dispose();
    }
}

async function sealSelectedProject(account: LazyActionAccountContext, sessionId: string, selected: QualifiedProjectKeyV1,
    target: SessionProjectSelectionV1, signal?: AbortSignal) {
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    const { accountId, serverId, credentials } = account;
    const { homeId, machineId, installationId, installation, custodianAccountId } = target;
    const session = await resolveScopedSessionCryptoContext({
        sessionId, serverId, serverUrl: account.endpointUrl, token: credentials.token,
        credentials, encryption, readTransport: account.readTransport, signal,
        decryptEncryptionKey: async (value, scope) => encryption && readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG
            ? await encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal }) : null,
    });
    try {
        if (session.encryptionMode !== accountMode) return null;
        let publicKey = installation.installationXWingPublicKey;
        if (session.encryptionMode === 'e2ee') {
            if (session.viewerRole !== 'owner') return null;
            const owner = await openOwnSessionOwnerMetadata({ envelope: session.ownerMetadata, credentials, encryption, signal });
            if (owner?.sessionId !== sessionId || !owner.sessionKeyDigest
                || !sessionKeyAgreesWithOwnerMetadataV1(owner, sessionId, session.sessionDataKey, session)) return null;
            const verified = await verifyGuestSessionInstallationRecipientV1({
                installation, binding: { accountId, serverIdentityId: homeId, custodianAccountId, machineId, installationId },
            });
            if (!verified) return null;
            publicKey = verified.expected.installationXWingPk;
        }

        const computer = createSavedSecretComputerInContext(account, custodianAccountId, signal);
        const { project, missingSecrets } = await readStartProjectOnDevice(account, { machineId, computer }, selected, signal);
        const [ref] = project.rows.workspaceRefs;
        if (!ref || missingSecrets.some(({ reason }) => reason === 'unavailable')) return null;
        const config = createSentWorkspaceExecutionConfigClientV1(project.rows, () => !signal?.aborted);
        if ((await config.getSettings({ workspace: { serverId: ref.serverId, refId: ref.id } })).status !== 'ready') return null;
        const workspaceRef = { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id } as const;
        const grant = await sealMachineSessionSecretGrantV1({
            issuer: { homeId, accountId },
            subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'startProject', workspaceRef } },
            installationXWingPublicKey: decodeBase64(publicKey, 'base64url'),
            sessionCipher: session.sessionDataKey ? createSessionDataKeyCipher(session.sessionDataKey) : null,
            content: { kind: 'startProject', project },
            randomBytes: getRandomBytes,
        });
        return { workspaceRef, grant };
    } finally {
        session.sessionDataKey?.fill(0);
    }
}

/** The guest pressed a Project in this Session, or removed it in the same picker. */
export async function setSessionProjectSelection({ scope, sessionId, project, placement, signal }: SessionProjectInput & Readonly<{
    project: QualifiedProjectKeyV1 | null;
    placement?: Pick<SessionProjectSelection, 'machineId' | 'installationId'>;
}>): Promise<boolean> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        return await withActionAccountRequestSignal(account, signal, async requested => {
            const target = await readTarget(account, scope.accountId, sessionId, requested);
            if (!target || placement && (target.machineId !== placement.machineId || target.installationId !== placement.installationId)) return false;
            const sealed = project && await sealSelectedProject(account, sessionId, project, target, requested);
            if (project && !sealed) return false;
            account.assertCurrent();
            requested?.throwIfAborted();
            const body = { operation: 'set', sessionId, machineId: target.machineId, installationId: target.installationId,
                project: sealed?.workspaceRef ?? null, grants: sealed ? [sealed.grant] : [] } satisfies SessionSecretGrantRequestV1;
            const response = await account.request(grantPath(sessionId), {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: requested, body: JSON.stringify(body),
            });
            if (!response.ok) return false;
            const result = SessionSecretGrantResultV1Schema.safeParse(await response.json());
            return result.success && result.data.ok;
        });
    } finally {
        account.dispose();
    }
}
