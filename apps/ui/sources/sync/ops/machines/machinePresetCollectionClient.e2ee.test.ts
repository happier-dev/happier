import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { seedMachinePresetProvisionerFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const {
    createMachinePresetCollectionClient, hasOpenedManagedMachinePresetCreationV1,
    isOpenedManagedMachinePresetV1, openManagedMachineReadSnapshots, readManagedMachineReadForSnapshot,
    readManagedMachinePresetImageRevision,
    readManagedMachineIncludedHours,
    prepareManagedMachinePresetResizeOverrideForSnapshot,
} = await import('./machinePresetCollectionClient');
const { captureManagedMachinePresetCustodyV1 } = await import('./managedMachinePresetCustody');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

const launch = {
    provider: { pluginId: 'custom.compute', localId: 'native' },
    schemaVersion: 1,
    name: 'Guest',
    choices: {},
} as const;
const controller = { machineId: 'controller', installationId: 'installation' } as const;

function recipient(accountId: string, contentPublicKey: Uint8Array,
    envelopeStatus: 'missing' | 'prepared' = 'missing', signedRecipient: object = {}) {
    return {
        account: { kind: 'account' as const, accountId, name: null, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
        readiness: {
            status: 'available' as const,
            contentPublicKey: encodeBase64(contentPublicKey, 'base64'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey),
        },
        envelopeStatus,
        ...signedRecipient,
    };
}

type AccountCredentials = Readonly<{ token: string; secret: string }>;

/**
 * An Account as a current Home presents it: current writers seal to its signed X-Wing recipient, and the acting
 * Account proves its own key through custody, so a fixture needs the Home's id and the Account's recovery secret.
 */
async function signedAccount(homeId: string, accountId: string, credentials: AccountCredentials) {
    const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
    const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const secret = decodeBase64(credentials.secret, 'base64url');
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret: secret });
    return {
        encryption,
        currentness: () => createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId }),
        recipient: (envelopeStatus: 'missing' | 'prepared' = 'missing') =>
            recipient(accountId, encryption.contentDataKey, envelopeStatus, projection),
        actor: { accountId, readXWingPublicKey: async () => deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(secret)) },
        /** Open a stored envelope the way the Account's own custody does. */
        openDataKey: (serverId: string) => (envelope: string) => encryption.decryptEncryptionKey(envelope,
            { serverId, accountId, dataKeyPurpose: 'machine-preset', workClass: 'interactive' }),
    };
}

async function currentnessFor(homeId: string, accountId: string, credentials: AccountCredentials) {
    return (await signedAccount(homeId, accountId, credentials)).currentness();
}

async function recipientFor(homeId: string, accountId: string, credentials: AccountCredentials,
    envelopeStatus: 'missing' | 'prepared' = 'missing') {
    return (await signedAccount(homeId, accountId, credentials)).recipient(envelopeStatus);
}

/** A Team preset stored by its owner Account, sealed the way a current writer would. */
async function sealStoredTeamPreset(homeId: string, owner: AccountCredentials, presetId: string, name: string,
    recipients: readonly ReturnType<typeof recipient>[]) {
    return sealManagedMachinePresetContentV1({
        presetId, teamId: 'team', mode: 'e2ee', content: { v: 1, name, setup: { scripts: [{ body: 'echo ready' }] } },
        recipientCensus: recipients, randomBytes: getRandomBytes, homeId,
        actor: (await signedAccount(homeId, 'owner', owner)).actor,
    });
}

function readyPlainCensus() {
    return { kind: 'ready' as const, contentEncryptionMode: 'plain' as const, recipients: [] };
}

beforeEach(async () => {
    await harness.reset();
    (await import('@/sync/ops/actions/scopedHomeActionExecutor')).resetScopedHomeActionExecutorsForTests();
});
afterEach(async () => {
    standardCleanup();
    await harness.reset();
});

