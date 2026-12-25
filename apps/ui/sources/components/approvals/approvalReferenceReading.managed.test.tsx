import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { describeApprovalActionFields, type ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } =
    await import('@/dev/testkit/harness/homeGovernanceHarness');
const { renderHook } = await import('@/dev/testkit');
const { standardCleanup } = await import('@/dev/testkit/cleanup/standardCleanup');
const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { addSealingAccountHomeForTests } = await import('@/dev/testkit/harness/accountResourceRecipient');
const { createManagedPresetRecipientCensusFixture, seedMachinePresetProvisionerFixture } =
    await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalReferenceReading, readApprovalReferenceForConfirmation } = await import('./approvalReferenceReading');
const { resolveApprovalRequestTitle, useApprovalRequestTitle } = await import('./approvalRequestTitle');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storage');

describe('managed approval references', () => {
    beforeEach(async () => { standardCleanup(); await harness.reset(); });
    afterEach(() => standardCleanup());

    it.each([
        { readable: true, enrolled: true }, { readable: true, enrolled: false }, { readable: false, enrolled: true },
    ])('reads the machine name from the approval Home, with a launch-name fallback before enrollment (%j)', async ({ readable, enrolled }) => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://managed-reference.test',
            accountId: 'account', serverIdentityId: 'srv_approval' });
        const machine = ManagedMachineV1Schema.parse({ id: 'managed-guest', homeId: 'srv_approval', custodianAccountId: 'account',
            controller: { machineId: 'controller', installationId: 'installed' }, launch: {
                provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Studio guest', choices: {} },
            ...(enrolled ? { enrolledMachineId: 'different-enrolled-id' } : {}), allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now',
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true });
        harness.answer(home, 'POST /v1/machines/managed/actions/get', readable ? { body: machine } : { status: 403, body: { code: 'permission_denied' } });
        const other = await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-managed-reference.test',
            accountId: 'other-account', serverIdentityId: 'srv_other' });
        harness.answer(other, 'POST /v1/machines/managed/actions/get', { body: { ...machine, homeId: 'srv_other',
            launch: { ...machine.launch, name: 'Wrong Home guest' } } });
        const guest = createMachineFixture({ id: 'different-enrolled-id', metadata: {
            ...createMachineFixture().metadata!, displayName: 'lima-happier-studio', host: 'studio-host' } });
        storage.setState({ machineListByServerId: { [home]: [guest], [other]: [{ ...guest,
            metadata: { ...guest.metadata!, displayName: 'Wrong Home enrolled guest' } }] } });
        const fields = describeApprovalActionFields({ actionId: 'machines.managed.power.set', actionArgs: {
            homeId: 'srv_approval', managedId: machine.id, intent: 'start', when: 'now', expectedRevision: 1 } });
        const row = fields.rows.find(row => row.kind === 'value' && row.path === 'managedId');
        if (!row || row.kind !== 'value' || !row.reference) throw new Error('Missing managed reference producer');
        const hook = await renderHook(() => useApprovalReferenceReading(row.reference, machine.id, home), { flushOptions: { cycles: 25 } });
        // The first exact Get waits for the lazily loaded Action executor; wait for the settled reading, not a flush count.
        await waitForHomeGovernance(() => {
            expect(hook.getCurrent()).toMatchObject({ subject: 'managedMachine', named: readable });
            expect(hook.getCurrent().resolving).toBeFalsy();
        });
        expect(hook.getCurrent().text).not.toContain(machine.id);
        const expectedName = enrolled ? 'lima-happier-studio' : 'Studio guest';
        if (readable) expect(hook.getCurrent().text).toBe(expectedName);
        const account = await captureLazyActionAccountContext(home);
        try {
            const confirmation = await readApprovalReferenceForConfirmation(row.reference, account);
            expect(confirmation).toMatchObject({ subject: 'managedMachine', named: readable });
            if (readable) expect(confirmation.text).toBe(expectedName);
            else expect(confirmation.text).not.toContain(machine.id);
        } finally { account.dispose(); }
        expect(harness.requestsFor('/v1/machines/managed/actions/get')).toEqual(expect.arrayContaining([
            expect.objectContaining({ serverId: home, input: { homeId: 'srv_approval', managedId: machine.id } }),
        ]));
        expect(harness.requests.some(request => request.path.includes('different-enrolled-id'))).toBe(false);
        await hook.unmount();
    });

    it.each(['plain', 'e2ee'] as const)('opens the exact %s preset snapshot for a pre-enrollment confirmation name', async mode => {
        const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { projectManagedMachinePresetForRecipientV1 } = await import(
            '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const { ManagedGetOutputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const { ManagedMachinePresetCreateInputV1Schema, MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1 } = await import(
            '@happier-dev/protocol/machines/managed/managedMachinePresetV1');
        const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
        const { captureManagedMachinePresetE2eeCustodyV1 } = await import('@/sync/ops/machines/managedMachinePresetCustody');
        const homeOptions = { name: 'Snapshot Home', serverUrl: 'https://snapshot-approval.test',
            accountId: 'account', serverIdentityId: 'srv_snapshot_approval', currentAccount: true };
        const encryptedHome = mode === 'e2ee' ? await addSealingAccountHomeForTests(harness, {
            ...homeOptions, credentials: { token: createAccountTokenForTests(homeOptions.accountId, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(67), 'base64url') },
        }) : null;
        const home = encryptedHome?.serverId ?? await harness.addHome(homeOptions);
        const controller = { machineId: 'controller', installationId: 'installed' };
        const launch = { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1,
            name: 'Private snapshot guest', choices: {} };
        const setup = { scripts: [], items: [] };
        const content = { v: 1 as const, name: 'Private preset title', launch, setup };
        const reviewedFacts = { launch, optionStatus: 'current' as const,
            billing: { location: 'local' as const, stoppedBilling: 'not-billed' as const }, prerequisites: [],
            retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false } satisfies ManagedConfigurationFactsV1;
        const nativeResult = { kind: 'bound' as const,
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'native-private' } } };
        const author = await captureLazyActionAccountContext(home);
        onTestFinished(() => author.dispose());
        const presetOwner = { kind: 'account' as const, accountId: author.accountId };
        const encryption = encryptedHome ? (await author.resolveAccountEncryption()).encryption : null;
        if (encryptedHome && !encryption) throw new Error('Expected the captured preset author encryption');
        harness.answer(home, MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1, { body: { kind: 'ready', contentEncryptionMode: mode,
            recipients: encryptedHome && encryption ? [createManagedPresetRecipientCensusFixture({
                accountId: author.accountId, currentness: encryptedHome.currentness, contentPublicKey: encryption.contentDataKey,
            })] : [] } });
        const createPath = machinePresetActionEndpointPathV1('machines.presets.create');
        harness.answer(home, createPath, { body: { kind: 'refused', code: 'permission_denied' } });
        onTestFinished(await seedMachinePresetProvisionerFixture({ serverId: home, accountId: author.accountId, contribution: launch.provider }));
        const presetClient = createMachinePresetCollectionClient({ serverId: home, accountId: author.accountId }, homeOptions.serverIdentityId);
        await presetClient.execute('machines.presets.create', { homeId: homeOptions.serverIdentityId,
            id: 'snapshot-preset', owner: presetOwner, controller, privateContent: content });
        const sealed = ManagedMachinePresetCreateInputV1Schema.parse(harness.requestsFor(createPath)[0]?.input);
        const { ManagedOpaquePresetMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { prepareManagedOpaquePresetReportV1 } = await import('@happier-dev/cli-common/machines/managed');
        const machine = ManagedOpaquePresetMachineV1Schema.parse({
            id: 'snapshot-guest', homeId: 'srv_snapshot_approval', custodianAccountId: 'account', controller,
            preset: { id: 'snapshot-preset', revision: 2, contentEncryptionMode: mode }, allocation: 'bound',
            creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        });
        const custody = mode === 'e2ee' ? await captureManagedMachinePresetE2eeCustodyV1({ account: author }) : null;
        onTestFinished(() => custody?.dispose());
        const ownerEnvelope = sealed.recipients.find(recipient => recipient.accountId === author.accountId)?.envelope;
        const dataKey = custody && ownerEnvelope ? await custody.openDataKey(ownerEnvelope.encryptedDataKey) : null;
        const admittedSnapshot = (() => {
            try {
                return prepareManagedOpaquePresetReportV1({ machine, content: sealed.content,
                    recipients: sealed.recipients, opened: { ...content, reviewedFacts }, accountId: author.accountId,
                    reviewedFacts, nativeResult, ...(dataKey ? { dataKey } : {}),
                    randomBytes: length => new Uint8Array(length).fill(23) });
            } finally { dataKey?.fill(0); }
        })();
        if (!admittedSnapshot) throw new Error('Expected daemon-sealed managed preset snapshot');
        const read = ManagedGetOutputV1Schema.parse({ machine: {
            ...machine,
        }, presetContent: projectManagedMachinePresetForRecipientV1({ content: admittedSnapshot.content, recipients: sealed.recipients,
            recipientAccountId: 'account' }) });
        if (mode === 'e2ee') expect(JSON.stringify(read)).not.toContain(launch.name);
        harness.answer(home, 'POST /v1/machines/managed/actions/get', { body: read });
        await harness.addHome({ name: 'Other Home', serverUrl: 'https://other-snapshot-approval.test',
            accountId: 'other', serverIdentityId: 'srv_other_snapshot', currentAccount: true });
        const account = await captureLazyActionAccountContext(home);
        try {
            const confirmation = await readApprovalReferenceForConfirmation({ kind: 'managedMachine',
                homeId: 'srv_snapshot_approval', id: 'snapshot-guest' }, account);
            expect(confirmation).toMatchObject({ subject: 'managedMachine', named: true, text: launch.name });
        } finally { account.dispose(); }
        expect(harness.requestsFor('/v1/machines/managed/actions/get')).toHaveLength(1);
        expect(harness.requests.filter(request => request.path.startsWith('/v1/machines/presets/')).map(request => request.path))
            .toEqual([MACHINE_PRESET_RECIPIENT_CENSUS_PATH_V1, createPath]);
    });

    it.each([
        {
            label: 'managedMachine',
            actionId: 'machines.managed.get' as const,
            endpoint: '/v1/machines/managed/actions/get',
            reference: { kind: 'managedMachine', homeId: 'srv_ask_first', id: 'managed-ask' } satisfies ApprovalActionReference,
            expectedSubject: 'managedMachine' as const,
        },
        {
            label: 'machinePool',
            actionId: 'machines.pools.get' as const,
            endpoint: machinePoolActionEndpointPathV1('machines.pools.get'),
            reference: { kind: 'machinePool', id: '11111111-1111-4111-8111-111111111111' } satisfies ApprovalActionReference,
            expectedSubject: undefined,
        },
        {
            label: 'retainedPool privateLabel',
            actionId: 'machines.pools.get' as const,
            endpoint: machinePoolActionEndpointPathV1('machines.pools.get'),
            reference: {
                kind: 'privateLabel',
                id: '11111111-1111-4111-8111-111111111111',
                field: 'name',
                stored: { content: { t: 'plain', v: 'Ask pool' }, recipients: [] },
                owner: { kind: 'retainedPool', expectedRevision: 1 },
            } satisfies ApprovalActionReference,
            expectedSubject: undefined,
        },
        {
            label: 'machinePreset',
            actionId: 'machines.presets.get' as const,
            endpoint: machinePresetActionEndpointPathV1('machines.presets.get'),
            reference: { kind: 'machinePreset', homeId: 'srv_ask_first', id: 'preset-ask' } satisfies ApprovalActionReference,
            expectedSubject: undefined,
        },
    ])('names an Ask-first $label confirmation without issuing $actionId before approval', async ({ actionId, endpoint, reference, expectedSubject }) => {
        const home = await harness.addHome({ name: 'Ask Home', serverUrl: 'https://managed-ask-first.test',
            accountId: 'account', serverIdentityId: 'srv_ask_first', currentAccount: true });
        harness.answer(home, `POST ${endpoint}`, { status: 500, body: { code: 'unexpected_get_before_approval' } });
        await harness.requireUiApproval(home, actionId);
        const account = await captureLazyActionAccountContext(home);
        try {
            // The confirmation stays unnamed rather than issuing a Get that asks first.
            const confirmation = await readApprovalReferenceForConfirmation(reference, account);
            expect(confirmation.named).toBe(false);
            if (expectedSubject) {
                expect(confirmation.subject).toBe(expectedSubject);
                expect(confirmation.text).not.toContain(reference.id);
            }
        } finally { account.dispose(); }
        expect(harness.requestsFor(endpoint)).toEqual([]);
    });

    it('leaves a still-unread managed machine out of the approval title instead of naming it "Machine"', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://managed-title.test',
            accountId: 'account', serverIdentityId: 'srv_title' });
        const machine = ManagedMachineV1Schema.parse({ id: 'managed-title', homeId: 'srv_title', custodianAccountId: 'account',
            controller: { machineId: 'controller', installationId: 'installed' }, launch: {
                provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Studio guest', choices: {} },
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now',
            resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true });
        let release!: () => void;
        harness.answer(home, 'POST /v1/machines/managed/actions/get', { body: machine,
            respondAfter: new Promise<void>(resolve => { release = resolve; }) });
        const input = { storedTitle: null, actionId: 'machines.managed.power.set', actionArgs: {
            homeId: 'srv_title', managedId: machine.id, intent: 'start', when: 'now', expectedRevision: 1 } };
        const hook = await renderHook(() => useApprovalRequestTitle(input, home), { flushOptions: { cycles: 25 } });
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/machines/managed/actions/get')).toHaveLength(1));
        const unnamed = resolveApprovalRequestTitle({ ...input, subject: null }).title;
        expect(unnamed).not.toBe(resolveApprovalRequestTitle({ ...input, subject: 'Machine' }).title);
        expect(hook.getCurrent().title).toBe(unnamed);
        release();
        await waitForHomeGovernance(() => expect(hook.getCurrent().title).toContain('Studio guest'));
        await hook.unmount();
    });
});
