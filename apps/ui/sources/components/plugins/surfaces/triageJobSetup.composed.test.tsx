// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowMutationV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, type ProfileTransferRowReadResponseV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSavedSecretCatalogHttpBoundary } from '@/dev/testkit/harness/savedSecretEditorHttpHarness';
import { createPlainMachineRowFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import type { PreviewEnvResponse } from '@/sync/ops/machines';

import { internalTaskRef, type TaskList } from '../../../../../../packages/plugins/triage/src/internalTasks/source';
import { appendMissingTriageDefaultActionsV1 } from '../../../../../../packages/plugins/triage/src/settings/actions';
import { TriageJobLead, TriageJobStartScope, useTriageJobStartHere } from '../../../../../../packages/plugins/triage/src/ui/detail/job/JobStart';
import { TriageJobTop } from '../../../../../../packages/plugins/triage/src/ui/detail/job/JobTop';
import { buildTriageJob } from '../../../../../../packages/plugins/triage/src/ui/detail/job/jobModel';
import { useTriageJobWords } from '../../../../../../packages/plugins/triage/src/ui/detail/job/jobWords';

vi.mock('react-native', () => import('react-native-web'));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const previews = installSessionActionRpcBoundary(async request => {
    if (!request.method.endsWith('preview-env')) return {};
    const params = request.params as { presenceOnlyKeys: string[] };
    return { policy: 'redacted', values: Object.fromEntries(params.presenceOnlyKeys.map(name => [name, {
        value: null, isSet: false, isSensitive: true, isForcedSensitive: true, sensitivitySource: 'forced', display: 'unset',
    }])) } satisfies PreviewEnvResponse;
});
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
afterAll(await installRealActionExecutorModuleLoader());
const { createMountedPluginUiPresentationHost } = await import('./mountedPluginUiPresentationHost');
const { getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } = await import('@/sync/store/settings/profileCatalogSnapshot');
const { createEmptyCustomProfile } = await import('@/sync/domains/profiles/profileMutations');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');

const serverId = 'srv_setup_home';
const accountId = 'owner';
const machineId = 'm1';
const serverUrl = 'https://setup.test';
const profileId = 'mail';
const savePath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'];
const syntheticValue = 'fixture-value-for-mail';
const parent = { id: 'job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
const list: TaskList = { status: 'ok', scope: { accountId, serverId }, todos: [
    { ...parent, title: 'Open the shop', group: true },
    { ...parent, id: 'one', title: 'Send mail', parentId: parent.id, readiness: { ready: true }, version: 3 },
], undoneOrder: [], completedOrder: [] };
const model = buildTriageJob(list, internalTaskRef(parent.id, accountId, accountId))!;
let fixture: PluginUiTestkit | undefined;
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

afterEach(async () => {
    await act(async () => { await fixture?.dispose(); });
    fixture = undefined;
    (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool')).serverScopedRpcSocketPool.resetForTests();
    (await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool')).resetScopedMachineTransportCacheForTests();
    (await import('@/hooks/machine/useMachineEnvPresence')).invalidateMachineEnvPresence({ machineId, serverId });
    await account?.dispose();
    account = undefined;
    await homes.reset();
    resetProfileCatalogSnapshotsForTests();
});

async function mount(placement: 'fixed' | 'chosen' | 'unspecified' | 'profileless', options: Readonly<{
    firstRead?: Promise<void>;
    saveAnswer?: Promise<void>;
    keys?: readonly string[];
    rejectFirstAttachment?: boolean;
}> = {}) {
    previews.length = 0;
    await homes.addHome({ name: 'Shop', serverUrl, serverIdentityId: serverId, accountId });
    const target = { serverId, machineId };
    let profileRevision = 1;
    let profileAnswer = options.firstRead;
    let profileReadStatus = 200;
    let rejectAttachment = options.rejectFirstAttachment ?? false;
    const keys = options.keys ?? ['SHOP_MAIL_KEY'];
    let record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
        definition: { kind: 'inline', profile: { ...createEmptyCustomProfile(), id: profileId, name: 'Shop with mail',
            ...(placement === 'fixed' ? { placement: { fixed: target } } : {}),
            envVarRequirements: keys.map(name => ({ name, kind: 'secret', required: true })) } },
    });
    const transfer = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
        sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [{ kind: 'account_row', id: profileId, revision: 1 }] } } } satisfies ProfileTransferRowReadResponseV1;
    homes.answer(serverId, PROFILE_TRANSFER_ROUTE_V1, { body: transfer });
    homes.answer(serverId, PROFILE_ROWS_ROUTE_V1, {
        select: () => profileReadStatus === 200 ? { respondAfter: profileAnswer, body: {
            status: 'listed', rows: [{ id: profileId, revision: profileRevision, content: { t: 'plain', v: record } }],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: profileRevision, transferControl: transfer,
        } } : { status: profileReadStatus, body: {} },
    });
    homes.answer(serverId, PROFILE_REFERENCE_GUARD_ROUTE_V1, {
        select: () => ({ body: { status: 'ready', revision: profileRevision } }),
    });
    let resourceId: string | null = null;
    let savedRef: string | null = null;
    installSavedSecretCatalogHttpBoundary({ home: homes, serverId, resources: [] });
    homes.answer(serverId, `POST ${savePath}`, { select: data => {
        const input = SharedSavedSecretCreateInputV1Schema.parse(data);
        expect(input).toMatchObject({ displayName: 'SHOP_MAIL_KEY', kind: 'apiKey', accountGrants: [], teamGrants: [], groupGrants: [],
            storedContent: { t: 'plain', v: { value: syntheticValue } } });
        const ref = `happier:shared-secret:v1:${input.resourceId}`;
        resourceId = input.resourceId;
        savedRef = ref;
        installSavedSecretCatalogHttpBoundary({ home: homes, serverId, resources: [{
            resourceId: input.resourceId, encryptionMode: input.encryptionMode, storedContent: input.storedContent, recipientEnvelope: null,
            entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId, name: input.displayName,
                kind: input.kind, revision: 7, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] });
        return { respondAfter: options.saveAnswer, body: { resourceId: input.resourceId, revision: 7 } };
    } });
    homes.answer(serverId, `POST ${PROFILE_RECORDS_ROUTE_V1}`, { select: data => {
        const input = ProfileRowMutationV1Schema.parse(data);
        if (input.content?.t !== 'plain') throw new Error('Expected the Plain Profile row');
        expect(input).toMatchObject({ id: profileId, operation: 'update', expectedRevision: profileRevision,
            content: { v: { secretBindings: { SHOP_MAIL_KEY: savedRef } } },
            savedSecretRevisions: [{ resourceId, expectedRevision: 7 }] });
        if (rejectAttachment) {
            rejectAttachment = false;
            return { status: 409, body: { status: 'conflict', currentRevision: profileRevision } };
        }
        record = input.content.v;
        profileRevision++;
        return { body: { status: 'updated', revision: profileRevision, cursor: profileRevision, referenceGuardRevision: profileRevision } };
    } });
    const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), storageMode: 'plain' });
    const row = createPlainMachineRowFixture({ id: machineId, accountId, machine });
    homes.answer(serverId, '/v1/machines', { body: [row] });
    homes.answer(serverId, '/v1/machines/m1', { body: { machine: row } });
    account = await restoreServerAccountForTest({ serverUrl, serverIdentityId: serverId, accountId, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the connected Account');
    getStorage().getState().applyMachines([machine], false, { sourceServerId: serverId, sourceAccountId: accountId,
        activityUpdates: [{ id: machine.id, active: machine.active, activeAt: machine.activeAt }] });
    const host = createMountedPluginUiPresentationHost(undefined, { automations: {
        accountLifetime: lifetime, target: { kind: 'app' }, isCurrent: lifetime.isCurrent,
    } });
    const fix = appendMissingTriageDefaultActionsV1([]).find(action => action.actionId === 'fix')!;
    const actions = placement === 'profileless' ? [fix, { ...fix, actionId: 'other', profileId }] : [{ ...fix, profileId }];
    const configuredActions = { actions, resolveForExecution: vi.fn() };
    function Page() {
        const words = useTriageJobWords(model);
        const start = useTriageJobStartHere();
        return <>
            <TriageJobLead model={model} isPhase={false} />
            <TriageJobTop model={model} words={words} start={start} onOpen={() => {}} onSeeCanStart={() => {}} renderWho={() => null} />
            {placement === 'chosen' && <button data-testid="choose-test-computer" onClick={() => { void start?.chooseComputer?.(); }}>Choose computer</button>}
        </>;
    }
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'job-key', mountNonce: 'job-key' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: defineUiSurface(() => <TriageJobStartScope model={model} sourceInstanceId="11111111-1111-4111-8111-111111111111"
                canStart configuredActions={configuredActions}><Page /></TriageJobStartScope>),
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({
                sessionStartReadiness: host.useSessionStartReadiness, sessionStartSetupReadiness: host.useSessionStartSetupReadiness,
            }),
            handlers: { selectActionInput: () => ({ kind: 'machineTarget', target, machineDisplayName: 'Shop computer' }) },
        });
    });
    if (placement === 'chosen') {
        await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid=choose-test-computer]')?.click(); });
    }
    return {
        binding: () => savedRef && record.secretBindings.SHOP_MAIL_KEY === savedRef,
        holdRowsUntil: (answer?: Promise<void>) => { profileAnswer = answer; },
        answerRowsWith: (status: number) => { profileReadStatus = status; },
        wake: () => act(async () => {
            // The focused Home publishes affected catalogs after consuming the pushed feed page.
            publishHomeAccountChange(serverId, [resourceId ?? 'other-resource'], {
                changeKinds: ['savedSecretResource'], profileCatalogAffects: true,
            });
        }),
        bodyVersion: record.definition.kind === 'inline' ? record.definition.profile.v : null,
    };
}
const missing = () => document.querySelector('[data-testid="triage-job-missing"]');
const envPreviews = () => previews.filter(request => request.method.endsWith('preview-env'));