describe('machine preset content envelopes', () => {
    it.each(['opened', 'warm', 'unopened', 'legacy'] as const)('retains the original %s managed read for native control without exposing its carrier in the row', async form => {
        const { ManagedMachineReadV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const serverId = await harness.addHome({ name: 'Retained managed read', serverUrl: 'https://retained-managed-read.example',
            serverIdentityId: 'srv_retained_managed_read', accountId: 'owner', currentAccount: true });
        const structural = { id: 'managed-read', homeId: 'srv_retained_managed_read', custodianAccountId: 'owner', controller,
            allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
        const prepared = {
            operationId: 'prepared-once', status: 'ready', builtFromRevision: 2,
            binding: { configuration: { launch: { provider: launch.provider, schemaVersion: 1, choices: launch.choices } },
                machineId: 'prepare-host', cliIdentity: 'supplier', credentialConfigurations: [] },
            artifact: { contributionRef: launch.provider, schemaVersion: 1, value: {} },
        };
        const reviewedFacts = {
            launch, controller, optionStatus: 'unavailable',
            billing: { location: 'local', stoppedBilling: 'not-billed' }, prerequisites: [],
            retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } satisfies import('@happier-dev/protocol/machines/managed/managedConfigurationV1').ManagedConfigurationFactsV1;
        const read = ManagedMachineReadV1Schema.parse(form === 'legacy' ? { ...structural, launch } : {
            machine: { ...structural, preset: { id: 'retained-preset', revision: 3, contentEncryptionMode: 'plain' } },
            presetContent: { content: { t: 'plain', v: form === 'unopened' ? { v: 1, name: 'No launch' }
                : { v: 1, name: 'Private row', launch, prepared, ...(form === 'warm'
                    ? { reviewedFacts, preparationExecution: { launch, binaryPath: '/prepared/happier' } } : {}) } }, recipientEnvelope: null },
        });
        const [snapshot] = await openManagedMachineReadSnapshots({ serverId, accountId: 'owner' }, [read]);
        if (!snapshot) throw new Error('Expected the retained managed snapshot');
        const retained = readManagedMachineReadForSnapshot(snapshot);
        expect(retained).toBe(read);
        expect(ManagedMachineReadV1Schema.safeParse(retained).success).toBe(true);
        expect(snapshot).not.toHaveProperty('presetContent');
        expect(snapshot.launch !== undefined).toBe(form !== 'unopened');
        expect(readManagedMachinePresetImageRevision(snapshot)).toBe(form === 'warm' ? 2 : undefined);
        if (form === 'unopened') expect(await prepareManagedMachinePresetResizeOverrideForSnapshot(
            { serverId, accountId: 'owner' }, snapshot, { cpuCores: 4 })).toEqual({ kind: 'failed', code: 'content_unavailable' });
        expect(harness.requests.filter(request => request.path.startsWith('/v1/machines/'))).toEqual([]);
    });
    it.each([
        ['the plan\'s hours', { funding: { kind: 'home', size: 'small' } }, {}, { kind: 'home', size: 'small' }],
        ['a Team\'s hours', { funding: { kind: 'home', size: 'small', teamId: 'team-a' } }, {}, { kind: 'home', size: 'small', teamId: 'team-a' }],
        ['a Home-run machine', {}, { homeStop: true }, {}],
        ['the person\'s own provider account', { funding: { kind: 'customerProviderAccount' } }, {}, null],
        ['no stated funding', {}, {}, null],
    ] as const)('says whether a created machine uses included hours: %s', async (_label, funding, structural, included) => {
        const { ManagedMachineReadV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const serverId = await harness.addHome({ name: 'Funded read', serverUrl: 'https://funded-read.example',
            serverIdentityId: 'srv_funded_read', accountId: 'owner', currentAccount: true });
        const read = ManagedMachineReadV1Schema.parse({
            machine: { id: 'funded-read', homeId: 'srv_funded_read', custodianAccountId: 'owner', controller, allocation: 'may-exist',
                creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false, preset: { id: 'funded-preset', revision: 3, contentEncryptionMode: 'plain' }, ...structural },
            presetContent: { content: { t: 'plain', v: { v: 1, name: 'Funded', launch, ...funding } }, recipientEnvelope: null },
        });
        const [snapshot] = await openManagedMachineReadSnapshots({ serverId, accountId: 'owner' }, [read]);
        expect(readManagedMachineIncludedHours(snapshot!)).toEqual(included);
    });
    it('propagates a retired Action Account instead of opening plaintext after its custody has changed', async () => {
        const serverId = await harness.addHome({
            name: 'Preset custody', serverUrl: 'https://preset-custody.example',
            serverIdentityId: 'srv_preset_custody', accountId: 'owner', currentAccount: true,
        });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const custody = await captureManagedMachinePresetCustodyV1({ account, expectedAccountId: 'owner' });
            expect(custody?.mode).toBe('plain');
            if (!custody || custody.mode !== 'plain') throw new Error('Plain custody expected');

            await harness.switchAccount(serverId, 'replacement', { currentAccount: true });

            expect(() => custody.open({
                presetId: 'preset-custody', mode: 'plain',
                projection: { content: { t: 'plain', v: { v: 1, name: 'Private preset' } }, recipientEnvelope: null },
            })).toThrow(expect.objectContaining({ code: 'action_account_scope_changed' }));
            custody.dispose();
        } finally {
            account.dispose();
        }
    });

    it('does not open a plaintext managed-row projection after its read boundary is cancelled', async () => {
        const serverId = await harness.addHome({
            name: 'Cancelled preset row', serverUrl: 'https://cancelled-preset-row.example',
            serverIdentityId: 'srv_cancelled_preset_row', accountId: 'owner', currentAccount: true,
        });
        const abort = new AbortController();
        abort.abort();

        await expect(openManagedMachineReadSnapshots({ serverId, accountId: 'owner' }, [{
            machine: {
                id: 'cancelled-row', homeId: 'srv_cancelled_preset_row', custodianAccountId: 'owner',
                preset: { id: 'cancelled-preset', revision: 1, contentEncryptionMode: 'plain' }, controller,
                allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            },
            presetContent: {
                content: { t: 'plain', v: { v: 1, name: 'Must not open after cancellation', launch } },
                recipientEnvelope: null,
            },
        }], abort.signal)).rejects.toThrow();
    });

    it('recognizes an opened launch as a portable creation preset before placement is selected', () => {
        expect(hasOpenedManagedMachinePresetCreationV1({ launch })).toBe(true);
        expect(hasOpenedManagedMachinePresetCreationV1({ launch, controller })).toBe(true);
        expect(hasOpenedManagedMachinePresetCreationV1({ launch,
            controllerPoolId: '4d783830-8626-4da8-8fde-a6da516025e1' })).toBe(true);
    });

    it('uses the server recipient census, then seals Plain create content without publishing private fields', async () => {
        const serverId = await harness.addHome({
            name: 'Preset content', serverUrl: 'https://preset-content.example',
            serverIdentityId: 'srv_preset_content', accountId: 'owner', currentAccount: true,
        });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: readyPlainCensus() });
        harness.answer(serverId, '/v1/machines/presets/create', {
            body: { kind: 'refused', code: 'permission_denied' },
        });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_content');

        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_content', id: 'preset-1',
            owner: { kind: 'account', accountId: 'owner' },
            controller,
            privateContent: {
                v: 1,
                name: 'Private preset',
                launch,
                setup: { scripts: [{ body: 'echo setup', affects: 'none' }], items: [] },
                controllerDisplayName: 'Private controller label',
            },
        });

        expect(harness.requestsFor('/v1/machines/presets/recipient-census')[0]?.input).toEqual({
            homeId: 'srv_preset_content', owner: { kind: 'account', accountId: 'owner' }, controller,
        });
        const input = harness.requestsFor('/v1/machines/presets/create')[0]?.input;
        expect(input).toMatchObject({
            homeId: 'srv_preset_content', id: 'preset-1',
            owner: { kind: 'account', accountId: 'owner' },
            contentEncryptionMode: 'plain',
            content: {
                t: 'plain',
                v: {
                    v: 1,
                    name: 'Private preset',
                    launch,
                    setup: { scripts: [{ body: 'echo setup', affects: 'none' }], items: [] },
                    controllerDisplayName: 'Private controller label',
                },
            },
            recipients: [],
        });
        expect(input).not.toHaveProperty('privateContent');
        expect(input).not.toHaveProperty('name');
        expect(input).not.toHaveProperty('launch');
        expect(input).not.toHaveProperty('setup');
        expect(input).not.toHaveProperty('controllerDisplayName');
        expect(harness.requests.filter(request => request.path.includes('/machines/')
            && !request.path.includes('/presets/'))).toEqual([]);
    });

    it('refuses an E2EE author write when a census falsely selects Plain before any preset mutation', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(13), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset write authority', serverUrl: 'https://preset-write-authority.example',
            serverIdentityId: 'srv_preset_write_authority', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_write_authority', 'owner', credentials) });
        // The census is recipient preparation only; it cannot downgrade this author's stored mode.
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: readyPlainCensus() });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_write_authority');

        await expect(client.execute('machines.presets.create', {
            homeId: 'srv_preset_write_authority', id: 'mode-mismatch-preset',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'Must not be sent as Plain', launch },
        })).resolves.toEqual({ kind: 'failed', code: 'account_mode_mismatch' });

        expect(harness.requestsFor('/v1/machines/presets/create')).toEqual([]);
        expect(harness.requestsFor('/v1/machines/presets/update')).toEqual([]);
    });

    it('opens a legacy Plain projection for its E2EE author and reseals only on normal save', async () => {
        const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') };
        const homeId = 'srv_legacy_preset';
        const serverId = await harness.addHome({ name: 'Legacy preset', serverUrl: 'https://legacy-preset.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        const incumbent = {
            id: 'legacy-preset', homeId, revision: 4, owner: { kind: 'account' as const, accountId: 'owner' }, controller,
            contentEncryptionMode: 'plain' as const, content: { t: 'plain' as const, v: { v: 1, name: 'Legacy name', launch } }, recipients: [],
        };
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [incumbent] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: incumbent } });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor(homeId, 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/update', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const listed = await client.list();
        expect(listed).toMatchObject({ kind: 'succeeded', value: [{ id: 'legacy-preset', name: 'Legacy name' }] });
        expect(harness.requestsFor('/v1/machines/presets/update')).toEqual([]);
        if (listed.kind !== 'succeeded' || !listed.value[0] || !isOpenedManagedMachinePresetV1(listed.value[0]))
            throw new Error('Legacy Plain content must remain readable before save');
        const preset = listed.value[0];
        await expect(client.prepareLaunchNameOverride(preset, 'Launch name')).resolves.toEqual({
            kind: 'failed', code: 'content_unavailable',
        });
        await expect(client.prepareAcquireOverride(preset, {
            launchName: 'Launch name', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        })).resolves.toEqual({ kind: 'failed', code: 'content_unavailable' });
        await expect(client.readAcquireContents(preset, { content: incumbent.content })).resolves.toEqual([null, null]);

        await client.execute('machines.presets.update', { homeId, id: 'legacy-preset', expectedRevision: 4,
            patch: { privateContent: { v: 1, name: 'Edited legacy name', launch } } }, { preset: listed.value[0] });
        expect(harness.requestsFor('/v1/machines/presets/update')[0]?.input).toMatchObject({
            expectedRevision: 4, patch: { contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: expect.any(String) } },
        });
        expect(JSON.stringify(harness.requestsFor('/v1/machines/presets/update')[0]?.input)).not.toContain('Edited legacy name');
    });

    it.each(['account', 'team'] as const)('seals retained Plain %s preset content on a structural save by an E2EE author', async ownerKind => {
        const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') };
        const homeId = 'srv_legacy_preset';
        const serverId = await harness.addHome({ name: 'Legacy structural save', serverUrl: 'https://legacy-structural.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        const owner = ownerKind === 'team' ? { kind: 'team' as const, teamId: 'team-1' }
            : { kind: 'account' as const, accountId: 'owner' };
        const privateContent = { v: 1 as const, name: 'Retained private name', launch,
            setup: { scripts: [{ body: 'retained private setup' }] }, controllerDisplayName: 'Retained controller' };
        const incumbent = {
            id: 'legacy-preset', homeId, revision: 22, owner, controller,
            contentEncryptionMode: 'plain' as const, content: { t: 'plain' as const, v: privateContent }, recipients: [],
        };
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [incumbent] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: incumbent } });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor(homeId, 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/update', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const listed = await client.list();
        if (listed.kind !== 'succeeded' || !listed.value[0] || !isOpenedManagedMachinePresetV1(listed.value[0]))
            throw new Error('Expected the retained Plain preset to open');
        expect(harness.requestsFor('/v1/machines/presets/update')).toEqual([]);
        await client.execute('machines.presets.update', { homeId, id: 'legacy-preset', expectedRevision: 22,
            patch: { simultaneousLimit: { maximum: 4 } } }, { preset: listed.value[0] });
        const update = harness.requestsFor('/v1/machines/presets/update')[0]?.input;
        expect(update).toMatchObject({ expectedRevision: 22, patch: {
            simultaneousLimit: { maximum: 4 }, contentEncryptionMode: 'e2ee',
            content: { t: 'encrypted', c: expect.any(String) }, recipients: [expect.objectContaining({ accountId: 'owner' })],
        } });
        expect(JSON.stringify(update)).not.toContain('Retained private name');
        expect(JSON.stringify(update)).not.toContain('retained private setup');
        const patch = (update as { patch: Record<string, unknown> }).patch;
        const encrypted = { id: 'legacy-preset', homeId, revision: 23, owner, controller, ...patch };
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [encrypted] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: encrypted } });
        const relisted = await client.list();
        expect(relisted).toMatchObject({ kind: 'succeeded', value: [{ ...privateContent, revision: 23 }] });
        if (relisted.kind !== 'succeeded' || !relisted.value[0] || !isOpenedManagedMachinePresetV1(relisted.value[0]))
            throw new Error('Expected the encrypted preset to open');
        // An edit is sealed only when the content names the owner the Home shows.
        // The Home's own answer proves the edit was sealed and sent.
        await expect(client.execute('machines.presets.update', { homeId, id: 'legacy-preset', expectedRevision: 23,
            patch: { privateContent: { ...privateContent, name: 'Second edit' } } }, { preset: relisted.value[0] }))
            .resolves.toMatchObject({ kind: 'succeeded', value: { code: 'permission_denied' } });
        expect(harness.requestsFor('/v1/machines/presets/update')[1]?.input).toMatchObject({ expectedRevision: 23,
            patch: { contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: expect.any(String) } } });
    });

    it('saves the editor draft through one private body instead of raw content fields', async () => {
        const homeId = 'srv_editor_draft';
        const serverId = await harness.addHome({ name: 'Editor draft', serverUrl: 'https://editor-draft.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: readyPlainCensus() });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        await client.saveDraft({ id: 'editor-preset', owner: { kind: 'account', accountId: 'owner' },
            draft: { name: 'Edited draft', setup: { scripts: [{ body: 'echo retained editor script' }] } } });
        expect(harness.requestsFor('/v1/machines/presets/create')[0]?.input).toMatchObject({
            id: 'editor-preset', contentEncryptionMode: 'plain', content: { t: 'plain', v: {
                v: 1, name: 'Edited draft', setup: { scripts: [{ body: 'echo retained editor script' }] },
            } },
        });
        expect(harness.requestsFor('/v1/machines/presets/create')[0]?.input).not.toHaveProperty('name');
        expect(harness.requestsFor('/v1/machines/presets/create')[0]?.input).not.toHaveProperty('setup');
    });

    it.each(['plain', 'e2ee'] as const)('preserves incumbent private preparation state when the editor saves in %s', async mode => {
        const credentials = mode === 'e2ee' ? {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(43), 'base64url'),
        } : undefined;
        const homeId = `srv_editor_prepared_${mode}`;
        const owner = credentials ? await signedAccount(homeId, 'owner', credentials) : null;
        const serverId = await harness.addHome({
            name: `Prepared editor ${mode}`, serverUrl: `https://prepared-editor-${mode}.example`,
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
            accountEncryptionMode: mode, ...(credentials ? { credentials } : {}),
        });
        if (credentials) harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        const protocol = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const setup = { scripts: [{ body: 'echo original setup', affects: 'none' as const }] };
        const preparation = { enabled: true } as const;
        const prepared = {
            operationId: 'prepare-operation',
            builtFromRevision: 7,
            binding: {
                configuration: {
                    launch: { provider: launch.provider, schemaVersion: launch.schemaVersion, choices: launch.choices },
                    setup,
                },
                machineId: 'prepare-host', cliIdentity: 'home-payload:0.3:prepared',
                credentialConfigurations: [],
            },
            status: 'ready' as const,
            artifact: { contributionRef: launch.provider, schemaVersion: launch.schemaVersion, value: { imageId: 'private-image' } },
            bakedSetup: setup,
        };
        const census = owner ? [owner.recipient()] : [];
        const sourceKey = new Uint8Array(32).fill(44);
        let nonce = 1;
        const randomBytes = (length: number) => new Uint8Array(length).fill(nonce++);
        const initial = mode === 'plain'
            ? protocol.sealManagedMachinePresetContentV1({ presetId: 'prepared-preset', mode, content: {
                v: 1, name: 'Original name', launch, setup, preparation,
            } })
            : await protocol.sealManagedMachinePresetContentV1({ presetId: 'prepared-preset', mode, content: {
                v: 1, name: 'Original name', launch, setup, preparation,
            }, recipientCensus: census, randomBytes, homeId, actor: owner!.actor, copyDataKey: sourceKey });
        const preparedWrite = mode === 'plain'
            ? protocol.replaceManagedMachinePresetPreparationV1({
                presetId: 'prepared-preset', mode, content: initial.content, expectedOperationId: null, prepared,
            })
            : protocol.replaceManagedMachinePresetPreparationV1({
                presetId: 'prepared-preset', mode, content: initial.content, dataKey: sourceKey, randomBytes,
                expectedOperationId: null, prepared,
            });
        if (!preparedWrite) throw new Error('Expected prepared fixture content');
        const incumbent = {
            id: 'prepared-preset', homeId, revision: 7, owner: { kind: 'account' as const, accountId: 'owner' }, controller,
            contentEncryptionMode: mode, content: preparedWrite.content, recipients: initial.recipients,
        };
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [incumbent] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: incumbent } });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: credentials
            ? { kind: 'ready', contentEncryptionMode: 'e2ee',
                recipients: [await recipientFor(homeId, 'owner', credentials, 'prepared')] }
            : readyPlainCensus() });
        harness.answer(serverId, '/v1/machines/presets/update', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const listed = await client.list();
        if (listed.kind !== 'succeeded' || !listed.value[0] || !isOpenedManagedMachinePresetV1(listed.value[0])) {
            throw new Error('Expected prepared preset content to open');
        }

        await client.saveDraft({ preset: listed.value[0], draft: {
            name: 'Edited name', creation: { launch }, setup,
        } });

        const request = harness.requestsFor('/v1/machines/presets/update')[0]?.input as {
            patch: { contentEncryptionMode: 'plain' | 'e2ee'; content: unknown; recipients: readonly {
                accountId: string; envelope: { encryptedDataKey: string };
            }[] };
        };
        const openDataKey = owner?.openDataKey(serverId);
        const opened = mode === 'plain'
            ? protocol.openManagedMachinePresetContentV1({ presetId: 'prepared-preset', mode,
                content: request.patch.content })
            : await protocol.openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: 'prepared-preset',
                openDataKey: openDataKey!, projection: protocol.projectManagedMachinePresetForRecipientV1({
                    content: request.patch.content, recipients: request.patch.recipients, recipientAccountId: 'owner' }) });
        if (mode === 'e2ee') {
            expect(await openDataKey!(request.patch.recipients[0]!.envelope.encryptedDataKey)).not.toEqual(sourceKey);
        }
        expect(opened).toEqual({ v: 1, name: 'Edited name', launch, setup, preparation, prepared });
        expect(opened?.prepared?.builtFromRevision).toBe(7);
    });

    it('opens list rows before applying the local name filter and never sends search to the Home', async () => {
        const serverId = await harness.addHome({
            name: 'Preset reads', serverUrl: 'https://preset-reads.example',
            serverIdentityId: 'srv_preset_reads', accountId: 'owner', currentAccount: true,
        });
        const row = (id: string, name: string) => ({
            id, homeId: 'srv_preset_reads', revision: 1,
            owner: { kind: 'account' as const, accountId: 'owner' },
            contentEncryptionMode: 'plain' as const,
            controller,
            content: { t: 'plain' as const, v: { v: 1 as const, name, launch } },
            recipients: [],
        });
        harness.answer(serverId, '/v1/machines/presets/list', {
            body: { kind: 'listed', presets: [row('one', 'Foo build'), row('two', 'Bar build')] },
        });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_reads');

        const result = await client.list({ search: 'foo' });

        expect(result).toEqual({ kind: 'succeeded', value: [expect.objectContaining({ id: 'one', name: 'Foo build' })] });
        expect(result.kind === 'succeeded' ? result.value[0] : null).not.toHaveProperty('content');
        expect(harness.requestsFor('/v1/machines/presets/list')[0]?.input).not.toHaveProperty('search');
    });

    it('uses the server census for a private update and places its result only in the envelope patch', async () => {
        const serverId = await harness.addHome({
            name: 'Preset update', serverUrl: 'https://preset-update.example',
            serverIdentityId: 'srv_preset_update', accountId: 'owner', currentAccount: true,
        });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: {
            id: 'preset-update', homeId: 'srv_preset_update', revision: 1,
            owner: { kind: 'account', accountId: 'owner' }, controller,
            contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Previous name', launch } }, recipients: [],
        } } });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: readyPlainCensus() });
        harness.answer(serverId, '/v1/machines/presets/update', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_update');
        await client.execute('machines.presets.update', {
            homeId: 'srv_preset_update', id: 'preset-update', expectedRevision: 1,
            patch: { privateContent: { v: 1, name: 'Edited', launch, controllerDisplayName: 'Edited controller' } },
        }, { preset: { owner: { kind: 'account', accountId: 'owner' }, controller } });
        expect(harness.requestsFor('/v1/machines/presets/recipient-census')[0]?.input).toEqual({
            homeId: 'srv_preset_update', owner: { kind: 'account', accountId: 'owner' }, controller,
        });
        const patch = (harness.requestsFor('/v1/machines/presets/update')[0]?.input as { patch: Record<string, unknown> }).patch;
        expect(patch).toMatchObject({
            contentEncryptionMode: 'plain',
            content: { t: 'plain', v: { v: 1, name: 'Edited', launch, controllerDisplayName: 'Edited controller' } },
            recipients: [],
        });
        expect(patch).not.toHaveProperty('privateContent');
        expect(patch).not.toHaveProperty('name');
        expect(patch).not.toHaveProperty('launch');
        expect(patch).not.toHaveProperty('controllerDisplayName');
    });

    it.each([[400, 'invalid_request'], [403, 'permission_denied']] as const)(
        'preserves a typed HTTP %i refusal of the preset recipient census', async (status, code) => {
            const homeId = 'srv_preset_census_refusal';
            const serverId = await harness.addHome({ name: 'Preset Census', serverUrl: 'https://preset-census.example',
                serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'plain' });
            harness.answer(serverId, '/v1/machines/presets/recipient-census', { status, body: { kind: 'refused', code } });
            const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);

            const result = await client.execute('machines.presets.create', {
                homeId, id: 'presets-census-refused', owner: { kind: 'team', teamId: 'team' },
                privateContent: { v: 1, name: 'Team preset', setup: { scripts: [{ body: 'true' }] } },
            });

            expect(result).toMatchObject({ kind: 'failed', code });
            expect(harness.requestsFor('/v1/machines/presets/create')).toHaveLength(0);
        },
    );

    it('preserves the sealing refusal when a Team recipient record belongs to another Home', async () => {
        const homeId = 'srv_preset_seal_refusal';
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
        };
        const memberCredentials = {
            token: createAccountTokenForTests('member', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url'),
        };
        const serverId = await harness.addHome({ name: 'Preset Sealing', serverUrl: 'https://preset-sealing.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                await recipientFor(homeId, 'owner', credentials),
                await recipientFor('srv_other_home', 'member', memberCredentials),
            ],
        } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);

        const result = await client.execute('machines.presets.create', {
            homeId, id: 'presets-sealing-refused', owner: { kind: 'team', teamId: 'team' },
            privateContent: { v: 1, name: 'Team preset', setup: { scripts: [{ body: 'true' }] } },
        });

        expect(result).toMatchObject({ kind: 'failed', code: 'recipient_key_unavailable',
            failure: { details: { reason: 'encryption_inconsistent' } } });
        expect(harness.requestsFor('/v1/machines/presets/create')).toHaveLength(0);
    });

    it('returns the encryption repair reason without writing an edit when a readable preset cannot be resealed', async () => {
        const homeId = 'srv_preset_update_seal_refusal';
        const presetId = 'preset-update-seal-refusal';
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
        };
        const memberCredentials = {
            token: createAccountTokenForTests('member', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url'),
        };
        const scope = { kind: 'team' as const, teamId: 'team' };
        const serverId = await harness.addHome({ name: 'Preset edit', serverUrl: 'https://preset-edit.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        const owner = await recipientFor(homeId, 'owner', credentials);
        const stored = await sealStoredTeamPreset(homeId, credentials, presetId, 'Original preset', [owner]);
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: {
            id: presetId, homeId, revision: 1, owner: scope, contentEncryptionMode: 'e2ee', ...stored,
        } } });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [owner,
                await recipientFor('srv_other_home', 'member', memberCredentials)],
        } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const opened = await client.read('machines.presets.get', { homeId, id: presetId });
        expect(opened).toMatchObject({ kind: 'succeeded', value: { kind: 'found', preset: { name: 'Original preset' } } });
        if (opened.kind !== 'succeeded' || opened.value.kind !== 'found') throw new Error('Expected the incumbent to open');

        const result = await client.execute('machines.presets.update', {
            homeId, id: presetId, expectedRevision: 1,
            patch: { privateContent: { v: 1, name: 'Edited preset', setup: { scripts: [{ body: 'echo ready' }] } } },
        }, { preset: opened.value.preset });

        expect(result).toMatchObject({ kind: 'failed', code: 'recipient_key_unavailable',
            failure: { details: { reason: 'encryption_inconsistent' } } });
        expect(harness.requestsFor('/v1/machines/presets/update')).toHaveLength(0);
    });

    it('seals E2EE create content for the server-selected census and keeps plaintext out of the Action input', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset e2ee', serverUrl: 'https://preset-e2ee.example',
            serverIdentityId: 'srv_preset_e2ee', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_e2ee', 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_e2ee', 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', {
            body: { kind: 'refused', code: 'permission_denied' },
        });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_e2ee');

        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_e2ee', id: 'preset-e2ee',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'E2EE preset', launch },
        });

        const input = harness.requestsFor('/v1/machines/presets/create')[0]?.input as Record<string, unknown> | undefined;
        expect(input).toMatchObject({ contentEncryptionMode: 'e2ee', content: { t: 'encrypted' },
            recipients: [{ accountId: 'owner', envelope: {
                encryptedDataKey: expect.any(String), recipientContentPublicKeyFingerprint: expect.any(String),
            } }] });
        const [ownerRow] = input?.recipients as Array<{ envelope: { encryptedDataKey: string } }>;
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(ownerRow.envelope.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
        expect(input).not.toHaveProperty('privateContent');
        expect(input).not.toHaveProperty('name');
        expect(input).not.toHaveProperty('launch');
    });

    it('seals an edited E2EE setup as the exact opaque revision override', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(19), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset setup override', serverUrl: 'https://preset-setup-override.example',
            serverIdentityId: 'srv_preset_setup_override', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_setup_override', 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_setup_override', 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_setup_override');
        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_setup_override', id: 'setup-override-preset',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'E2EE setup preset', launch, setup: { scripts: [{ body: 'base private setup' }] } },
        });
        const created = harness.requestsFor('/v1/machines/presets/create')[0]!.input as Record<string, unknown>;
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_setup_override', 'owner', credentials, 'prepared')],
        } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
            id: 'setup-override-preset', homeId: 'srv_preset_setup_override', revision: 3,
            owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', controller,
            content: created.content, recipients: created.recipients,
        }] } });
        const listed = await client.list();
        expect(listed).toMatchObject({ kind: 'succeeded', value: [expect.objectContaining({ id: 'setup-override-preset' })] });
        if (listed.kind !== 'succeeded' || !isOpenedManagedMachinePresetV1(listed.value[0]!)) throw new Error('opened preset expected');

        const override = await client.prepareSetupOverride(listed.value[0], { scripts: [{ body: 'edited private setup' }] });

        expect(override).toMatchObject({ kind: 'ready', override: { content: { t: 'encrypted' } } });
        expect(override.kind === 'ready' ? override.override : {}).not.toHaveProperty('setup');
    });

    it('seals an E2EE resize from the selected recipient projection without exposing its size', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(20), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset resize override', serverUrl: 'https://preset-resize-override.example',
            serverIdentityId: 'srv_preset_resize_override', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_resize_override', 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_resize_override', 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_resize_override');
        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_resize_override', id: 'resize-override-preset',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'E2EE resize preset', launch },
        });
        const created = harness.requestsFor('/v1/machines/presets/create')[0]!.input as Record<string, unknown>;
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_resize_override', 'owner', credentials, 'prepared')],
        } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
            id: 'resize-override-preset', homeId: 'srv_preset_resize_override', revision: 3,
            owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', controller,
            content: created.content, recipients: created.recipients,
        }] } });
        const listed = await client.list();
        if (listed.kind !== 'succeeded' || !isOpenedManagedMachinePresetV1(listed.value[0]!)) throw new Error('opened preset expected');
        const before = harness.requestsFor('/v1/machines/presets/list').length;

        const override = await client.prepareResizeOverride(listed.value[0], { cpuCores: 8 });

        expect(override).toMatchObject({ kind: 'ready', override: { content: { t: 'encrypted' } } });
        expect(override.kind === 'ready' ? override.override : {}).not.toHaveProperty('size');
        expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(before);
    });

    it('seals reviewed and author-only E2EE acquire choices from the selected recipient projection without a new Preset read', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(21), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset acquire override', serverUrl: 'https://preset-acquire-override.example',
            serverIdentityId: 'srv_preset_acquire_override', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_acquire_override', 'owner', credentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_acquire_override', 'owner', credentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_acquire_override');
        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_acquire_override', id: 'acquire-override-preset',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'E2EE acquire preset', launch },
        });
        const created = harness.requestsFor('/v1/machines/presets/create')[0]!.input as Record<string, unknown>;
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_acquire_override', 'owner', credentials, 'prepared')],
        } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
            id: 'acquire-override-preset', homeId: 'srv_preset_acquire_override', revision: 3,
            owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', controller,
            content: created.content, recipients: created.recipients,
        }] } });
        const listed = await client.list();
        if (listed.kind !== 'succeeded' || !isOpenedManagedMachinePresetV1(listed.value[0]!)) throw new Error('opened preset expected');
        const before = harness.requestsFor('/v1/machines/presets/list').length;

        const override = await client.prepareAcquireOverride(listed.value[0], {
            launchName: 'Private allocation name', enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
        });

        expect(override).toMatchObject({ kind: 'ready', override: { content: { t: 'encrypted' } } });
        expect(override.kind === 'ready' ? override.override : {}).not.toHaveProperty('launchName');
        expect(override.kind === 'ready' ? override.override : {}).not.toHaveProperty('enrollmentIdentity');
        expect(harness.requestsFor('/v1/machines/presets/list')).toHaveLength(before);
    });

    it('uses the real Team census and opens the shared E2EE row as a member Account', async () => {
        const ownerCredentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
        };
        const memberCredentials = {
            token: createAccountTokenForTests('member', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset Team', serverUrl: 'https://preset-team.example',
            serverIdentityId: 'srv_preset_team', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials: ownerCredentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_team', 'owner', ownerCredentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                await recipientFor('srv_preset_team', 'owner', ownerCredentials), await recipientFor('srv_preset_team', 'member', memberCredentials),
            ],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_team');
        await client.execute('machines.presets.create', {
            homeId: 'srv_preset_team', id: 'team-preset',
            owner: { kind: 'team', teamId: 'team' }, controller,
            privateContent: { v: 1, name: 'Team preset', launch },
        });
        const createInput = harness.requestsFor('/v1/machines/presets/create')[0]?.input as Record<string, unknown>;
        expect(createInput.recipients).toEqual([
            expect.objectContaining({ accountId: 'owner', envelope: expect.objectContaining({
                encryptedDataKey: expect.any(String), recipientContentPublicKeyFingerprint: expect.any(String),
            }) }),
            expect.objectContaining({ accountId: 'member', envelope: expect.objectContaining({
                encryptedDataKey: expect.any(String), recipientContentPublicKeyFingerprint: expect.any(String),
            }) }),
        ]);

        await harness.switchAccount(serverId, 'member', memberCredentials);
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_team', 'member', memberCredentials) });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                await recipientFor('srv_preset_team', 'owner', ownerCredentials, 'prepared'),
                await recipientFor('srv_preset_team', 'member', memberCredentials, 'prepared'),
            ],
        } });
        harness.answer(serverId, '/v1/machines/presets/list', {
            body: { kind: 'listed', presets: [{ id: 'team-preset', homeId: 'srv_preset_team', revision: 1,
                owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'e2ee', controller,
                content: createInput.content, recipients: createInput.recipients }] },
        });
        const memberClient = createMachinePresetCollectionClient({ serverId, accountId: 'member' }, 'srv_preset_team');
        await expect(memberClient.list()).resolves.toMatchObject({ kind: 'succeeded', value: [
            expect.objectContaining({ id: 'team-preset', name: 'Team preset' }),
        ] });
    });

    it.each([
        { operation: 'create', content: 'personal', row: 'personal' },
        { operation: 'update', content: 'personal', row: 'Team' },
        { operation: 'update', content: 'Team', row: 'personal' },
    ] as const)('sends no $operation of $content content for a $row preset when the Home lists somebody else', async ({ operation, content: madeFor, row: shownAs }) => {
        const owners = { personal: { kind: 'account', accountId: 'owner' }, Team: { kind: 'team', teamId: 'team' } } as const;
        const homeId = 'srv_personal_preset';
        const credentials = (accountId: string, seed: number) => ({ token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(seed), 'base64url') });
        const owner = credentials('owner', 61);
        const serverId = await harness.addHome({ name: 'Personal preset', serverUrl: 'https://personal-preset.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true, accountEncryptionMode: 'e2ee', credentials: owner });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', owner) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        const own = await recipientFor(homeId, 'owner', owner);
        const answerCensus = (recipients: readonly unknown[]) => harness.answer(serverId, '/v1/machines/presets/recipient-census', {
            body: { kind: 'ready', contentEncryptionMode: 'e2ee', recipients } });
        answerCensus([own]);
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const create = () => client.execute('machines.presets.create', { homeId, id: 'mine', owner: owners[madeFor],
            controller, privateContent: { v: 1, name: 'Mine', launch } });
        const listed = [own, await recipientFor(homeId, 'somebody-else', credentials('somebody-else', 62))];
        if (operation === 'create') {
            answerCensus(listed);
            await expect(create()).resolves.toEqual({ kind: 'failed', code: 'content_unavailable' });
            expect(harness.requestsFor('/v1/machines/presets/create')).toEqual([]);
            return;
        }
        await create();
        const { content, recipients } = harness.requestsFor('/v1/machines/presets/create')[0]!.input as Record<string, unknown>;
        const row = { id: 'mine', homeId, revision: 1, owner: owners[shownAs], contentEncryptionMode: 'e2ee',
            controller, content, recipients };
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: row } });
        answerCensus(listed);
        const read = await client.read('machines.presets.get', { homeId, id: 'mine' });
        if (read.kind !== 'succeeded' || read.value.kind !== 'found') throw new Error('Expected the own preset to open');
        await expect(client.execute('machines.presets.update', { homeId, id: 'mine', expectedRevision: 1,
            patch: { privateContent: { v: 1, name: 'Mine, edited', launch } } }, { preset: read.value.preset }))
            .resolves.toEqual({ kind: 'failed', code: 'content_unavailable' });
        // Opening a Team preset may hand its saved key to the Team; the edit itself never leaves.
        expect(harness.requestsFor('/v1/machines/presets/update').filter(({ input }) =>
            Object.hasOwn((input as { patch: object }).patch, 'content'))).toEqual([]);
    });

    it('keeps an opened E2EE preset visible when the optional detail repair is unavailable', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(31), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Prepared preset', serverUrl: 'https://preset-prepared.example',
            serverIdentityId: 'srv_preset_prepared', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_prepared', 'owner', credentials) });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_prepared');
        const created = await sealStoredTeamPreset('srv_preset_prepared', credentials, 'prepared-preset', 'Prepared Team preset', [await recipientFor('srv_preset_prepared', 'owner', credentials)]);
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'unexpected' } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: {
            id: 'prepared-preset', homeId: 'srv_preset_prepared', revision: 4,
            owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'e2ee', controller,
            content: created.content, recipients: created.recipients,
        } } });

        await expect(client.read('machines.presets.get', { homeId: 'srv_preset_prepared', id: 'prepared-preset' })).resolves.toMatchObject({
            kind: 'succeeded', value: { kind: 'found', preset: { id: 'prepared-preset', revision: 4, name: 'Prepared Team preset' } },
        });
        expect(harness.requestsFor('/v1/machines/presets/recipient-census')[0]?.input).toEqual({
            homeId: 'srv_preset_prepared', presetId: 'prepared-preset', owner: { kind: 'team', teamId: 'team' }, controller,
        });
        expect(harness.requestsFor('/v1/machines/presets/update')).toEqual([]);
    });

    it('prunes a departed Account envelope when every remaining census recipient is already prepared', async () => {
        const ownerCredentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(32), 'base64url'),
        };
        const departedCredentials = {
            token: createAccountTokenForTests('departed', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(34), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Pruned preset', serverUrl: 'https://preset-pruned.example',
            serverIdentityId: 'srv_preset_pruned', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials: ownerCredentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_pruned', 'owner', ownerCredentials) });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_pruned');
        const created = await sealStoredTeamPreset('srv_preset_pruned', ownerCredentials, 'pruned-preset', 'Pruned Team preset', [
            await recipientFor('srv_preset_pruned', 'owner', ownerCredentials), await recipientFor('srv_preset_pruned', 'departed', departedCredentials),
        ]);
        const existing = {
            id: 'pruned-preset', homeId: 'srv_preset_pruned', revision: 4,
            owner: { kind: 'team' as const, teamId: 'team' }, contentEncryptionMode: 'e2ee' as const, controller,
            content: created.content, recipients: created.recipients,
        };
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_pruned', 'owner', ownerCredentials, 'prepared')],
        } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: existing } });
        harness.answer(serverId, '/v1/machines/presets/update', { select: value => {
            const input = value as Readonly<{ patch: Readonly<{ recipients: unknown }> }>;
            return { body: { kind: 'saved', preset: { ...existing, revision: 5, recipients: input.patch.recipients } } };
        } });

        await expect(client.read('machines.presets.get', { homeId: existing.homeId, id: existing.id })).resolves.toMatchObject({
            kind: 'succeeded', value: { kind: 'found', preset: { id: existing.id, revision: 5, name: 'Pruned Team preset' } },
        });
        const update = harness.requestsFor('/v1/machines/presets/update')[0]?.input as { patch: Record<string, unknown> } | undefined;
        expect(update?.patch).toEqual({ recipients: [expect.objectContaining({ accountId: 'owner' })] });
        expect(update?.patch).not.toHaveProperty('content');
    });

    it('opens visible Team preset names and preserves pending keys without asking for recipient work until detail opens', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(33), 'base64url'),
        };
        const homeId = 'srv_team_preset_browse';
        const serverId = await harness.addHome({
            name: 'Team presets', serverUrl: 'https://team-preset-browse.example',
            serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor(homeId, 'owner', credentials) });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, homeId);
        const readable = await recipientFor(homeId, 'owner', credentials);
        const pending = await recipientFor(homeId, 'another-member', credentials);
        const teamRows = await Promise.all([
            { id: 'visible-a', name: 'Warm services', recipients: [readable] },
            { id: 'visible-b', name: 'Project Setup', recipients: [readable] },
            { id: 'pending-a', name: 'New Team Setup', recipients: [pending] },
        ].map(async ({ id, name, recipients }) => ({
            id, homeId, revision: 4,
            owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'e2ee', controller,
            ...await sealStoredTeamPreset(homeId, credentials, id, name, recipients),
        })));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: { kind: 'ready', contentEncryptionMode: 'e2ee',
            recipients: [await recipientFor(homeId, 'owner', credentials, 'prepared')] } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: teamRows } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: teamRows[1] } });
        harness.answer(serverId, '/v1/machines/managed/list', { body: { machines: [] } });

        await expect(client.list({ sharedWithTeamId: 'team' })).resolves.toMatchObject({ kind: 'succeeded', value: [
            { id: 'visible-a', name: 'Warm services' },
            { id: 'visible-b', name: 'Project Setup' },
            { id: 'pending-a', kind: 'private_content_unavailable', reason: 'team_preset_key_pending' },
        ] });
        expect(harness.requestsFor('/v1/machines/presets/recipient-census')).toHaveLength(0);
        expect(harness.requestsFor('/v1/machines/presets/get')).toHaveLength(0);

        await expect(client.detail('visible-b')).resolves.toMatchObject({ kind: 'succeeded', value: {
            preset: { id: 'visible-b', revision: 4, name: 'Project Setup', setup: { scripts: [{ body: 'echo ready' }] } }, machines: [],
        } });
        expect(harness.requestsFor('/v1/machines/presets/get').map(request => request.input)).toEqual([{ homeId, id: 'visible-b' }]);
        expect(harness.requestsFor('/v1/machines/presets/recipient-census').map(request => request.input)).toEqual([
            { homeId, presetId: 'visible-b', owner: { kind: 'team', teamId: 'team' }, controller },
        ]);
        expect(harness.requestsFor('/v1/machines/presets/update')).toEqual([]);
    });

    it('repairs the existing Team revision from a current keyholder before a newly joined member opens it', async () => {
        const ownerCredentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(37), 'base64url'),
        };
        const memberCredentials = {
            token: createAccountTokenForTests('member', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(39), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Preset rewrap', serverUrl: 'https://preset-rewrap.example',
            serverIdentityId: 'srv_preset_rewrap', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials: ownerCredentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_rewrap', 'owner', ownerCredentials) });
        const ownerClient = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_rewrap');
        const created = await sealStoredTeamPreset('srv_preset_rewrap', ownerCredentials, 'existing-team-preset', 'Existing Team preset', [
            await recipientFor('srv_preset_rewrap', 'owner', ownerCredentials),
        ]);
        const existing = {
            id: 'existing-team-preset', homeId: 'srv_preset_rewrap', revision: 1,
            owner: { kind: 'team' as const, teamId: 'team' }, contentEncryptionMode: 'e2ee' as const, controller,
            content: created.content, recipients: created.recipients,
        };
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                await recipientFor('srv_preset_rewrap', 'owner', ownerCredentials), await recipientFor('srv_preset_rewrap', 'member', memberCredentials),
            ],
        } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset: existing } });
        harness.answer(serverId, '/v1/machines/presets/update', { select: value => {
            const input = value as Readonly<{ patch: Readonly<{ recipients: unknown }> }>;
            return { body: { kind: 'saved', preset: { ...existing, revision: 2, recipients: input.patch.recipients } } };
        } });

        await expect(ownerClient.read('machines.presets.get', { homeId: existing.homeId, id: existing.id })).resolves.toMatchObject({
            kind: 'succeeded', value: { kind: 'found', preset: { id: existing.id, revision: 2 } },
        });

        const censusRequests = harness.requestsFor('/v1/machines/presets/recipient-census');
        expect(censusRequests).toHaveLength(1);
        expect(censusRequests[0]?.input).toEqual({
            homeId: 'srv_preset_rewrap', presetId: existing.id, owner: { kind: 'team', teamId: 'team' }, controller,
        });

        const repairPatch = (harness.requestsFor('/v1/machines/presets/update')[0]?.input as { patch: Record<string, unknown> }).patch;
        expect(repairPatch).toEqual({ recipients: [
            expect.objectContaining({ accountId: 'owner', envelope: expect.objectContaining({
                encryptedDataKey: expect.any(String), recipientContentPublicKeyFingerprint: expect.any(String),
            }) }),
            expect.objectContaining({ accountId: 'member', envelope: expect.objectContaining({
                encryptedDataKey: expect.any(String), recipientContentPublicKeyFingerprint: expect.any(String),
            }) }),
        ] });
        await harness.switchAccount(serverId, 'member', memberCredentials);
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_rewrap', 'member', memberCredentials) });
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                await recipientFor('srv_preset_rewrap', 'owner', ownerCredentials, 'prepared'),
                await recipientFor('srv_preset_rewrap', 'member', memberCredentials, 'prepared'),
            ],
        } });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{ ...existing, revision: 2,
            recipients: repairPatch.recipients }] } });

        await expect(createMachinePresetCollectionClient({ serverId, accountId: 'member' }, 'srv_preset_rewrap').list())
            .resolves.toMatchObject({ kind: 'succeeded', value: [expect.objectContaining({ name: 'Existing Team preset' })] });
        expect(harness.requestsFor('/v1/machines/presets/update')).toHaveLength(1);
    });

    it('opens an author-Plain shared row for an E2EE viewer without resolving a viewer mode as resource authority', async () => {
        const memberCredentials = {
            token: createAccountTokenForTests('member', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(41), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Plain author', serverUrl: 'https://preset-plain-author.example',
            serverIdentityId: 'srv_preset_plain_author', accountId: 'member', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials: memberCredentials,
        });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
            id: 'plain-team-preset', homeId: 'srv_preset_plain_author', revision: 1,
            owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'plain', controller,
            content: { t: 'plain', v: { v: 1, name: 'Plain shared preset', launch } }, recipients: [],
        }] } });

        const result = await createMachinePresetCollectionClient({ serverId, accountId: 'member' }, 'srv_preset_plain_author').list();

        expect(result).toMatchObject({ kind: 'succeeded', value: [expect.objectContaining({ name: 'Plain shared preset' })] });
    });

    it('keeps an unreadable E2EE row explicit while retaining readable siblings', async () => {
        const ownerCredentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(53), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'E2EE author', serverUrl: 'https://preset-e2ee-author.example',
            serverIdentityId: 'srv_preset_e2ee_author', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials: ownerCredentials,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await currentnessFor('srv_preset_e2ee_author', 'owner', ownerCredentials) });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId, accountId: 'owner', contribution: launch.provider }));
        harness.answer(serverId, '/v1/machines/presets/recipient-census', { body: {
            kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [await recipientFor('srv_preset_e2ee_author', 'owner', ownerCredentials)],
        } });
        harness.answer(serverId, '/v1/machines/presets/create', { body: { kind: 'refused', code: 'permission_denied' } });
        const ownerClient = createMachinePresetCollectionClient({ serverId, accountId: 'owner' }, 'srv_preset_e2ee_author');
        await ownerClient.execute('machines.presets.create', {
            homeId: 'srv_preset_e2ee_author', id: 'encrypted-preset',
            owner: { kind: 'account', accountId: 'owner' }, controller,
            privateContent: { v: 1, name: 'Encrypted preset', launch },
        });
        const encrypted = harness.requestsFor('/v1/machines/presets/create')[0]?.input as Record<string, unknown>;

        await harness.switchAccount(serverId, 'plain-member', {
            token: createAccountTokenForTests('plain-member', { currentAccount: true }),
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
            id: 'encrypted-preset', homeId: 'srv_preset_e2ee_author', revision: 1,
            owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'e2ee', controller,
            content: encrypted.content, recipients: encrypted.recipients,
        }, {
            id: 'plain-sibling', homeId: 'srv_preset_e2ee_author', revision: 1,
            owner: { kind: 'account', accountId: 'owner' }, contentEncryptionMode: 'plain', controller,
            content: { t: 'plain', v: { v: 1, name: 'Readable sibling', launch } }, recipients: [],
        }] } });

        await expect(createMachinePresetCollectionClient({ serverId, accountId: 'plain-member' }, 'srv_preset_e2ee_author').list())
            .resolves.toMatchObject({ kind: 'succeeded', value: [
                { kind: 'private_content_unavailable', id: 'encrypted-preset', contentEncryptionMode: 'e2ee' },
                { id: 'plain-sibling', name: 'Readable sibling' },
            ] });
    });

    it('tells a member without encryption that a Team preset needs it, in the list and when opened', async () => {
        const homeId = 'srv_preset_encryption_off';
        const ownerCredentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(57), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Encryption off', serverUrl: 'https://preset-encryption-off.example',
            serverIdentityId: homeId, accountId: 'plain-member', currentAccount: true,
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const preset = {
            id: 'team-encrypted', homeId, revision: 1, owner: { kind: 'team', teamId: 'team' }, contentEncryptionMode: 'e2ee', controller,
            ...await sealStoredTeamPreset(homeId, ownerCredentials, 'team-encrypted', 'Team preset', [await recipientFor(homeId, 'owner', ownerCredentials)]),
        };
        harness.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [preset] } });
        harness.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found', preset } });
        const client = createMachinePresetCollectionClient({ serverId, accountId: 'plain-member' }, homeId);

        await expect(client.list()).resolves.toMatchObject({ kind: 'succeeded', value: [
            { id: 'team-encrypted', kind: 'private_content_unavailable', reason: 'account_encryption_off' }] });
        await expect(client.read('machines.presets.get', { homeId, id: preset.id }))
            .resolves.toEqual({ kind: 'failed', code: 'account_encryption_off' });
    });

    it('opens an opaque managed row from its exact E2EE recipient projection without fetching a newer preset', async () => {
        const credentials = {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(59), 'base64url'),
        };
        const serverId = await harness.addHome({
            name: 'Managed row projection', serverUrl: 'https://managed-row-projection.example',
            serverIdentityId: 'srv_managed_row_projection', accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials,
        });
        const { replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1,
            projectManagedMachinePresetForRecipientV1 } = await import(
            '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1'
        );
        const setup = { scripts: [], items: [] };
        const reviewedFacts = {
            launch, controller, optionStatus: 'current' as const,
            billing: { location: 'local' as const, stoppedBilling: 'not-billed' as const }, prerequisites: [],
            retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false, setup,
        } satisfies import('@happier-dev/protocol/machines/managed/managedConfigurationV1').ManagedConfigurationFactsV1;
        const nativeResult = {
            kind: 'bound' as const,
            resource: {
                contributionRef: launch.provider,
                schemaVersion: launch.schemaVersion,
                value: { namespace: 'sealed-native-namespace', backendId: 'sealed-native-id' },
            },
        };
        const observation = {
            observedAt: 3,
            availability: 'present' as const,
            power: 'running' as const,
            size: { cpuCores: 4 },
            nativeCause: { localCause: 'native_options_changed' as const },
        };
        const owner = await signedAccount('srv_managed_row_projection', 'owner', credentials);
        const sourceKey = new Uint8Array(32).fill(8);
        const sealed = await sealManagedMachinePresetContentV1({
            presetId: 'managed-row-preset', mode: 'e2ee',
            content: { v: 1, name: 'Private managed name', launch, setup },
            recipientCensus: [owner.recipient()], randomBytes: length => new Uint8Array(length).fill(7),
            homeId: 'srv_managed_row_projection', actor: owner.actor, copyDataKey: sourceKey,
        });
        const snapshotContent = replaceManagedMachinePresetLaunchNameV1({
            presetId: 'managed-row-preset', mode: 'e2ee', content: sealed.content, dataKey: sourceKey,
            launchName: launch.name,
            reviewedFacts, nativeResult, observation, randomBytes: length => new Uint8Array(length).fill(11),
        });
        expect(snapshotContent).not.toBeNull();
        const read = {
            machine: {
                id: 'managed-row', homeId: 'srv_managed_row_projection', custodianAccountId: 'owner',
                preset: { id: 'managed-row-preset', revision: 4, contentEncryptionMode: 'e2ee' }, controller,
                allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                machineSetup: { state: 'pending' as const },
            },
            presetContent: projectManagedMachinePresetForRecipientV1({
                content: snapshotContent, recipients: sealed.recipients, recipientAccountId: 'owner',
            }),
        };
        harness.answer(serverId, '/v1/machines/managed/actions/get', { body: read });
        const actionAccount = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => actionAccount.dispose());
        const { createUiManagedMachineWakeReads } = await import('@/sync/ops/actions/managedMachineWakePreparation');
        const opened = await createUiManagedMachineWakeReads(actionAccount).readManagedMachine({
            homeId: 'srv_managed_row_projection', managedId: 'managed-row',
        }, { surface: 'ui', authority: 'present_user' });
        if (!opened || 'ok' in opened) throw new Error('Expected the captured wake reader to open its exact snapshot');
        const result = [opened];

        expect(result).toEqual([expect.objectContaining({
            id: 'managed-row', launch: expect.objectContaining({ name: 'Guest' }),
            preset: { id: 'managed-row-preset', revision: 4, contentEncryptionMode: 'e2ee' },
            reviewedFacts: expect.objectContaining({ retention: { kind: 'until-delete' } }),
            machineSetup: expect.objectContaining({ state: 'pending', setup }),
            resource: nativeResult.resource,
            observation,
        })]);
        expect(Object.keys(result[0]!)).not.toContain('recipientProjection');
        expect(JSON.stringify(result[0]!)).not.toContain('encryptedDataKey');
        const retained = readManagedMachineReadForSnapshot(result[0]!);
        expect(retained).toEqual(read);
        expect(readManagedMachineReadForSnapshot({ ...result[0]! })).toBeUndefined();
        const { ManagedMachineReadV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        expect(ManagedMachineReadV1Schema.safeParse(retained).success).toBe(true);
        const resize = await prepareManagedMachinePresetResizeOverrideForSnapshot({ serverId, accountId: 'owner' },
            result[0]!, { cpuCores: 8 });
        expect(resize).toMatchObject({ kind: 'ready', override: { content: { t: 'encrypted' } } });
        expect(resize.kind === 'ready' ? resize.override : {}).not.toHaveProperty('size');
        expect(harness.requests.filter(request => request.path.startsWith('/v1/machines/presets/'))).toEqual([]);
    });
});
