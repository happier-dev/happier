import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import {
    sealMachineSessionSecretGrantV1,
    SessionLentAccountsResponseV1Schema,
    SessionSecretGrantResultV1Schema,
    type SessionProjectSelectionV1,
    type SessionSecretGrantRequestV1,
} from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { DiscussionSessionKeyV1 } from '@happier-dev/protocol/discussions/participants';
import { createSentWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { projectGuestInstallationRefusalV1, verifyGuestSessionInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSavedSecretComputerInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readStartProjectOnDevice } from '@/sync/api/projects/projectRequestDevice';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { servedSessionKeyMatchesOwnRecord } from '@/sync/encryption/openOwnSessionOwnerMetadata';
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

export async function readSessionGuestInstallationTarget(account: Pick<LazyActionAccountContext, 'request' | 'serverIdentityId'>,
    accountId: string, sessionId: string, signal?: AbortSignal) {
    const response = await account.request(`${grantPath(sessionId)}/lent?project=1`, { method: 'GET', signal });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
        const refusal = ExternalActionHttpErrorSchema.safeParse(body);
        return { placement: null, refusal: refusal.success ? projectExternalActionHttpFailureV1(refusal.data) : null };
    }
    const parsed = SessionLentAccountsResponseV1Schema.safeParse(body);
    const placement = parsed.success ? parsed.data.projectSelection ?? null : null;
    const matches = placement && placement.homeId === account.serverIdentityId && placement.custodianAccountId !== accountId;
    return { placement: matches ? placement : null, refusal: placement?.installation.accessClass === 'full' && !matches
        ? projectGuestInstallationRefusalV1('machine_key_changed') : null };
}

async function readTarget(account: Parameters<typeof readSessionGuestInstallationTarget>[0],
    accountId: string, sessionId: string, signal?: AbortSignal) {
    return (await readSessionGuestInstallationTarget(account, accountId, sessionId, signal)).placement;
}

export async function publishGuestSessionSavedSecretGrants(account: LazyActionAccountContext, accountSession: Readonly<{
    sessionId: string;
    target: SessionProjectSelectionV1;
    installationXWingPublicKey: string;
}>, credentials: readonly Readonly<{ resourceId: string; resourceRevision: number; value: string }>[], signal?: AbortSignal) {
    const { sessionId, target, installationXWingPublicKey } = accountSession;
    const { homeId, machineId, installationId } = target;
    const { accountId, serverId, credentials: accountCredentials } = account;
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    if (accountMode !== 'e2ee' || !encryption) return null;
    const session = await resolveScopedSessionCryptoContext({
        sessionId, serverId, serverUrl: account.endpointUrl, token: accountCredentials.token,
        credentials: accountCredentials, encryption, readTransport: account.readTransport, signal, requireOwnBoundKey: true,
        decryptEncryptionKey: async (value, scope) => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG
            ? await encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal }) : null,
    });
    try {
        if (session.encryptionMode !== 'e2ee') return null;
        const sent = session.boundOwnerMetadata?.sentSecrets;
        if (sent?.machineId !== machineId || sent.installationId !== installationId
            || sent.installationXWingPublicKey !== installationXWingPublicKey) return null;
        const recipientPublicKey = decodeBase64(installationXWingPublicKey, 'base64url');
        const sessionCipher = createSessionDataKeyCipher(session.sessionDataKey);
        const grants: Extract<SessionSecretGrantRequestV1, { operation: 'set' }>['grants'] = [];
        for (const { resourceId, resourceRevision, value } of credentials) {
            grants.push(await sealMachineSessionSecretGrantV1({
                issuer: { homeId, accountId },
                subject: { v: 1, kind: 'session', sessionId, machineId, installationId,
                    credential: { kind: 'savedSecret', resourceId, resourceRevision } },
                installationXWingPublicKey: recipientPublicKey,
                sessionCipher,
                content: { kind: 'savedSecret', value },
                randomBytes: getRandomBytes,
            }));
        }
        account.assertCurrent();
        signal?.throwIfAborted();
        const body = { operation: 'set', sessionId, machineId, installationId, grants } satisfies SessionSecretGrantRequestV1;
        const response = await account.request(grantPath(sessionId), {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify(body),
        });
        const result = SessionSecretGrantResultV1Schema.safeParse(await response.json().catch(() => null));
        return result.success && (!result.data.ok || response.ok) ? result.data : null;
    } finally {
        session.sessionDataKey?.fill(0);
    }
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

/**
 * Runs `seal` with what a grant for this Session's computer is sealed to. Null unless the Session is the person's own and
 * its computer can receive the grant. `other_mode` for a Session from before its Account's encryption changed.
 */
