import { createSentWorkspaceExecutionConfigClientV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { t } from '@/text';
import { REQUESTER_SIGN_IN_RENEWALS_PATH_V1, RequesterSignInRenewalsResponseV1Schema, SessionLentAccountsResponseV1Schema, type MachineSessionSecretGrantContentV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readRestrictedSpawnConnectedServiceSelectionV1, verifyRestrictedSpawnSessionRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

import { readOwnSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { isRuntimeIssueMessageMeta } from '@/components/sessions/transcript/events/runtimeIssueMessage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSavedSecretComputerInContext, readSelectedSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readStartProjectOnDevice } from '@/sync/api/projects/projectRequestDevice';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionOwnerMetadataProjection } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareRequesterAccountCredentials } from '@/sync/ops/actions/requesterSessionSpawnPreparation';
import { resolveScopedSessionCryptoContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { lendConnectedAccountsInContext } from './lendConnectedAccounts';

type LentSession = Readonly<{ sessionId: string; encryptionMode?: 'plain' | 'e2ee';
    /** What this person's own device sealed about the Session when it started. */
    start?: SessionOwnerMetadataProjection | null }>;

/** What this person's own device sealed about an encrypted Session: the computer it runs on, the accounts it was lent and the secrets it was sent. */
export function readAccountSealedSessionStart({ sessionId, start }: LentSession) {
    if (start?.ownerMetadataEnvelope.t !== 'encrypted' || start.ownerMetadata.sessionId !== sessionId) return null;
    const named = readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: start.ownerMetadata.connectedServices?.connectedServices });
    return { named: named ?? [], machineId: start.ownerMetadata.workspace?.machineId, sentSecrets: start.ownerMetadata.sentSecrets };
}

/** The person's Project in the Session's folder as it is now, whole: what they removed since is gone. One that can't be read, or has a secret that can't, stays as it was. */
async function readProjectNow(account: LazyActionAccountContext, { sessionId, start }: LentSession, machine: Parameters<typeof readStartProjectOnDevice>[1], signal?: AbortSignal) {
    const directory = start?.ownerMetadata.sessionId === sessionId ? start.ownerMetadata.workspace?.path : undefined;
    if (!directory) return undefined;
    try {
        const { project, missingSecrets } = await readStartProjectOnDevice(account, machine, directory, signal);
        if (missingSecrets.some(({ reason }) => reason === 'unavailable')) return undefined;
        const folder = project.rows.workspaceRefs[0];
        if (folder) {
            const config = createSentWorkspaceExecutionConfigClientV1(project.rows, () => !signal?.aborted);
            const placement = await config.getSettings({ workspace: { serverId: folder.serverId, refId: folder.id } });
            throwIfAborted(signal);
            // Omitting this replacement leaves the last sealed Project grant in place.
            if (placement.status !== 'ready') return undefined;
        }
        return project;
    } catch {
        throwIfAborted(signal);
        return undefined;
    }
}

/** The person's own Saved Secrets among these, as they are now. One that was deleted or can't be read stays out. */
async function readOwnSecretsNow(account: LazyActionAccountContext, resourceIds: readonly string[], signal?: AbortSignal) {
    const references = new Map(resourceIds.map(resourceId => [formatSharedSavedSecretRefV1(resourceId), resourceId]));
    const read = await readSelectedSavedSecretContentsInContext(account, [...references.keys()], signal);
    const secrets = [];
    if (read.ok) for (const [ref, secret] of read.contents) {
        if (secret.content.v === 1 && await maySendSavedSecretToComputerV1(secret.entry, undefined)) {
            secrets.push({ resourceId: references.get(ref)!, resourceRevision: secret.revision, value: secret.content.value });
        }
    }
    return secrets;
}

type ReportedLentAccount = Readonly<{ machineId: string; ref: QualifiedConnectedAccountRef }>;

async function renew(account: LazyActionAccountContext, session: LentSession, signal?: AbortSignal, reported?: ReportedLentAccount): Promise<ActionExecuteFailure | undefined> {
    const { sessionId } = session;
    // Only a plain Account's Home holds what was lent anyway, so there its own answer names it. An encrypted
    // Account goes by what this person's device sealed, whatever the Home calls the Session.
    const { accountMode, encryption } = await account.resolveAccountEncryption(signal);
    if (session.encryptionMode !== accountMode) return;
    const sealed = accountMode === 'e2ee' ? readAccountSealedSessionStart(session) : undefined;
    const sent = sealed?.sentSecrets;
    if (accountMode === 'e2ee' && !sent?.installationXWingPublicKey) return;
    const { serverIdentityId: homeId, accountId, serverId, credentials } = account;
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/machine-secret-grants`;
    const answer = await account.request(`${path}/lent`, { method: 'GET', signal });
    if (!answer.ok || !homeId) return;
    const { lent } = SessionLentAccountsResponseV1Schema.parse(await answer.json());
    const target = lent?.subjects[0];
    if (!lent || !target) return;
    const { machineId, installationId } = target;
    if (reported && reported.machineId !== machineId) return;
    if (sent && (sent.machineId !== machineId || sent.installationId !== installationId
        || sent.installationXWingPublicKey !== lent.installation.installationXWingPublicKey)) return;
    const accounts = lent.subjects.flatMap(({ credential }) => credential.kind === 'connectedService'
        && (!reported || sameQualifiedConnectedAccountRef(reported.ref, credential))
        && (!sealed || sealed.named.some(own => sameQualifiedConnectedAccountRef(own.credential, credential)))
        ? [{ service: credential.service, accountId: credential.accountId }] : []);
    const project = !reported && lent.subjects.some(({ credential }) => credential.kind === 'startProject')
        ? await readProjectNow(account, session, { machineId, computer: createSavedSecretComputerInContext(account, lent.custodianAccountId, signal) }, signal) : undefined;
    const changed = reported ? [] : lent.subjects.flatMap(({ credential }) => credential.kind === 'savedSecret'
        && (!sent || sent.resourceIds.includes(credential.resourceId))
        ? [credential.resourceId] : []);
    const secrets = changed.length ? await readOwnSecretsNow(account, changed, signal) : [];
    // The sign-in this Session began with ended there while the person's access was Restricted. Only its own key seals the new one.
    const bringsSignIn = !reported && sealed && lent.subjects.some(({ credential }) => credential.kind === 'requesterSignIn');
    if (accounts.length === 0 && !project && secrets.length === 0 && !bringsSignIn) return;
    const readEncryptedSessionRecipient = async () => {
        const recipient = await verifyRestrictedSpawnSessionRecipientV1({ installation: lent.installation, binding: { actionId: 'session.spawn_new',
            accountEncryptionMode: 'e2ee', accountId, custodianAccountId: lent.custodianAccountId, serverIdentityId: homeId, machineId, installationId } });
        if (!recipient) return null;
        if (!encryption) return null;
        const crypto = await resolveScopedSessionCryptoContext({ sessionId, serverId, serverUrl: account.endpointUrl, token: credentials.token,
            credentials, encryption, readTransport: account.readTransport, signal, decryptEncryptionKey: async (value, scope) =>
                readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG
                    ? await encryption.decryptEncryptionKey(value, { ...scope, serverId, accountId, signal }) : null });
        if (crypto.encryptionMode !== 'e2ee') return null;
        if (!sessionKeyAgreesWithOwnerMetadataV1(session.start?.ownerMetadata, sessionId, crypto.sessionDataKey, crypto)) {
            crypto.sessionDataKey.fill(0);
            return null;
        }
        return { installationXWingPk: recipient.expected.installationXWingPk, sessionCipher: createSessionDataKeyCipher(crypto.sessionDataKey) };
    };
    const encrypted = sent && await readEncryptedSessionRecipient();
    if (encrypted === null) return;
    const installationXWingPublicKey = decodeBase64(encrypted?.installationXWingPk ?? lent.installation.installationXWingPublicKey, 'base64url');
    const { sealMachineSessionSecretGrantV1 } = await import('@happier-dev/protocol/deployments/machineSessionSecretGrantV1');
    const seal = (credential: (typeof lent.subjects)[number]['credential'], content: MachineSessionSecretGrantContentV1) =>
        sealMachineSessionSecretGrantV1({ sessionCipher: encrypted?.sessionCipher ?? null, issuer: { homeId, accountId }, content,
            subject: { v: 1, kind: 'session', sessionId, machineId, installationId, credential },
            installationXWingPublicKey, randomBytes: getRandomBytes });
    const grants = [];
    if (accounts.length > 0) for (const { account: lentAccount, result } of await lendConnectedAccountsInContext(account, accounts, signal, lent.custodianAccountId === accountId)) {
        if (!result.ok && result.code === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED) return { ok: false, errorCode: result.code,
            error: t('session.startFailure.cause.connected_account_own_machine_required'), effectAttempted: false };
        if (result.ok) grants.push(await seal({ kind: 'connectedService', ...lentAccount }, result.content));
    }
    for (const { value, ...secret } of secrets) grants.push(await seal({ kind: 'savedSecret', ...secret }, { kind: 'savedSecret', value }));
    if (project) grants.push(await seal({ kind: 'startProject' }, { kind: 'startProject', project }));
    let requesterSignInId: string | null = null;
    if (bringsSignIn && encrypted) {
        const credentials = await prepareRequesterAccountCredentials(account, { machineId, ownMachine: false }, signal);
        requesterSignInId = readOwnSignInId(credentials.token);
        if (requesterSignInId) grants.push(await seal({ kind: 'requesterSignIn' }, { kind: 'requesterSignIn', credentials }));
    }
    if (grants.length === 0) return;
    account.assertCurrent();
    await account.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ operation: 'set', sessionId, machineId, installationId, grants,
            ...(requesterSignInId ? { requesterSignInId } : {}) }) });
}

/**
 * A Session on another person's Machine has this person's AI accounts only for as long as their sign-ins last, and their
 * Project and their saved secrets as they were. Before its next start this device reads what the first one brought again and seals it for the Session anew,
 * also their Happier sign-in when the one from the start has ended there.
 * Ordinary renewal failures leave it to the start to say what is missing.
 */
export async function renewLentConnectedAccountsInContext(account: LazyActionAccountContext, session: LentSession, signal?: AbortSignal, reported?: ReportedLentAccount): Promise<ActionExecuteFailure | undefined> {
    if (account.credentialAuthorityKind !== 'account') return;
    try {
        return await withActionAccountRequestSignal(account, signal, ended => renew(account, session, ended, reported));
    } catch (error) {
        if (error instanceof AccountModeDowngradeUnverifiedError) throw error;
        throwIfAborted(signal);
        account.assertCurrent();
    }
}

/**
 * The computer's latest report is enough to try again when the person next uses the App.
 * A later answer supersedes it. Diagnostics can follow the report for the same failed turn.
 * A healthy send never asks Home about grants.
 */
export function renewReportedLentConnectedAccountInContext(
    account: LazyActionAccountContext,
    session: LentSession & Readonly<{ stopped: boolean; isRecipient: boolean; machineId: string | null }>,
    context: ActionExecutorContext,
    signal?: AbortSignal,
): Promise<ActionExecuteFailure | undefined> | undefined {
    if (session.stopped || session.isRecipient || !session.machineId || account.credentialAuthorityKind !== 'account'
        || context.surface !== 'ui' || !isPresentUserHostInvocation(context)
        || context.actionRequestAttributionV1 || context.externalActionTarget?.kind === 'machine'
        || !areServerAccountScopesEqual(getActiveServerAccountScope(), account.accountLifetime.scope)) return;

    const state = storage.getState();
    const observed = state.sessions[session.sessionId];
    if (typeof observed?.serverId !== 'string' || !areServerProfileIdentifiersEquivalent(observed.serverId, account.serverId)) return;
    const transcript = state.sessionMessages[session.sessionId];
    if (!transcript) return;
    for (let i = transcript.messageIdsOldestFirst.length - 1; i >= 0; i--) {
        const message = transcript.messagesById[transcript.messageIdsOldestFirst[i]];
        if (message?.kind === 'agent-text' && !message.isThinking && !message.peer && message.text.trim()
            && !isRuntimeIssueMessageMeta(message.meta)) return;
        if (message?.kind !== 'agent-event' || message.event.type !== 'connected-service-runtime-auth-recovery') continue;
        const { status, terminal, reason, serviceId, profileId } = message.event;
        if (status !== 'cancelled' || !terminal || (reason !== 'access_only_expired' && reason !== 'provider_access_withdrawn')) return;
        const ref = QualifiedConnectedAccountRefSchema.safeParse({ service: parseQualifiedPluginContributionKey(serviceId), accountId: profileId });
        if (ref.success) return renewLentConnectedAccountsInContext(account, session, signal, { machineId: session.machineId, ref: ref.data });
        return;
    }
}

/** Reconcile regained access when the Home pushes it, or when this Account opens the App. */
export async function reconcileWaitingRequesterSignIns(input: Readonly<{
    scope: ServerAccountScope; machineId?: string; attempted: Map<string, number>; isCurrent: () => boolean;
}>): Promise<void> {
    if (!input.isCurrent()) return;
    const account = await captureLazyActionAccountContext(input.scope.serverId, undefined, undefined, input.scope);
    try {
        if (account.credentialAuthorityKind !== 'account' || (await account.resolveAccountEncryption()).accountMode !== 'e2ee') return;
        await withActionAccountRequestSignal(account, undefined, async signal => {
            if (!input.isCurrent()) return;
            const path = REQUESTER_SIGN_IN_RENEWALS_PATH_V1 + (input.machineId ? '?machineId=' + encodeURIComponent(input.machineId) : '');
            const response = await account.request(path, { method: 'GET', signal });
            if (!response.ok) return;
            const { sessions } = RequesterSignInRenewalsResponseV1Schema.parse(await response.json());
            const [{ runWithServerRequestAuthorityForServerAccountScope }, { readSessionSnapshotForAuthority }] = await Promise.all([
                import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope'),
                import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority'),
            ]);
            for (const { sessionId, restoredAt } of sessions) {
                if (!input.isCurrent()) return;
                if ((input.attempted.get(sessionId) ?? -1) >= restoredAt) continue;
                input.attempted.set(sessionId, restoredAt);
                const opened = await runWithServerRequestAuthorityForServerAccountScope({
                    scope: input.scope, activeRequest: account.request,
                }, authority => readSessionSnapshotForAuthority({
                    authority, sessionId, signal, isCurrent: input.isCurrent, includeTurns: false,
                })).catch(() => null);
                if (!opened || opened.session.active || !input.isCurrent()) continue;
                await renewLentConnectedAccountsInContext(account, { sessionId, encryptionMode: opened.session.encryptionMode,
                    start: opened.session[SESSION_OWNER_METADATA_PROJECTION] }, signal);
            }
        });
    } finally {
        account.dispose();
    }
}
