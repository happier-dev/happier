import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { tagMachineInstallationPairingCandidateV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeHex } from '@/encryption/hex';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { resolveServerProfileScopeId, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { ManagedMachineCreationProgress } from './managedMachineCreation';

installApprovalCommonModuleMocks();
const { runManagedMachineCreation, resumeManagedMachineCreation } = await import('./managedMachineCreation');

const homeId = 'srv_home_creates';
const serverUrl = 'https://home-creates.test';
const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Box', choices: {} };
const preset = { id: 'box', homeId, revision: 2, owner: { kind: 'account' as const, accountId: 'person' }, contentEncryptionMode: 'plain' as const,
    launch, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } };
const row = { id: 'made', homeId, custodianAccountId: 'person', preset: { id: preset.id, revision: 2, contentEncryptionMode: 'plain' as const },
    allocation: 'unsubmitted' as const, creationState: 'active' as const, desired: 'start' as const, desiredWhen: 'now' as const, intentRevision: 1,
    retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true, homeCreation: { pending: true as const } } satisfies ManagedOpaquePresetMachineV1;
const presetContent = { content: { t: 'plain' as const, v: { v: 1 as const, name: 'Box', launch } }, recipientEnvelope: null };
const requestId = '5f1a53b0-45c5-4d14-a4c0-3a39f1a6e111';
const token = createAccountTokenForTests('person', { currentAccount: true });

async function encryptedPairing(funded = false) {
    const secret = nacl.randomBytes(32);
    const credentials = { token, secret: encodeBase64(secret, 'base64url') };
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const ordinaryCurrentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId: 'person', recoverySecret: secret,
        incumbentSigningSeed: secret, pqSigningSeed: deriveAccountSigningSeedV2(secret) });
    const currentness = { ...ordinaryCurrentness, ...projection };
    const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: 'person', encryption, ...(funded ? { provesAccount: true } : {}), preset: {
        presetId: preset.id, content: funded ? { v: 1, name: 'Box', funding: { kind: 'home', size: 'small' } } : presetContent.content.v,
        randomBytes: nacl.randomBytes,
        recipientCensus: [createManagedPresetRecipientCensusFixture({
            accountId: 'person', contentPublicKey: encryption.contentDataKey, currentness,
        })],
    } });
    const installationId = 'home-installation';
    const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: 'person', managedId: row.id, installationId });
    const terminal = nacl.box.keyPair();
    const pairingSecret = nacl.randomBytes(32);
    const installationBindingCandidate = tagMachineInstallationPairingCandidateV1({
        candidate: { v: 1, installationId, machineId, supportsRestrictedMachine: true, supportsAccountSigningKeyPin: true,
            installationMlDsa65Pk: encodeBase64(installationKeyPairFixture().publicKey, 'base64url'),
            installationXWingPk: encodeBase64((await createXWingDraft11Recipient(nacl.randomBytes(32))).publicKey, 'base64url'),
        },
        pairingSecret, terminalPublicKey: terminal.publicKey,
    });
    const facts = { requestId, terminalAuthRequestId: 'home-terminal', installationId, machineId,
        publicKeyHex: encodeHex(terminal.publicKey).toLowerCase() };
    const createdAtMs = Date.now();
    const plaintext = new TextEncoder().encode(JSON.stringify({ ...facts, homeId, accountId: 'person', managedId: row.id,
        publicKey: encodeBase64(terminal.publicKey), secret: encodeBase64(pairingSecret, 'base64url'),
        createdAtMs, expiresAtMs: createdAtMs + 60_000,
    }));
    const settings = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: { type: 'dataKey', machineKey: encryption.getContentPrivateKey() },
        payload: { managedMachineCreationEnabled: true }, randomBytes: nacl.randomBytes,
    }) };
    return { credentials, ordinaryCurrentness, currentness, installationBindingCandidate, settings,
        presetContent: projectManagedMachinePresetForRecipientV1({ content: sealed.content, recipients: sealed.recipients, recipientAccountId: 'person' }),
        foregroundPairing: { ...facts, sealedPairing: {
            t: 'encrypted', c: encodeBase64(sealBoxBundle({ plaintext, recipientPublicKey: encryption.contentDataKey, randomBytes: nacl.randomBytes })),
        } },
    };
}