async function withSessionComputer<T>(account: LazyActionAccountContext, sessionId: string, target: SessionProjectSelectionV1,
    signal: AbortSignal | undefined, seal: (computer: Readonly<{ installationXWingPublicKey: Uint8Array;
        sessionCipher: ReturnType<typeof createSessionDataKeyCipher> | null }>) => Promise<T>): Promise<T | null | 'other_mode'> {
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    const { accountId, serverId, credentials } = account;
    const { homeId, machineId, installationId, installation, custodianAccountId } = target;
    const verifyRecipient = () => verifyGuestSessionInstallationRecipientV1({
        installation, binding: { accountId, serverIdentityId: homeId, custodianAccountId, machineId, installationId },
    });
    const fullRecipient = installation.accessClass === 'full' ? await verifyRecipient() : undefined;
    if (fullRecipient === null) return null;
    const session = await resolveScopedSessionCryptoContext({
        sessionId, serverId, serverUrl: account.endpointUrl, token: credentials.token,
        credentials, encryption, readTransport: account.readTransport, signal,
        decryptEncryptionKey: async (value, scope) => encryption && readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG
            ? await encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal }) : null,
    });
    try {
        if (session.encryptionMode !== accountMode) return 'other_mode';
        let recipient = fullRecipient;
        if (session.encryptionMode === 'e2ee') {
            if (session.viewerRole !== 'owner') return null;
            if (!await servedSessionKeyMatchesOwnRecord({ sessionId, key: session, envelope: session.ownerMetadata,
                credentials, encryption, signal })) return null;
            const encryptedRecipient = fullRecipient ?? await verifyRecipient();
            if (!encryptedRecipient) return null;
            recipient = encryptedRecipient;
        }
        const publicKey = recipient?.expected.installationXWingPk ?? installation.installationXWingPublicKey;
        return await seal({ installationXWingPublicKey: decodeBase64(publicKey, 'base64url'),
            sessionCipher: session.sessionDataKey ? createSessionDataKeyCipher(session.sessionDataKey) : null });
    } finally {
        session.sessionDataKey?.fill(0);
    }
}

/**
 * The key of one encrypted Discussion for the person's own Session where their access is Restricted, sealed so that
 * only this Session there opens it. No key for every other Session: it reads with its person's sign-in, or isn't theirs.
 */
export async function sealSessionDiscussionKeyInAccountContext(account: LazyActionAccountContext, input: Readonly<{
    sessionId: string; discussionId: string; readDataKey: () => Promise<string>; signal?: AbortSignal;
}>): Promise<Readonly<{ status: 'ready'; key?: DiscussionSessionKeyV1 }> | Readonly<{ status: 'refused'; code: 'server_unreachable' | 'machine_key_changed' }>> {
    const { sessionId, discussionId, readDataKey, signal } = input;
    const response = await account.request(`${grantPath(sessionId)}/lent?project=1`, { method: 'GET', signal });
    // A sign-in from before this release, or on another person's computer, may hand over no key. It invites without one, as an Agent does.
    if (response.status === 403) return { status: 'ready' };
    const target = response.ok ? SessionLentAccountsResponseV1Schema.parse(await response.json()).projectSelection : undefined;
    if (target === undefined) return { status: 'refused', code: 'server_unreachable' };
    if (target === null || !target.accessRestricted) return { status: 'ready' };
    const { homeId, custodianAccountId, machineId, installationId } = target;
    const changed = { status: 'refused', code: 'machine_key_changed' } as const;
    if (homeId !== account.serverIdentityId || custodianAccountId === account.accountId) return changed;
    const sealed = await withSessionComputer(account, sessionId, target, signal, async ({ installationXWingPublicKey, sessionCipher }) => {
        if (!sessionCipher) return null;
        const { sealedContent } = await sealMachineSessionSecretGrantV1({
            issuer: { homeId, accountId: account.accountId },
            subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'discussion', discussionId } },
            installationXWingPublicKey, sessionCipher, content: { kind: 'discussion', dataKey: await readDataKey() }, randomBytes: getRandomBytes,
        });
        return { status: 'ready' as const, key: { machineId, installationId, sealedContent } };
    });
    // A plain Session gets no key; the Discussion says that it can't read.
    return sealed === 'other_mode' ? { status: 'ready' } : sealed ?? changed;
}

async function sealSelectedProject(account: LazyActionAccountContext, sessionId: string, selected: QualifiedProjectKeyV1,
    target: SessionProjectSelectionV1, signal?: AbortSignal) {
    const { homeId, machineId, installationId, custodianAccountId } = target;
    const sealed = await withSessionComputer(account, sessionId, target, signal, async computerKeys => {
        const computer = createSavedSecretComputerInContext(account, custodianAccountId, signal);
        const { project, missingSecrets } = await readStartProjectOnDevice(account, { machineId, computer }, selected, signal);
        const [ref] = project.rows.workspaceRefs;
        if (!ref || missingSecrets.some(({ reason }) => reason === 'unavailable')) return null;
        const config = createSentWorkspaceExecutionConfigClientV1(project.rows, () => !signal?.aborted);
        if ((await config.getSettings({ workspace: { serverId: ref.serverId, refId: ref.id } })).status !== 'ready') return null;
        const workspaceRef = { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id } as const;
        const grant = await sealMachineSessionSecretGrantV1({
            issuer: { homeId, accountId: account.accountId },
            subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential: { kind: 'startProject', workspaceRef } },
            ...computerKeys,
            content: { kind: 'startProject', project },
            randomBytes: getRandomBytes,
        });
        return { workspaceRef, grant };
    });
    return sealed === 'other_mode' ? null : sealed;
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