it.each(['fixed', 'chosen'] as const)('names the key missing on the %s computer before Start', async placement => {
    await mount(placement);
    await vi.waitFor(() => expect(missing()?.textContent ?? '').toContain('SHOP_MAIL_KEY'));
    expect(envPreviews()).toHaveLength(1);
    expect(envPreviews()[0]?.params).toMatchObject({ presenceOnlyKeys: ['SHOP_MAIL_KEY'] });
});

it.each(['unspecified', 'profileless'] as const)('makes no absence claim without the setup to inspect (%s)', async placement => {
    await mount(placement);
    if (placement === 'unspecified') await vi.waitFor(() => expect(homes.requestsFor(PROFILE_ROWS_ROUTE_V1)).toHaveLength(1));
    expect(missing()).toBeNull();
    expect(envPreviews()).toHaveLength(0);
});

it('keeps the key privately, attaches its reference to the Profile and restores the Start count', async () => {
    const { binding } = await mount('fixed');
    await vi.waitFor(() => expect(missing()?.textContent ?? '').toContain('SHOP_MAIL_KEY'));
    const field = missing()?.querySelector<HTMLInputElement>('input[type="password"]');
    expect(field).toBeDefined();
    if (!field) throw new Error('Expected the secure key field');
    expect(missing()?.textContent ?? '').toContain('Keep it');

    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, syntheticValue);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
        document.querySelector<HTMLElement>('[data-testid="session-start.profile-key.keep"]')?.click();
    });
    await vi.waitFor(() => {
        expect(homes.requestsFor(savePath).filter(({ method }) => method === 'POST')).toHaveLength(1);
        expect(binding()).toBe(true);
        expect(missing()).toBeNull();
        expect(document.querySelector('[data-testid="triage-job-start"]')?.textContent ?? '').toContain('Start 1 Task');
    });
});

