import 'fake-indexeddb/auto';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openMachineSessionSecretGrantV1, SessionSecretGrantRequestV1Schema, SessionSecretGrantResultV1Schema, type SessionSecretGrantRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { computeTeamCredentialSourceMemberKeyV1, createTeamCredentialDirectMaterialOtherV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { socketRpcCodec } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';
import { installationRecipientAnswerFixture, installationXWingSeedFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { sync } = await import('@/sync/syncEngine');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');

afterEach(async () => { await standardCleanup(); await homes.reset(); });

const accountId = 'member';
const sessionId = 'shared-model-session';
const machineId = 'machine-1';
const installationId = 'installation-1';
const selection = { kind: 'team_credential_provider_model' as const, teamId: 'team', resourceId: 'shared-model',
    expectedResourceRevision: 3, deliveryMode: 'direct' as const, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };
const { kind: _kind, ...sharedRoute } = selection;

/** The Home's Session key is either the one the owner record names, or another one made with the Account's public key. */
async function changeModel(servedKey: 'named by the owner' | 'another key', effort?: 'high' | 'low', change: 'choose' | 'cancel' = 'choose', sourceSignedOut = false, sessionCache: 'open' | 'cold' | 'foreign-legacy' = 'open') {
    const homeId = `srv_model_key_${servedKey === 'another key' ? 'other' : 'own'}`;
    const serverUrl = `https://${homeId.replaceAll('_', '-')}.test`;
    const secret = new Uint8Array(32).fill(24);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const serverId = await homes.addHome({ name: 'Home', serverUrl, accountId, serverIdentityId: homeId,
        accountEncryptionMode: 'e2ee', currentAccount: true, credentials });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId }),
    });

    const metadata = { host: 'host', homeDir: '/home/user', path: '/project', machineId, flavor: 'codex',
        ...(effort ? { sessionConfigOptionOverridesV1: {
            v: 1 as const, updatedAt: 12, overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: effort, updatedAt: 12 } },
        } } : {}) };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected owner metadata');
    const ownerKey = new Uint8Array(32).fill(21);
    const contentRoot = deriveAccountContentRootV2(secret);
    const accountPublicKey = tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey({ type: 'legacy', secret })).publicKey;
    const served = servedKey === 'named by the owner'
        ? { dataKey: ownerKey, envelope: sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', contentRoot, dataKey: ownerKey, randomBytes: getRandomBytes }) }
        : { dataKey: new Uint8Array(32).fill(66), envelope: sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session',
            recipientPublicKey: accountPublicKey, dataKey: new Uint8Array(32).fill(66), randomBytes: getRandomBytes }) };
    const session = { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata }), encryptionMode: 'e2ee' as const,
        metadata: await createSessionDataKeyCipher(served.dataKey).seal({ v: 1 }), dataEncryptionKey: encodeBase64(served.envelope),
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes: getRandomBytes,
            ownerMetadata: { ...owner.ownerMetadata, sessionId, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, ownerKey) } }) };
    for (const path of [`GET /v2/sessions/${sessionId}`, `GET /v2/sessions/${sessionId}?accessProjectionVersion=1`]) homes.answer(serverId, path, { body: { session } });
    for (const path of ['GET /v2/sessions', 'GET /v2/sessions/active']) homes.answer(serverId, path, {
        body: { sessions: sessionCache === 'open' ? [session] : [], nextCursor: null, hasNext: false },
    });

    const { publicKey } = installationKeyPairFixture(new Uint8Array(32).fill(7));
    homes.answer(serverId, 'POST /v1/actions/session.model.set/execution-authorization', { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-authorization', installationRecipient: installationRecipientAnswerFixture({ publicKey }, installationId),
            binding: { accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId, machineId,
                custodianAccountId: 'computer-owner', installationId, accountEncryptionMode: 'e2ee', actionId: 'session.model.set',
                requestId: envelope.requestId, target: envelope.target, sessionDirectTeamModel: selection, sessionDirectTeamModelNeedsGrant: true,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
        }) };
    } });
    const grants: SessionSecretGrantRequestV1[] = [];
    homes.answer(serverId, `POST /v1/sessions/${sessionId}/machine-secret-grants`, { select: body => {
        const request = SessionSecretGrantRequestV1Schema.parse(body);
        grants.push(request);
        return { body: SessionSecretGrantResultV1Schema.parse({ ok: true, grants: [], ...(request.operation === 'set' ? {
            metadataWrite: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: session.metadataVersion + 1 },
                agentState: { version: session.agentStateVersion ?? 0 } },
        } : {}) }) };
    } });
    const kem = await loadXWingDraft11();
    const member = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const materialPath = '/v2/teams/team/credential-resources/shared-model/direct-material';
    homes.answer(serverId, `POST ${materialPath}`, { select: () => {
        if (sourceSignedOut) return { status: 409, body: { error: 'connected_service_credential_reconnect_required' } };
        const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: homeId,
            teamId: selection.teamId, resourceId: selection.resourceId, resourceRevision: 3, recipientAccountId: accountId,
            sourceMember: { kind: 'connected_account' as const, service: { pluginId: 'acme.gateway', localId: 'service' }, connectedAccountId: 'team-account' },
            sourceVersion: 'source-version', material: { kind: 'qualified_connected_account' as const,
                credential: { v: 1 as const, values: { accessToken: 'team-value' } }, configuration: null, authenticationModeId: 'token' } };
        const { homeServerIdentityId, teamId, resourceId, resourceRevision, recipientAccountId, sourceVersion } = payload;
        return { body: { status: 'ready', recipientMode: 'e2ee',
            stored: createTeamCredentialDirectMaterialOtherV1({ payload, recipientPublicKey: member.publicKey, kem, randomBytes: getRandomBytes }),
            expected: { homeServerIdentityId, teamId, resourceId, resourceRevision, recipientAccountId, sourceVersion,
                sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(payload.sourceMember) } } };
    } });

    const mountedHome = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId, credentials,
        request: createSessionReadBatchFetchBoundary(homes.request), configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'timeout').mockReturnValue(socket);
            // The Session goes back to the shared model it runs on, and its computer can't write that down for the person.
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, call) => {
                if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
                const cipher = createSessionDataKeyCipher(served.dataKey);
                const content = { mode: 'e2ee' as const, cipher: { encryptRaw: cipher.seal, decryptRaw: async (sealed: string) => {
                    const opened = await cipher.open(sealed);
                    return opened.status === 'authenticated' ? opened.value : null;
                } } };
                const { callId } = await socketRpcCodec.decodeRequestParams(content, call.params, call.method);
                return { ok: true, result: await socketRpcCodec.encodeResponse(content, { ok: true, status: 'applied',
                    activeSelection: { agentTargetKey: selection.agentTargetKey, providerConnectionId: null, modelId: selection.modelId },
                    unsavedIntent: { updatedAt: 9, ref: { source: 'team_resource', ...sharedRoute } } }, callId) };
            });
        } });
    onTestFinished(() => mountedHome.dispose());
    await settleInitialHomeReadsForTest();
    await publishMachineInventoryForTest({ serverId, accountId }, [createHydratedPlainMachineFixture({ id: machineId, accountId })]);
    if (sessionCache === 'open') {
        await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false })).resolves.toMatchObject({ kind: 'available' });
    } else if (sessionCache === 'foreign-legacy') {
        storage.setState({ sessionLocalStateScope: { serverId: 'stale-other-home', accountId },
            sessions: { [sessionId]: createSessionFixture({ id: sessionId, active: true, metadata: { ...metadata, flavor: 'gemini' } }) } });
    }

    const executorOptions = {
        readSelectedTeamModelOptions: () => effort ? [{
            id: PROVIDER_REASONING_EFFORT_OPTION_ID, name: 'Thinking', type: 'select' as const, currentValue: 'medium',
            options: [{ name: 'Low', value: 'low' }, { name: 'Medium', value: 'medium' }],
        }] : undefined,
    };
    const context = { serverId, surface: 'ui' as const, expectedAccountId: accountId };
    const executor = createDefaultActionExecutor(executorOptions);
    const result = change === 'cancel' ? await executor.execute('session.model.unarm', { sessionId }, context)
        : await executor.execute('session.model.set', { sessionId, teamCredentialModel: selection, applyTiming: 'next_prompt' }, context);
    return { result, grants, opened: homes.requestsFor(materialPath), homeId, ownerKey, publicKey, secret, paths: homes.requests.map(({ path }) => path) };
}

