import { afterEach, beforeEach, expect, it } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { MACHINE_PAIRING_STATUS_QUERY_V1, MACHINE_RENTAL_WAKE_OWNER_QUERY_V1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachinePresetWireInputSchemasV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { projectMachineSetupSavedSourceReferenceV1, type MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { createMachinePresetCollectionClient } = await import('./machinePresetCollectionClient');
beforeEach(async () => {
    await harness.reset();
    (await import('@/sync/ops/actions/scopedHomeActionExecutor')).resetScopedHomeActionExecutorsForTests();
});
afterEach(() => standardCleanup());

const machineId = 'installed';
const desiredRevision = 4;
function publishRetainedSetup(serverId: string, sources: MachineSetupSourceV1) {
    const metadata = createMachineMetadataFixture({ setup: { version: 1, revision: desiredRevision, exclusions: [], sources } });
    const machine = createMachineFixture({ id: machineId, metadata });
    harness.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'owner', machine }) },
    });
    return { homeId: 'srv_capture_home', id: 'captured', owner: { kind: 'account' as const, accountId: 'owner' },
        capture: { machineId, desiredRevision, name: 'Captured setup', sources: sources.map(projectMachineSetupSavedSourceReferenceV1) } };
}

it('captures two admitted Preset copies through the existing create Action and collection reader without losing ordered script bytes', async ({ onTestFailed }) => {
    let phase = 'capture-home';
    let failureCode: string | undefined;
    onTestFailed(() => console.error('capture_roundtrip_phase', phase,
        { requests: harness.requests.length,
            creates: harness.requestsFor('/v1/machines/presets/create').length,
            lists: harness.requestsFor('/v1/machines/presets/list').length, failureCode }));
    const serverId = await harness.addHome({ name: 'Capture', serverUrl: 'https://capture.example',
        serverIdentityId: 'srv_capture_home', accountId: 'owner', currentAccount: true });
    harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] } });
    phase = 'other-home';
    await harness.addHome({ name: 'Other', serverUrl: 'https://other.example',
        serverIdentityId: 'srv_other_home', accountId: 'other', currentAccount: true });
    const first = { body: '\r\necho first\r\n', affects: 'none' as const };
    const second = { body: ' \r\n', affects: { services: ['editor'] },
        check: { executable: 'test', args: ['-f', '/ready'], unsatisfiedExitCodes: [1] } };
    const sources: MachineSetupSourceV1 = [
        { kind: 'accountPreset', presetId: 'first', presetRevision: 2, contentEncryptionMode: 'plain' as const, setup: { scripts: [first] } },
        { kind: 'accountPreset', presetId: 'second', presetRevision: 7, contentEncryptionMode: 'plain' as const, setup: { scripts: [second] } },
        { kind: 'direct', setup: {} },
    ];
    const capture = publishRetainedSetup(serverId, sources);
    let saved: ManagedMachinePresetV1 | undefined;
    // The HTTP boundary stores exactly the request admitted by the real Action
    // path; the capture merger, executor, approval and collection parser stay real.
    harness.answer(serverId, '/v1/machines/presets/create', { select: input => {
        const parsed = MachinePresetWireInputSchemasV1['machines.presets.create'].parse(input);
        saved = { ...parsed, revision: 1 };
        return { body: { kind: 'saved', preset: saved } };
    } });
    harness.answer(serverId, '/v1/machines/presets/list', { select: () => ({ body: { kind: 'listed', presets: saved ? [saved] : [] } }) });
    const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_capture_home');
    let approved: import('./machinePresetCollectionClient').OpenedMachinePresetActionOutputV1<'machines.presets.create'> | undefined;
    phase = 'capture';
    const result = await client.execute('machines.presets.create', capture,
        { onApprovalSucceeded: (value) => { approved = value; } });
    if (result.kind === 'failed') failureCode = result.code;
    if (result.kind === 'approval_pending') {
        expect(harness.requestsFor('/v1/machines/presets/create')).toEqual([]);
        phase = 'approval-decision';
        await expect(decideApprovalAsInbox(serverId, result.approval.artifactId, 'approve')).resolves.toMatchObject({ ok: true });
        phase = 'approval-delivery';
        await waitForHomeGovernance(() => expect(approved).toEqual({ kind: 'captured', presetId: 'captured', revision: 1 }));
    } else expect(result).toMatchObject({ kind: 'succeeded', value: { kind: 'captured', presetId: 'captured', revision: 1 } });
    expect(saved?.content).toEqual({ t: 'plain', v: { v: 1, name: 'Captured setup',
        setup: { scripts: [first, second] } } });
    phase = 'collection-list';
    expect(await client.list()).toMatchObject({ kind: 'succeeded', value: [{ id: 'captured', setup: { scripts: [first, second] } }] });
    phase = 'complete';
    const machineReadPath = `/v1/machines/read-batch?${MACHINE_PAIRING_STATUS_QUERY_V1}=1&${MACHINE_RENTAL_WAKE_OWNER_QUERY_V1}=1`;
    expect(harness.requestsFor(machineReadPath).map(request => request.input)).toEqual([{ machineIds: [machineId] }]);
    expect(harness.requests.filter(request => request.path.includes('/machines/')).map(request => request.path))
        .toEqual([machineReadPath, '/v1/machines/presets/recipient-census', '/v1/machines/presets/create', '/v1/machines/presets/list']);
});