/** The person's Home: it takes the press, and its own worker and the new computer change the row. */
async function openHome(pairing?: Awaited<ReturnType<typeof encryptedPairing>>) {
    await upsertAndActivateServer({ serverUrl });
    const profile = await setServerProfileIdentityForUrl(serverUrl, homeId);
    if (!profile) throw new Error('Expected the Home identity to be saved');
    const serverId = resolveServerProfileScopeId(profile);
    await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, pairing?.credentials ?? { token });
    const machine: ManagedOpaquePresetMachineV1 = pairing ? { ...row, preset: { ...row.preset, contentEncryptionMode: 'e2ee' } } : row;
    const home = { machine, presses: [] as { input: unknown; originalActionEnvelope?: { input: unknown } }[],
        pairingAnswers: [] as unknown[], requestedPairing: false, pairingFailure: false,
        session: null as string | null, reads: 0, deletes: [] as unknown[], keepsAfterDelete: false, serverId,
        async change(next: Partial<ManagedOpaquePresetMachineV1>) {
            home.machine = { ...home.machine, ...next };
            publishHomeAccountChange(serverId, undefined, { source: 'socket', managedMachineChangedIds: [row.id] });
        } };
    setRuntimeFetch(async (url, init) => {
        const { pathname, search } = new URL(String(url));
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
        if (pathname === '/v2/account/settings') return Response.json({
            version: 1, content: pairing?.settings ?? { t: 'plain', v: { managedMachineCreationEnabled: true } },
        });
        if (pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId: homeId } },
        }));
        if (pairing) {
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (pathname + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(pairing.currentness);
            if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return Response.json(pairing.ordinaryCurrentness);
            if (pathname === '/v1/auth/request/status') return Response.json({
                status: 'pending', supportsV2: true, installationBindingCandidate: pairing.installationBindingCandidate,
            });
            if (pathname === '/v1/auth/response') {
                home.pairingAnswers.push(body);
                return home.pairingFailure ? Response.json({ error: 'controller_pairing_required' }, { status: 409 })
                    : Response.json({ success: true });
            }
        }
        const accountRead = createPlainAccountReadHttpResponse(pathname, init);
        if (accountRead) return accountRead;
        if (pathname === '/v1/machines/managed/controller/admit') { home.presses.push(body); return Response.json({ machine: home.machine, presetContent: { content: presetContent.content, recipients: [] }, replayed: false }); }
        if (pathname === '/v1/machines/managed/actions/get') {
            home.reads++;
            if (body?.includeForegroundPairing === true) home.requestedPairing = true;
            return Response.json({ machine: home.machine, presetContent: pairing?.presetContent ?? presetContent,
                ...(pairing && home.machine.homeCreation?.pending ? { foregroundPairing: pairing.foregroundPairing } : {}) });
        }
        if (pathname === '/v1/machines/managed/actions/birth.get') return Response.json({ source: home.session ? { kind: 'session', sessionId: home.session } : null });
        if (pathname === '/v1/machines/managed/actions/references.get') return Response.json({ homeId, machineId: null, coverage: 'complete', references: [], unavailable: [] });
        if (pathname === '/v1/machines/managed/controller/admit-control') {
            home.deletes.push(body);
            home.machine = { ...home.machine, creationState: 'canceled', desired: 'delete', homeCreation: {},
                ...(home.keepsAfterDelete ? { cleanup: { disposition: 'pending', reason: 'delete_requested' } } : { allocation: 'confirmed-absent' }) };
            return Response.json({ machine: home.machine, presetContent: { content: presetContent.content, recipients: [] }, replayed: false });
        }
        throw new Error(`Unexpected request: ${pathname} ${JSON.stringify(body)}`);
    });
    onTestFinished(resetRuntimeFetch);
    return home;
}