it.each([['choose', 'intent_updated'], ['cancel', 'applied']] as const)('seals the shared value with the Session key its owner record names (%s)', async (change, status) => {
    const { result, grants, opened, homeId, ownerKey, publicKey } = await changeModel('named by the owner', undefined, change);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status } });
    expect(opened).toHaveLength(1);
    expect(grants.map(request => request.operation)).toEqual(['pick', 'set']);
    const written = grants[1];
    if (written?.operation !== 'set') throw new Error('Expected the sealed value');
    await expect(openMachineSessionSecretGrantV1({ issuer: { homeId, accountId }, grant: written.grants[0]!, machineId, installationId, sessionId,
        installationXWingSeed: installationXWingSeedFixture(publicKey), sessionCipher: createSessionDataKeyCipher(ownerKey),
    })).resolves.toMatchObject({ kind: 'teamCredential', payload: { material: { credential: { values: { accessToken: 'team-value' } } } } });
});

it('preserves the shared model refusal and directs the borrower to the sharer', async () => {
    const { result, grants } = await changeModel('named by the owner', undefined, 'choose', true);
    const code = 'connected_service_credential_reconnect_required';
    expect(result).toMatchObject({ ok: false, errorCode: code,
        details: { teamCredential: { v: 1, resourceId: selection.resourceId, reasonCode: code } } });
    expect(grants.map(request => request.operation)).toEqual(['pick']);
    const { t } = await import('@/text');
    const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');
    expect(resolveActionExecutionFailureMessage(result, 'Unexplained refusal', { closedCodesOnly: true }))
        .toContain(t('teams.credentials.recovery.ownerHandoff'));
});