const keyInput = (name = 'SHOP_MAIL_KEY') => missing()?.querySelector<HTMLInputElement>(
    `input[type="password"][aria-label="${name}"]`,
);
const keepButton = () => missing()?.querySelector<HTMLElement>('[data-testid="session-start.profile-key.keep"]');
const saveRequests = () => homes.requestsFor(savePath).filter(({ method }) => method === 'POST');
const readRows = () => homes.requestsFor(PROFILE_ROWS_ROUTE_V1).length;
const catalogSnapshot = () => getProfileCatalogSnapshot({ serverId, accountId });
const catalogIsStale = () => catalogSnapshot()?.stale;
const fill = (field: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
});
const pressKeep = () => act(async () => { keepButton()?.click(); });

it('attaches an accepted save when its Home push comes before the create answer', async () => {
    const save = Promise.withResolvers<void>();
    const reload = Promise.withResolvers<void>();
    try {
        const job = await mount('fixed', { saveAnswer: save.promise });
        await vi.waitFor(() => expect(keyInput()).toBeTruthy());
        await fill(keyInput()!, syntheticValue);
        await pressKeep();
        await vi.waitFor(() => expect(saveRequests()).toHaveLength(1));

        const reads = readRows();
        job.holdRowsUntil(reload.promise);
        await job.wake();
        await vi.waitFor(() => expect(readRows()).toBeGreaterThan(reads));
        expect(catalogIsStale()).toBe(true);
        await act(async () => { save.resolve(); });
        job.holdRowsUntil();
        await act(async () => { reload.resolve(); });
        await vi.waitFor(() => expect(job.binding()).toBe(true), { timeout: 2500 });
        expect(saveRequests()).toHaveLength(1);
    } finally {
        save.resolve();
        reload.resolve();
    }
});