function press(home: Awaited<ReturnType<typeof openHome>>, cancelRequested?: AbortSignal) {
    const progress: ManagedMachineCreationProgress[] = [];
    const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true, selection: { kind: 'preset', homeId, id: preset.id, revision: 2 },
        presetContentOverride: { content: presetContent.content }, presetOrigin: { ...managedMachinePresetOrigin(preset), name: 'Box' } });
    const agentStart = { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        directory: { kind: 'path' as const, path: '/work' }, creationKey: SessionCreationKeyV1Schema.parse('press-1'), initialInput: { text: 'Tidy the README' } };
    const result = runManagedMachineCreation({ draft, agentStart, acquisition: { requestId: '5f1a53b0-45c5-4d14-a4c0-3a39f1a6e111', selection: draft.selection },
        scope: { serverId: home.serverId, accountId: 'person' }, signal: new AbortController().signal, isCurrent: () => true, cancelRequested,
        reviewDelete: async () => { throw new Error('Nothing was made to ask about'); },
        onAcquisitionChange: () => {}, onProgress: value => progress.push(value), onApprovalPending: () => { throw new Error('Unexpected approval'); } });
    return { result, progress, agentStart };
}

describe('a computer the person\'s Home makes', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it.each([
        { choice: 'their own provider', homeFunding: undefined, answers: 0 },
        { choice: 'the Home’s computer', homeFunding: { kind: 'home', size: 'small' } as const, answers: 1 },
    ])('only answers a pending guest pairing when this Start chose $choice', async ({ homeFunding, answers }) => {
        const pairing = await encryptedPairing();
        const home = await openHome(pairing);
        const scope = { serverId: home.serverId, accountId: 'person' };
        const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
            selection: { kind: 'preset', homeId, id: preset.id, revision: preset.revision },
            presetContentOverride: { content: pairing.presetContent.content },
            presetOrigin: { ...managedMachinePresetOrigin(preset), homeFunding },
        });
        const cancel = new AbortController();
        const result = runManagedMachineCreation({ draft, acquisition: { requestId, selection: draft.selection, managedId: row.id },
            scope, signal: cancel.signal, isCurrent: () => true,
            reviewDelete: async () => { throw new Error('Unexpected delete'); }, onAcquisitionChange: () => {}, onProgress: () => {},
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        });
        try {
            await vi.waitFor(() => expect(home.reads).toBeGreaterThanOrEqual(3));
            home.session = 'started';
            await home.change({ allocation: 'bound', enrolledMachineId: pairing.foregroundPairing.machineId, homeCreation: {} });
            const settled = await result;
            expect(home.pairingAnswers, JSON.stringify(settled)).toHaveLength(answers);
            expect(home.requestedPairing).toBe(homeFunding !== undefined);
            expect(settled, JSON.stringify(settled)).toMatchObject({ kind: 'enrolled', childSessionId: 'started' });
        } finally {
            cancel.abort();
            await result;
        }
    });

    it('keeps the funded Workflow computer after a pairing refusal and answers again on the same request', async () => {
        const pairing = await encryptedPairing(true);
        const home = await openHome(pairing);
        await home.change({ allocation: 'may-exist' });
        home.pairingFailure = true;
        const scope = { serverId: home.serverId, accountId: 'person' };
        const selection = { kind: 'preset' as const, homeId, id: preset.id, revision: preset.revision };
        const acquisition = { requestId, selection, managedId: row.id };
        const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true, selection,
            presetContentOverride: { content: pairing.presetContent.content },
            presetOrigin: { ...managedMachinePresetOrigin(preset), homeFunding: { kind: 'home', size: 'small' } },
        });
        const progress: ManagedMachineCreationProgress[] = [];
        const abort = new AbortController();
        const press = { workflowComputerStart: true as const, acquisition, scope, signal: abort.signal, isCurrent: () => true,
            onAcquisitionChange: () => {}, onProgress: (value: ManagedMachineCreationProgress) => progress.push(value),
            onApprovalPending: () => { throw new Error('Unexpected approval'); },
        };
        await expect(runManagedMachineCreation({ ...press, draft })).resolves.toMatchObject({ kind: 'failed', code: 'controller_pairing_required' });
        expect(progress.at(-1)).toMatchObject({ kind: 'failed', code: 'controller_pairing_required', managedId: row.id });

        home.pairingFailure = false;
        const repeated = resumeManagedMachineCreation(press);
        try {
            await vi.waitFor(() => expect(home.pairingAnswers).toHaveLength(2));
            expect(home.pairingAnswers).toMatchObject(Array.from({ length: 2 }, () => ({
                accessClass: 'restricted', foregroundManagedPairing: { managedId: row.id, requestId },
            })));
            await home.change({ allocation: 'bound', enrolledMachineId: pairing.foregroundPairing.machineId, homeCreation: {} });
            await expect(repeated).resolves.toMatchObject({ kind: 'enrolled', machine: { id: row.id, enrolledMachineId: pairing.foregroundPairing.machineId } });
            expect(home.presses).toEqual([]);
            expect(home.deletes).toEqual([]);
        } finally {
            abort.abort();
            await repeated;
        }
    });

    it('hands the Home the whole press, follows the row by its own changes and opens the Session the computer started', async () => {
        const home = await openHome();
        const { result, progress, agentStart } = press(home);
        await vi.waitFor(() => expect(progress.at(-1)).toEqual({ kind: 'enrollment_pending', managedId: row.id }));
        expect(home.presses).toHaveLength(1);
        // The start is kept with the press, never sent beside it by this device.
        expect(home.presses[0]?.originalActionEnvelope?.input).toMatchObject({ agentStart });
        const settled = home.reads;
        // It joined and now prepares itself: its setup and the Agent.
        await home.change({ allocation: 'bound', enrolledMachineId: 'guest' });
        await vi.waitFor(() => expect(progress.at(-1)).toEqual({ kind: 'enrollment_pending', managedId: row.id, joined: true }));
        home.session = 'started';
        await home.change({ homeCreation: {} });
        await expect(result).resolves.toMatchObject({ kind: 'enrolled', childSessionId: 'started', machine: { enrolledMachineId: 'guest' } });
        // One read per change: nothing polls while the Home works.
        expect(home.reads).toBe(settled + 2);
    });

    it('keeps waiting when one provider made nothing and the Home goes on with the next', async () => {
        const home = await openHome();
        const { result, progress } = press(home);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));
        const settled = home.reads;
        await home.change({ allocation: 'confirmed-absent' });
        await vi.waitFor(() => expect(home.reads).toBe(settled + 1));
        home.session = 'started';
        await home.change({ allocation: 'bound', enrolledMachineId: 'guest', homeCreation: {} });
        await expect(result).resolves.toMatchObject({ kind: 'enrolled', childSessionId: 'started' });
    });

    it.each(['unsubmitted', 'confirmed-absent'] as const)('cancels pending Home creation with allocation %s', async allocation => {
        const home = await openHome();
        const cancel = new AbortController();
        const { result, progress } = press(home, cancel.signal);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));
        const settled = home.reads;
        await home.change({ allocation });
        await vi.waitFor(() => expect(home.reads).toBe(settled + 1));
        cancel.abort();
        await expect(result).resolves.toEqual({ kind: 'delete_requested', managedId: row.id });
        expect(home.deletes).toMatchObject([{ action: 'machines.managed.delete', input: { managedId: row.id } }]);
    });

    it('sends no Delete for a Home computer that is already gone', async () => {
        const home = await openHome();
        const cancel = new AbortController();
        const { result, progress } = press(home, cancel.signal);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));

        const change = home.change({ allocation: 'confirmed-absent', creationState: 'canceled', homeCreation: {} });
        cancel.abort();
        await change;

        await expect(result).resolves.toEqual({ kind: 'delete_requested', managedId: row.id });
        expect(home.deletes).toEqual([]);
    });

    it.each(['removed', 'refused'] as const)('waits until the Home has %s the computer it was told to delete', async ends => {
        const home = await openHome();
        home.keepsAfterDelete = true;
        const cancel = new AbortController();
        const { result, progress } = press(home, cancel.signal);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));
        cancel.abort();
        await vi.waitFor(() => expect(progress.at(-1)).toMatchObject({ kind: 'acquiring', removing: true }));
        await home.change(ends === 'removed' ? { allocation: 'confirmed-absent', cleanup: undefined }
            : { cleanup: { disposition: 'unavailable', reason: 'resource_absent_under_current_key' } });
        await expect(result).resolves.toMatchObject(ends === 'removed' ? { kind: 'delete_requested', managedId: row.id }
            : { kind: 'failed', code: 'resource_absent_under_current_key' });
        if (ends === 'refused') expect(progress.at(-1)).toMatchObject({ kind: 'failed', removalFailed: true });
    });

    it('says why the Home refused, and hands a Start the computer refused back to this app', async () => {
        const refused = await openHome();
        const first = press(refused);
        await vi.waitFor(() => expect(first.progress.at(-1)?.kind).toBe('enrollment_pending'));
        await refused.change({ creationState: 'canceled', homeCreation: { errorCode: 'credential_unavailable' } });
        await expect(first.result).resolves.toMatchObject({ kind: 'failed', code: 'credential_unavailable' });
        resetRuntimeFetch();
        const handedBack = await openHome();
        const second = press(handedBack);
        await vi.waitFor(() => expect(second.progress.at(-1)?.kind).toBe('enrollment_pending'));
        await handedBack.change({ allocation: 'bound', enrolledMachineId: 'guest', homeCreation: { errorCode: 'agent_not_installed' } });
        const settled = await second.result;
        expect(settled).toMatchObject({ kind: 'enrolled' });
        expect(settled).not.toHaveProperty('childSessionId');
    });

    it('says why a computer that never came online was turned off, instead of calling it ready', async () => {
        const home = await openHome();
        const { result, progress } = press(home);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));
        storage.getState().applyMachines([createMachineFixture({ id: 'guest', active: false, daemonStateVersion: 0 })], true, { sourceServerId: home.serverId });
        await home.change({ allocation: 'bound', enrolledMachineId: 'guest', desired: 'stop', homeCreation: { errorCode: 'machine_registration_unconfirmed' } });
        await expect(result).resolves.toMatchObject({ kind: 'failed', code: 'machine_registration_unconfirmed' });
    });

    it.each([
        ['', { daemonStateVersion: 3 }],
        [' and this app has not opened its record', { daemonStateVersion: 0, keyBasis: { dataEncryptionKey: null, metadataVersion: 1, daemonStateVersion: 3 } }],
    ])('sends the Start the computer handed back also after it went to sleep%s', async (_, observed) => {
        const home = await openHome();
        const { result, progress } = press(home);
        await vi.waitFor(() => expect(progress.at(-1)?.kind).toBe('enrollment_pending'));
        storage.getState().applyMachines([createMachineFixture({ id: 'guest', active: false, ...observed })], true, { sourceServerId: home.serverId });
        await home.change({ allocation: 'bound', enrolledMachineId: 'guest', desired: 'stop', homeCreation: { errorCode: 'agent_not_installed' } });
        await expect(result).resolves.toMatchObject({ kind: 'enrolled' });
    });
});
