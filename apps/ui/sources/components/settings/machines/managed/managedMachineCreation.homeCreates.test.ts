import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { ManagedMachineCreationProgress } from './managedMachineCreation';

installApprovalCommonModuleMocks();
const { runManagedMachineCreation } = await import('./managedMachineCreation');

const homeId = 'srv_home_creates';
const serverUrl = 'https://home-creates.test';
const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Box', choices: {} };
const preset = { id: 'box', homeId, revision: 2, owner: { kind: 'account' as const, accountId: 'person' }, contentEncryptionMode: 'plain' as const,
    launch, hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } };
const row = { id: 'made', homeId, custodianAccountId: 'person', preset: { id: preset.id, revision: 2, contentEncryptionMode: 'plain' as const },
    allocation: 'unsubmitted' as const, creationState: 'active' as const, desired: 'start' as const, desiredWhen: 'now' as const, intentRevision: 1,
    retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true, homeCreation: { pending: true as const } } satisfies ManagedOpaquePresetMachineV1;
const presetContent = { content: { t: 'plain' as const, v: { v: 1 as const, name: 'Box', launch } }, recipientEnvelope: null };

/** The person's Home: it takes the press, and its own worker and the new computer change the row. */
async function openHome() {
    const profile = await upsertAndActivateServer({ serverUrl });
    await setServerProfileIdentityForUrl(serverUrl, homeId);
    await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, { token: createAccountTokenForTests('person', { currentAccount: true }) });
    const home = { machine: row as ManagedOpaquePresetMachineV1, presses: [] as { input: unknown; originalActionEnvelope?: { input: unknown } }[],
        session: null as string | null, reads: 0, deletes: [] as unknown[], keepsAfterDelete: false, serverId: profile.id,
        async change(next: Partial<ManagedOpaquePresetMachineV1>) {
            home.machine = { ...home.machine, ...next };
            publishHomeAccountChange(profile.id, undefined, { source: 'socket', managedMachineChangedIds: [row.id] });
        } };
    setRuntimeFetch(async (url, init) => {
        const { pathname } = new URL(String(url));
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (isServerFetchConnectivityProbeRequest(url)) return Response.json({});
        if (pathname === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: { managedMachineCreationEnabled: true } } });
        if (pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        const accountRead = createPlainAccountReadHttpResponse(pathname, init);
        if (accountRead) return accountRead;
        if (pathname === '/v1/machines/managed/controller/admit') { home.presses.push(body); return Response.json({ machine: home.machine, presetContent: { content: presetContent.content, recipients: [] }, replayed: false }); }
        if (pathname === '/v1/machines/managed/actions/get') { home.reads++; return Response.json({ machine: home.machine, presetContent }); }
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