it('keeps the failed attachment and retries its saved reference after a catalog reread', async () => {
    const reload = Promise.withResolvers<void>();
    try {
        const job = await mount('fixed', { rejectFirstAttachment: true });
        await vi.waitFor(() => expect(keyInput()).toBeTruthy());
        await fill(keyInput()!, syntheticValue);
        await pressKeep();
        await vi.waitFor(() => expect(keepButton()?.textContent).toContain('Retry'));
        expect(job.binding()).toBe(false);

        const reads = readRows();
        job.holdRowsUntil(reload.promise);
        await job.wake();
        await vi.waitFor(() => expect(readRows()).toBeGreaterThan(reads));
        job.holdRowsUntil();
        await act(async () => { reload.resolve(); });
        await vi.waitFor(() => expect(catalogIsStale()).toBe(false));
        expect(keepButton()?.textContent).toContain('Retry');
        await pressKeep();
        await vi.waitFor(() => expect(job.binding()).toBe(true), { timeout: 2500 });
        expect(saveRequests()).toHaveLength(1);
    } finally {
        reload.resolve();
    }
});

it('keeps a failed attachment and Retry through a 503 and the next successful read', async () => {
    const job = await mount('fixed', { rejectFirstAttachment: true });
    await vi.waitFor(() => expect(keyInput()).toBeTruthy());
    await fill(keyInput()!, syntheticValue);
    await pressKeep();
    await vi.waitFor(() => expect(keepButton()?.textContent ?? '').toContain('Retry'));
    const retry = keepButton();
    const error = missing()?.querySelector('[aria-live="polite"]')?.textContent;
    expect(error).toBeTruthy();
    expect(job.binding()).toBe(false);

    job.answerRowsWith(503);
    await job.wake();
    await vi.waitFor(() => expect(catalogSnapshot()?.catalog).toMatchObject({ status: 'unavailable', reason: 'unreachable' }));
    expect(keepButton()).toBe(retry);
    expect(missing()?.querySelector('[aria-live="polite"]')?.textContent).toBe(error);

    job.answerRowsWith(200);
    await job.wake();
    await vi.waitFor(() => expect(catalogIsStale()).toBe(false));
    expect(keepButton()?.textContent ?? '').toContain('Retry');
    await pressKeep();
    await vi.waitFor(() => expect(job.binding()).toBe(true));
    expect(saveRequests()).toHaveLength(1);
});

