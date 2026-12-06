import { AccountScopedResealCompletionResponseSchema, type AccountScopedResealCompletionRequest } from '@happier-dev/protocol/account/encryptionMode';
import { prepareAccountSettingsReseal } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openConnectedServiceCredentialCiphertext, sealConnectedServiceCredentialCiphertext } from '@happier-dev/protocol/connect/connectedServiceCipher';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { isLegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { ConnectedServiceApiError } from '@/sync/api/account/connectedServiceApiError';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { captureLazyActionAccountContext, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { createUiConnectedAccountCredentialPersistence } from '@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { fetchSettingsV2Content } from './accountSettingsBaseline';
import { postAccountSettingsV2 } from './writeback/postAccountSettingsV2';
import { createRemoteAlertPolicyWriteback } from './writeback/remoteAlertPolicyWriteback';

export async function runSelectedAccountReseal(
    scope: AccountSettingsScope,
    refs: readonly QualifiedConnectedAccountRef[],
): Promise<void> {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        await withActionAccountRequestSignal(account, undefined, async signal => {
            const { credentials } = account;
            if (!isLegacyAuthCredentials(credentials) || credentials.custody === 'historical') return;
            const currentness = await account.readBorrowedAccountEncryptionCurrentness(signal);
            const { accountScopedWriteV2At, accountScopedResealComplete } = currentness;
            if (currentness.mode !== 'e2ee' || accountScopedWriteV2At == null || accountScopedResealComplete) return;

            const snapshot = resolveCurrentAccountScopedCryptoMaterialSnapshot({
                credentials, accountCurrentness: currentness, includeContentRoot: true, serverId: account.serverId,
            });
            if (!snapshot?.material.contentRoot) throw new Error('account_scoped_reseal_custody_unavailable');
            const policy = { accountScopedWriteV2At, material: snapshot.material, randomBytes: getRandomBytes };
            const seed = deriveAccountXWingSeedV1(snapshot.material.contentRoot);
            let accountXWingPk: string;
            try {
                const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
                const recipient = await createXWingDraft11Recipient(seed);
                accountXWingPk = encodeBase64(recipient.publicKey, 'base64url');
                recipient.secretKey.fill(0);
            } finally {
                seed.fill(0);
            }

            const request = (path: string, init?: RequestInit) => {
                account.assertCurrent();
                return account.request(path, { ...init, signal }, { includeAuth: false, retry: 'none' });
            };
            const post = (path: string, body: unknown) => request(path, {
                method: 'POST',
                headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const remoteAlerts = createRemoteAlertPolicyWriteback({ request, credentials });
            let baseline = await fetchSettingsV2Content({ request, credentials });
            let settingsVersion: number | undefined;
            // Re-evaluate the exact competing CAS winner once within this wake.
            for (let attempt = 0; attempt < 2; attempt++) {
                const candidate = prepareAccountSettingsReseal({ ...policy, snapshot: baseline });
                if (candidate.status === 'current') {
                    settingsVersion = baseline.version;
                    break;
                }
                if (candidate.status !== 'replace') throw new Error('account_scoped_reseal_settings_unreadable');
                const remotePolicy = await remoteAlerts.prepare(
                    candidate.document, candidate.document, baseline.remoteAlertPolicyWriteSupported,
                );
                const result = await postAccountSettingsV2({
                    request, credentials,
                    update: { expectedVersion: candidate.expectedVersion, content: candidate.content, ...remotePolicy },
                });
                if ('success' in result && result.success) {
                    settingsVersion = result.version;
                    break;
                }
                if (result.error !== 'version-mismatch') throw new Error('account_scoped_reseal_settings_conflict');
                baseline = { ...baseline, content: result.currentContent ?? null, version: result.currentVersion };
            }
            if (settingsVersion === undefined) throw new Error('account_scoped_reseal_settings_conflict');

            const persistence = createUiConnectedAccountCredentialPersistence(account, signal);
            const revisions: AccountScopedResealCompletionRequest['credentials'] = [];
            for (const ref of refs) {
                let settled = false;
                for (let attempt = 0; attempt < 2; attempt++) {
                    const credential = await persistence.readCredential(ref);
                    if (credential === null || credential.content.t === 'plain') {
                        settled = true;
                        break;
                    }
                    if (credential.revisionSemantics !== 'revisioned' || credential.authenticationModeId === null) {
                        throw new Error('account_scoped_reseal_credential_revision_unavailable');
                    }
                    const opened = openConnectedServiceCredentialCiphertext({ material: snapshot.material, ciphertext: credential.content.c });
                    if (!opened) throw new Error('account_scoped_reseal_credential_unreadable');
                    if (opened.format === 'account_scoped_v2') {
                        revisions.push({ ref, revision: credential.credentialRevision });
                        settled = true;
                        break;
                    }
                    try {
                        const applied = await persistence.mutateCredential({
                            ref, authenticationModeId: credential.authenticationModeId,
                            expectedCredentialRevision: credential.credentialRevision,
                            expectedConfigurationRevision: credential.configurationRevision,
                            metadata: credential.metadata,
                            content: { t: 'encrypted', c: sealConnectedServiceCredentialCiphertext({ ...policy, payload: opened.value }) },
                        });
                        revisions.push({ ref, revision: applied.credentialRevision });
                        settled = true;
                        break;
                    } catch (error) {
                        if (!(error instanceof ConnectedServiceApiError) || error.status !== 409) throw error;
                    }
                }
                if (!settled) throw new Error('account_scoped_reseal_credential_conflict');
            }

            const response = await post('/v1/account/encryption/reseal/complete', {
                accountXWingPk, expectedSettingsVersion: settingsVersion, credentials: revisions,
            } satisfies AccountScopedResealCompletionRequest);
            if (!response.ok) throw new Error('account_scoped_reseal_inventory_conflict');
            AccountScopedResealCompletionResponseSchema.parse(await response.json());
        });
    } finally {
        account.dispose();
    }
}