it.each([['high', null], ['low', 'low']] as const)('commits the chosen model and the corresponding %s effort in the same owner write',
    async (effort, expected) => {
        const { result, grants, secret } = await changeModel('named by the owner', effort);
        expect(result).toMatchObject({ ok: true, result: { status: 'intent_updated' } });
        const written = grants.find(request => request.operation === 'set');
        if (written?.operation !== 'set' || !written.modelChange) throw new Error('Expected the model change');
        const owner = openSessionOwnerMetadataEnvelopeV1({
            envelope: written.modelChange.ownerMetadata, accountMode: 'e2ee', material: { type: 'legacy', secret },
        });
        expect(owner).toMatchObject({ ok: true, ownerMetadata: { runtime: {
            modelSelectionIntentV2: { ref: { modelId: selection.modelId } },
            sessionConfigOptionOverridesV1: { overrides: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: expected } } },
        } } });
    });

it('opens and sends nothing when the served key is not the one the owner record names', async () => {
    const { result, grants, opened, paths } = await changeModel('another key');
    expect(opened).toHaveLength(0);
    expect(grants).toEqual([]);
    expect(result, JSON.stringify({ result, paths })).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
});

it.each(['cold', 'foreign-legacy'] as const)('saves the signed model choice from the admitted Home Session when the local cache is %s', async sessionCache => {
    const { result, grants, opened, paths } = await changeModel('named by the owner', undefined, 'choose', false, sessionCache);
    expect(result, JSON.stringify({ result, paths })).toMatchObject({ ok: true, result: { status: 'intent_updated' } });
    expect(opened).toHaveLength(1);
    expect(grants.map(request => request.operation)).toEqual(['pick', 'set']);
});