it('refuses conflicting retained setup before creating any Preset', async () => {
    const serverId = await harness.addHome({ name: 'Capture', serverUrl: 'https://capture.example',
        serverIdentityId: 'srv_capture_home', accountId: 'owner', currentAccount: true });
    const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_capture_home');
    const sources: MachineSetupSourceV1 = [
        { kind: 'accountPreset', presetId: 'first', presetRevision: 1,
            contentEncryptionMode: 'plain' as const, setup: { toolchain: { adapterId: 'mise', config: 'first' }, scripts: [{ body: 'echo first' }] } },
        { kind: 'direct', setup: { toolchain: { adapterId: 'mise', config: 'other' }, scripts: [{ body: 'echo second' }] } },
    ];
    expect(await client.execute('machines.presets.create', publishRetainedSetup(serverId, sources)))
        .toMatchObject({ kind: 'failed', code: 'machine_setup_conflict' });
    expect(harness.requestsFor('/v1/machines/presets/create')).toEqual([]);
    expect(harness.requestsFor('/v1/machines/presets/recipient-census')).toEqual([]);
});

it('opens an encrypted retained Machine Setup for capture and saves it only as encrypted Account content', async () => {
    const homeId = 'srv_capture_e2ee';
    const accountId = 'owner';
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const serverId = await harness.addHome({ name: 'Capture', serverUrl: 'https://capture-e2ee.example', serverIdentityId: homeId,
        accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret: secret });
    harness.answer(serverId, '/v1/account/encryption/currentness', {
        body: { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...projection },
    });
    harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'e2ee',
        recipients: [{ account: { kind: 'account', accountId, name: null, firstName: null, lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
            envelopeStatus: 'missing', ...projection }] } });
    const body = 'echo private retained script';
    const source = { kind: 'direct', setup: { scripts: [{ body, affects: 'none' }] } } as const;
    const metadata = createMachineMetadataFixture({ setup: { version: 1, revision: desiredRevision, exclusions: [],
        sources: [{ ...source, setup: { scripts: [...source.setup.scripts] } }] } });
    const dataKey = new Uint8Array(32).fill(23);
    await encryption.initializeMachines(new Map([[machineId, dataKey]]));
    const row = createPlainMachineRowFixture({ id: machineId, accountId });
    harness.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...row,
        access: { ...row.access, resourceMode: 'e2ee' }, metadata: await encryption.getMachineEncryption(machineId)!.encryptMetadata(metadata),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'machine' }), 'base64'),
    } } });
    let saved: ManagedMachinePresetV1 | undefined;
    harness.answer(serverId, '/v1/machines/presets/create', { select: input => {
        saved = { ...MachinePresetWireInputSchemasV1['machines.presets.create'].parse(input), revision: 1 };
        return { body: { kind: 'saved', preset: saved } };
    } });
    harness.answer(serverId, '/v1/machines/presets/list', { select: () => ({ body: { kind: 'listed', presets: saved ? [saved] : [] } }) });
    const client = createMachinePresetCollectionClient({ serverId, accountId }, homeId);
    const result = await client.execute('machines.presets.create', { homeId, owner: { kind: 'account', accountId }, id: 'captured',
        capture: { machineId, desiredRevision, name: 'Private setup copy', sources: [{ kind: source.kind }] } });
    expect(result).toMatchObject({ kind: 'succeeded', value: { kind: 'captured', presetId: 'captured', revision: 1 } });
    expect(saved).toMatchObject({ contentEncryptionMode: 'e2ee', content: { t: 'encrypted' }, recipients: [{ accountId }] });
    expect(JSON.stringify({ result, saved })).not.toContain(body);
    expect(await client.list()).toMatchObject({ kind: 'succeeded', value: [{ id: 'captured', setup: { scripts: [source.setup.scripts[0]] } }] });
});
