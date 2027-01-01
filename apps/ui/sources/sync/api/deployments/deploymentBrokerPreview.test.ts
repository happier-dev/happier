import { afterEach, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { formatSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
    createBrokerPressSigningInputV1,
    verifyBrokerOwnerSignatureV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    buildDeploymentPreviewEnvironmentQueryV1,
    DeploymentEnvironmentListInputV1Schema,
    DeploymentNativePreviewLinkCandidateV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { removeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    createLegacyAccountEncryptionCurrentnessFixture,
    createPlainAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { prepareInstalledBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import { plainInstalledBrokerSignerKey } from '@/sync/ops/actions/plainInstalledBrokerSigner';
import * as appConfig from '@/sync/runtime/appConfig';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiDeploymentActionDeps } = await import('./deploymentActions');
const originalPlatform = Platform.OS;

afterEach(async () => {
    vi.restoreAllMocks();
    await homes.reset();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
});

it.each([
    { client: 'mobile', candidateCount: 2, mode: 'plain', unavailableCredential: 'none' },
    { client: 'mobile', candidateCount: 20, mode: 'plain', unavailableCredential: 'none' },
    { client: 'mobile', candidateCount: 2, mode: 'e2ee', unavailableCredential: 'none' },
    { client: 'mobile', candidateCount: 20, mode: 'e2ee', unavailableCredential: 'none' },
    { client: 'mobile', candidateCount: 2, mode: 'e2ee', unavailableCredential: 'old-encryption-key' },
    { client: 'mobile', candidateCount: 2, mode: 'e2ee', unavailableCredential: 'old-signing-key' },
    { client: 'desktop', candidateCount: 2, mode: 'plain', unavailableCredential: 'none' },
    { client: 'desktop', candidateCount: 2, mode: 'e2ee', unavailableCredential: 'none' },
] as const)('looks up $candidateCount Broker preview candidates for a $mode Account with one Home read and one signed job per signing key ($unavailableCredential, $client)', async (scenario) => {
    const { candidateCount, mode, unavailableCredential } = scenario;
    const desktop = scenario.client === 'desktop';
    const secureStorage = desktop ? createDesktopSecureStorageBoundary() : undefined;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: desktop ? 'web' : 'ios' });
    if (secureStorage) {
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secureStorage.invoke });
    }
    const homeId = 'srv_native_broker_preview';
    const homeOrigin = 'https://native-broker-preview.test';
    const accountId = 'preview-owner';
    const secret = mode === 'e2ee' ? new Uint8Array(32).fill(27) : undefined;
    const nativePreviewAccountCurrentness = secret
        ? createLegacyAccountEncryptionCurrentnessFixture({ secret }) : createPlainAccountEncryptionCurrentnessFixture();
    const serverId = await homes.addHome({
        name: 'Installed Broker preview', serverUrl: homeOrigin, serverIdentityId: homeId,
        accountId, currentAccount: true, active: false, accountEncryptionMode: mode,
        ...(secret ? { credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } } : {}),
    });
    const account = await captureLazyActionAccountContext(serverId);
    const signerKey = await plainInstalledBrokerSignerKey(homeId, accountId);
    try {
        const { publicKey, secretKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(17));
        secretKey.fill(0);
        const brokerId = 'preview-broker';
        const wrappingKey = { keyId: 'broker-key', publicKey: encodeBase64(publicKey, 'base64url') };
        const pin = { v: 1 as const, homeOrigin, homeId, brokerId, wrappingKey, proofLifetimeMs: 55_000,
            callbackUrl: 'https://broker.example.test/v1/broker/oauth/callback',
            appCallbackUrl: 'https://app.example.test/oauth/connected-account/callback' };
        if (desktop) {
            vi.stubEnv('APP_MANIFEST', JSON.stringify({ extra: { app: { happierCloudBrokerPin: pin } } }));
        } else {
            vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ ...appConfig.loadAppConfig(), happierCloudBrokerPin: pin });
        }
        const repository = { kind: 'github', deployment: 'https://github.com', repository: 'example/app' } as const;
        const selector = { pullRequestNumber: 42, headBranch: 'preview', headSha: 'a'.repeat(40) };
        const target = { pluginId: 'happier.deploy.vercel', localId: 'runtime' };
        const credentials = { homeId, accountId, encryptionMode: mode, credentials: account.credentials,
            isCurrent: () => account.accountLifetime.isCurrent() };
        const oldCredentials = { token: account.credentials.token, secret: encodeBase64(new Uint8Array(32).fill(28), 'base64url') };
        const signedEntries = await Promise.all(Array.from({ length: 2 }, async (_, index) => {
            const resourceId = `credential-${index}`;
            const signing = index === 0 && unavailableCredential === 'old-signing-key'
                ? { ...credentials, credentials: oldCredentials } : credentials;
            const entry = await prepareInstalledBrokerEntry(signing, {
                brokerId, wrappingKey, secret: `provider-secret-${index}`,
                entry: { entryVersion: 1, entryId: randomUUID(), ref: { savedSecret: resourceId, revision: 1 },
                    authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, settings: {}, destination: null },
            });
            if (!entry) throw new Error('Expected the App to enroll a Broker entry');
            return { resourceId, entry };
        }));
        if (secureStorage && mode === 'plain') {
            expect(secureStorage.values.get(signerKey)).toEqual(expect.any(String));
        }
        const contentPublicKey = mode === 'e2ee' ? (await createEncryptionFromAuthCredentials(account.credentials)).contentDataKey : null;
        const candidates = Array.from({ length: candidateCount }, (_, index) => {
            const { resourceId, entry: { entryDigest, signedEntry } } = signedEntries[index % signedEntries.length]!;
            const identity = { environmentId: `environment-${index}`, targetLinkId: `link-${index}` };
            const name = `Credential ${index % signedEntries.length}`;
            const common = { name, kind: 'token' as const, brokerEntry: { entryDigest, signedEntry } };
            const key = new Uint8Array(32).fill(index + 1);
            const storedContent = contentPublicKey
                ? sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, resourceDataKey: key,
                    content: { v: 1, ...common, value: 'provider-secret' }, randomBytes: getRandomBytes })
                : sealSavedSecretResourceStoredContentV1({ mode: 'plain', resourceId, content: { v: 4, ...common } });
            // Home projects no usable owner envelope when the stored envelope names an older key.
            const staleEnvelope = index === 0 && unavailableCredential === 'old-encryption-key';
            const recipientEnvelope = contentPublicKey && !staleEnvelope ? {
                encryptedDataKey: sealLegacySessionDataKeyEnvelopeFixtureV1(key, encodeBase64(contentPublicKey, 'base64')),
                recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey),
            } : null;
            return DeploymentNativePreviewLinkCandidateV1Schema.parse({
                ...identity, repository, selector,
                candidate: { entryDigest, target, operands: { v: 1, serverId: homeId, ...identity,
                    expectedRevision: 2, expectedTargetLinkRevision: 1,
                    credentialPrincipal: { kind: 'account', accountId,
                        purpose: { consumer: { pluginId: target.pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                        target: { kind: 'hosted', hostedCredential: { resourceId, resourceRevision: 1 } } },
                    providerIdentity: { providerAccountId: 'provider-account', providerResourceId: `project-${index}`, providerEnvironment: 'production' },
                    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                    repositoryAccess: { status: 'ready', repository },
                } },
                entryMaterial: { resourceId, encryptionMode: mode, storedContent, recipientEnvelope,
                    entry: { ref: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId }),
                        source: 'shared_resource', relationship: 'owner', name, kind: 'token', ownerAccountId: accountId,
                        revision: 1, materialStatus: staleEnvelope ? 'preparing_encrypted_access' : 'ready', capabilities: {
                            use: true, rename: true, rotate: true, manageAccess: true, delete: true,
                        } } },
            });
        });
        const listPath = '/v1/deployments/environments';
        const actionId = DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1;
        const actionPath = `/v1/actions/${actionId}`;
        const page = { ok: true, items: [], nextCursor: null };
        const ordinary = { environmentId: 'legacy-environment', targetLinkId: 'legacy-link', result: { v: 1, kind: 'unmatched' } };
        const signedCandidates = unavailableCredential === 'none' ? candidates : candidates.slice(1);
        const completed = signedCandidates.map(({ environmentId, targetLinkId }) => ({
            environmentId, targetLinkId, result: { v: 1, kind: 'unmatched' },
        }));
        const refused = unavailableCredential === 'none' ? [] : [{
            environmentId: candidates[0]!.environmentId, targetLinkId: candidates[0]!.targetLinkId,
            failure: { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' },
        }];
        const refusedEntryDigest = unavailableCredential === 'old-signing-key' ? candidates[0]!.candidate.entryDigest : undefined;
        homes.answer(serverId, `GET ${listPath}`, { select: (_payload, request) => {
            expect(new URL(request.url).searchParams.get('includeNativePreviewCandidates')).toBe('true');
            return { body: { ...page, nativePreviews: [ordinary, ...candidates], nativePreviewAccountCurrentness,
                ...(mode === 'plain' ? { artifacts: [] } : {}) } };
        } });
        homes.answer(serverId, `POST ${actionPath}`, { select: payload => {
            const submitted = ExternalActionRequestEnvelopeV1Schema.parse(payload);
            // The service refuses a job for an entry that never moved to this device's key.
            const notMoved = DeploymentEnvironmentListInputV1Schema.parse(submitted.input).previewBrokerJob?.press.request.entries
                .some(entry => entry.entryDigest === refusedEntryDigest);
            return { body: { v: 1, actionId, requestId: submitted.requestId,
                execution: notMoved ? { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' } : { ok: true, result: { ...page, nativePreviews: [...completed].reverse() } } } };
        } });

        const before = homes.requests.length;
        const result = await createUiDeploymentActionDeps(account, mode === 'plain' ? () => {} : undefined).deploymentAction!(actionId, {
            ...buildDeploymentPreviewEnvironmentQueryV1(serverId, repository, ['42']),
            projection: 'findPreview', findPreview: selector,
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
        const requests = homes.requests.slice(before);
        expect(result).toEqual({ ...page, nativePreviews: [ordinary, ...refused, ...completed] });
        const post = requests.filter(request => request.method === 'POST' && request.path === actionPath).at(-1);
        const posted = ExternalActionRequestEnvelopeV1Schema.parse(post?.input);
        const repeat = DeploymentEnvironmentListInputV1Schema.parse(posted.input);
        expect(repeat).toMatchObject({ serverId: homeId, findPreview: selector, includeNativePreviewCandidates: true });
        const job = repeat.previewBrokerJob;
        if (!job) throw new Error('Expected one signed Broker job');
        expect(job.input).toEqual({ kind: 'findPreview', repository, selector, candidates: signedCandidates.map(row => row.candidate) });
        expect(job.press.request.entries.map(entry => entry.entryDigest).sort())
            .toEqual([...new Set(signedCandidates.map(row => row.candidate.entryDigest))].sort());
        const ownerKey = signedEntries[1]!.entry.signedEntry.entry.ownerSigningPublicKey;
        await expect(verifyBrokerOwnerSignatureV1(ownerKey, job.press.signature, createBrokerPressSigningInputV1(job.press.request)))
            .resolves.toBe(true);
        expect(requests.map(request => [request.method, request.path.split('?')[0]])).toEqual([
            ['GET', listPath], ...(refusedEntryDigest ? [['POST', actionPath]] : []), ['POST', actionPath],
        ]);
    } finally {
        account.dispose();
        await removeDeviceLocalStorageString(signerKey);
    }
});