it('attaches an accepted save whose answer arrives after a 503 reread', async () => {
    const save = Promise.withResolvers<void>();
    try {
        const job = await mount('fixed', { saveAnswer: save.promise });
        await vi.waitFor(() => expect(keyInput()).toBeTruthy());
        await fill(keyInput()!, syntheticValue);
        await pressKeep();
        await vi.waitFor(() => expect(saveRequests()).toHaveLength(1));

        job.answerRowsWith(503);
        await job.wake();
        await vi.waitFor(() => expect(catalogSnapshot()?.catalog).toMatchObject({ status: 'unavailable', reason: 'unreachable' }));
        expect(keyInput()?.value).toBe(syntheticValue);
        // Connectivity returns for the attachment's own read, without waking the catalog first.
        job.answerRowsWith(200);
        await act(async () => { save.resolve(); });
        await vi.waitFor(() => expect(job.binding()).toBe(true));
        expect(saveRequests()).toHaveLength(1);
    } finally {
        save.resolve();
    }
});

it.each([[401, 'unauthorized'], [403, 'forbidden']] as const)(
    'drops the key field and its draft when the reread refuses access (%s)', async (status, reason) => {
        const job = await mount('fixed');
        await vi.waitFor(() => expect(keyInput()).toBeTruthy());
        await fill(keyInput()!, syntheticValue);

        job.answerRowsWith(status);
        await job.wake();
        await vi.waitFor(() => expect(catalogSnapshot()?.catalog).toMatchObject({ status: 'unavailable', reason }));
        expect(missing()).toBeNull();

        job.answerRowsWith(200);
        await job.wake();
        await vi.waitFor(() => expect(keyInput()?.value).toBe(''));
        expect(saveRequests()).toHaveLength(0);
    },
);

it('keeps the second key draft while saving and attaching the first', async () => {
    const second = 'SHOP_NEWS_KEY';
    const value = 'fixture-value-for-news';
    const save = Promise.withResolvers<void>();
    try {
        const job = await mount('fixed', { keys: ['SHOP_MAIL_KEY', second], saveAnswer: save.promise });
        await vi.waitFor(() => expect(keyInput(second)).toBeTruthy());
        await fill(keyInput(second)!, value);
        await fill(keyInput()!, syntheticValue);
        await pressKeep();
        await vi.waitFor(() => expect(saveRequests()).toHaveLength(1));
        const reads = readRows();
        await job.wake();
        await vi.waitFor(() => expect(readRows()).toBeGreaterThan(reads));
        await vi.waitFor(() => expect(catalogIsStale()).toBe(false));
        expect(keyInput(second)?.value).toBe(value);

        await act(async () => { save.resolve(); });
        await vi.waitFor(() => expect(job.binding()).toBe(true));
        await vi.waitFor(() => {
            expect(keyInput()).toBeFalsy();
            expect(keyInput(second)?.value).toBe(value);
        });
        expect(saveRequests()).toHaveLength(1);
    } finally {
        save.resolve();
    }
});

it('names the fixed-machine inline v3 key even while successive first reads are overtaken', async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const third = Promise.withResolvers<void>();
    try {
        const job = await mount('fixed', { firstRead: first.promise });
        expect(job.bodyVersion).toBe(3);
        await vi.waitFor(() => expect(readRows()).toBe(1));
        expect(missing()).toBeNull();
        job.holdRowsUntil(second.promise);
        await job.wake();
        await act(async () => { first.resolve(); });
        await vi.waitFor(() => expect(readRows()).toBe(2));
        job.holdRowsUntil(third.promise);
        await job.wake();
        await act(async () => { second.resolve(); });
        await vi.waitFor(() => expect(readRows()).toBe(3));
        expect(catalogIsStale()).toBe(true);
        await vi.waitFor(() => expect(missing()?.textContent ?? '').toContain('SHOP_MAIL_KEY'), { timeout: 2500 });
        expect(envPreviews()[0]?.params).toMatchObject({ presenceOnlyKeys: ['SHOP_MAIL_KEY'] });
        expect(keyInput()).toBeFalsy();
        job.holdRowsUntil();
        await act(async () => { third.resolve(); });
        await vi.waitFor(() => expect(keyInput()).toBeTruthy());
    } finally {
        first.resolve();
        second.resolve();
        third.resolve();
    }
});
