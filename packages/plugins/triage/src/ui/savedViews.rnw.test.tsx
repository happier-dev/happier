// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { createPluginClientTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginClientTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 } from '@happier-dev/plugin-sdk/ui';
import { createPluginActionPresentUserGate } from '@happier-dev/protocol';
import {
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
    TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
    TriageConfiguredSourceInstanceV1Schema,
    type TriageConfiguredSourceInstanceV1,
    type TriageScanResultV1,
} from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it } from 'vitest';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { activate as activateMountedActions } from '../actions/mountedUi.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, TriageMountedUiInputV1Schema, TriageMountedUiResultV1Schema } from '../actions/mountedUiProtocol.js';

import {
    listTriageEntries,
    type TriageAdmittedOperationExecutorV1,
    type TriageAdmittedSourceV1,
} from '../actions/listEntries.js';
import { TriageListEntriesInputV1Schema } from '../actions/listEntriesProtocol.js';
import { administerTriageSavedView, readTriageSavedViewsForSurface } from '../actions/savedViews.js';
import {
    TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1,
    TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1,
    TriageAdministerSavedViewInputV1Schema,
    TriageReadSavedViewsInputV1Schema,
} from '../actions/savedViewsProtocol.js';
import { listTriagePinnedEntries } from '../actions/userMarks.js';
import {
    TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
    TriageListPinnedEntriesInputV1Schema,
} from '../actions/userMarksProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import type { CorpusSourceInstanceRowV1 } from '../corpus/collections/rows.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import {
    testkitLocator,
    testkitSnapshot,
    testkitViewer,
} from '../corpus/testkit/observations.test-support.js';
import { TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1 } from '../settings/savedViews.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { parseTriageRouteSubPathV1 } from './navigation/location.js';
import { refreshTriageListWindow } from './window/mountedWindow.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';
import { renderSurface as renderShellSurface } from './surface.js';
import { filterFacetOption, filterMenuItem } from './shell/toolbarMenus.test-support.js';

/**
 * The saved-view lens a reader can actually reach.
 *
 * `core/CORPUS.md` §6.3 makes `triage.savedViews` durable user policy and
 * `core/SURFACE.md` §6.5 makes selection a device-local page-location change.
 * These cases fail whenever the
 * saved set has no consumer, when selecting applies only part of a view, when
 * an ordinary lens edit silently rewrites the saved view, or when a route lens
 * touches Account KV at all.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = Object.freeze({ pluginId: 'happier.example.source', localId: 'example-forge' });
const INSTANCE = '11111111-1111-4111-8111-111111111111';
const SCOPE = 'example/repository';
const VIEW_ID = '0000000a-0000-4000-8000-00000000000a';
const VIEW_LABEL = 'Needs my review';
const VIEW_QUERY = 'normalizer';
const SELECTED_VIEW_LOCATION = `sv,${VIEW_ID}/o,smart/sp,activity/fst,done/q,${VIEW_QUERY}`;

function configuredInstance(): TriageConfiguredSourceInstanceV1 {
    return TriageConfiguredSourceInstanceV1Schema.parse({
        v: 1,
        instance: { source: SOURCE, sourceInstanceId: INSTANCE },
        binding: {
            purpose: 'triage-source',
            account: { service: { pluginId: SOURCE.pluginId, localId: 'accounts' }, accountId: 'account-1' },
        },
        localInstanceKey: SCOPE,
        configuration: { v: 1, token: 'routing-token' },
        locator: { v: 1, displayLabel: SCOPE },
    });
}

function instanceRow(): CorpusSourceInstanceRowV1 {
    return {
        instanceTag: `a${'0'.repeat(42)}`,
        sourceQualifiedId: `${SOURCE.pluginId}/${SOURCE.localId}`,
        lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
        configuredAtMs: 1,
        configured: configuredInstance(),
    };
}

/** One stored view: Done only, Smart order, and the non-default Smart ladder. */
function storedSetting(selectedViewId: string | null) {
    return {
        v: 1,
        views: [{
            viewId: VIEW_ID,
            label: VIEW_LABEL,
            query: VIEW_QUERY,
            filters: { sources: [], types: [], scopes: [], states: ['done'], attention: [] },
            order: 'smart',
            smartPolicy: { v: 1, precedence: ['activity', 'attention'] },
        }],
        selectedViewId,
    };
}

function createHarness(
    selectedViewId: string | null,
    gateViewsRead?: Promise<void>,
    viewsReadUnavailable = false,
) {
    const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'e2ee' });
    control.sourceInstances.seed(toCorpusStoredValue(instanceRow()));
    const accountKv = createTestkitAccountKv();
    accountKv.seed(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, storedSetting(selectedViewId));

    const admitted = [{
        contributor: {
            pluginId: SOURCE.pluginId,
            contributionId: SOURCE.localId,
            occurrenceId: 'generation-1',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' },
        },
        protocol: {
            id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
            version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
        },
        descriptor: {
            v: 1,
            purpose: 'triage-source',
            displayName: 'Example forge',
            kinds: [{ id: 'pull-request', workflowSubject: 'pullRequest', displayName: 'Pull request' }],
        },
        operations: { listInstances: {}, scan: { role: 'scan' }, get: {} },
        surfaces: { detail: {} },
    } as unknown as TriageAdmittedSourceV1];

    const executeScan: TriageAdmittedOperationExecutorV1 = async () => ({
        kind: 'complete',
        observations: [{
            kind: 'present',
            localRef: { kindId: 'pull-request', collisionScope: SCOPE, entryId: '17' },
            locator: testkitLocator(),
            snapshot: testkitSnapshot({ title: 'Replace the duplicated normalizer' }),
            viewer: testkitViewer(),
            sourceUpdatedAtMs: 3_000,
        }],
        evidence: { kind: 'walkFinished' },
    } satisfies TriageScanResultV1);

    let minted = 0;
    let failNextWrite = false;
    const viewDeps = {
        catalog: accountKv.catalog(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1),
        mintViewId: () => {
            minted += 1;
            return `0000000b-0000-4000-8000-${String(minted).padStart(12, '0')}`;
        },
    };

    async function executeAction(request: Readonly<{ action: unknown; input: unknown }>) {
        const action = String(request.action);
        if (action === TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1) {
            if (viewsReadUnavailable) {
                throw new Error('account temporarily unavailable');
            }
            // An Account read is a round trip; a test that always answers it
            // within the same tick cannot see what the reader did while it was
            // in flight.
            if (gateViewsRead !== undefined) await gateViewsRead;
            return await readTriageSavedViewsForSurface(
                TriageReadSavedViewsInputV1Schema.parse(request.input),
                viewDeps,
            );
        }
        if (action === TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1) {
            if (failNextWrite) {
                failNextWrite = false;
                throw new PluginError({ code: 'account_storage_failed', message: 'Account write unavailable', retryable: true });
            }
            return await administerTriageSavedView(
                TriageAdministerSavedViewInputV1Schema.parse(request.input),
                viewDeps,
            );
        }
        if (action === TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1) {
            return await listTriagePinnedEntries(
                TriageListPinnedEntriesInputV1Schema.parse(request.input),
                { collections, nowMs: () => 2_000 },
            );
        }
        return await listTriageEntries(TriageListEntriesInputV1Schema.parse(request.input), {
            sourceInstances: collections.sourceInstances,
            readSourceSnapshot: async () => ({ contributions: admitted }),
            executeScan,
            nowMs: () => Date.now(),
        });
    }

    return {
        executeAction,
        accountKv,
        dataClient: {
            accountKv: accountKv.kv,
            collection: ({ id }) => {
                const collection = id === 'source-instances' ? collections.sourceInstances
                    : id === 'session-links' ? collections.sessionLinks
                    : id === 'user-marks' ? collections.userMarks : null;
                if (collection === null) throw new Error(`Unexpected collection: ${id}`);
                return collection as ReturnType<PluginUiDataClient['collection']>;
            },
            openCollectionQuery: async () => { throw new Error('No query fixture'); },
            watchAccountData: async () => ({ dispose() {} }),
        } satisfies PluginUiDataClient,
        enableViewsRead: () => { viewsReadUnavailable = false; },
        failNextWrite: () => { failNextWrite = true; },
    };
}

const mounted: PluginUiTestkit[] = [];
const clients: PluginClientTestkit[] = [];

async function mountShell(options: Readonly<{
    subPath?: string;
    selectedViewId?: string | null;
    gateViewsRead?: Promise<void>;
    viewsReadUnavailable?: boolean;
    rejectRoute?: boolean | ((subPath: string) => boolean | Promise<boolean>);
    savedViewApprovalRequired?: boolean;
    directAccountRead?: boolean;
    canReachSourceMachine?: () => boolean;
}> = {}): Promise<Readonly<{
    shell: PluginUiTestkit;
    locations: readonly string[];
    accountKv: ReturnType<typeof createTestkitAccountKv>;
    enableViewsRead: () => void;
    failNextWrite: () => void;
    notifications: readonly string[];
    selectFromAgent: (viewId: string | null) => Promise<unknown>;
    intentPromptCount: () => number;
}>> {
    const harness = createHarness(
        options.selectedViewId ?? null,
        options.gateViewsRead,
        options.viewsReadUnavailable,
    );
    const ephemeralSharedScope = createTriageEphemeralSharedScopeFixture();
    const locations: string[] = [];
    const notifications: string[] = [];
    let intentPrompts = 0;
    // Substitute the host boundary while keeping its shared approval policy real.
    const admitSavedView = async (input: unknown) => {
        const action = PLUGIN_MANIFEST.contributes.actions.find((entry) => entry.id === TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1);
        if (!action) throw new Error('Saved-view Action must be declared');
        const gate = createPluginActionPresentUserGate({
            resolve: () => ({ status: 'resolved', action, policy: {
                qualifiedId: `${PLUGIN_MANIFEST.id}/${action.id}`, occurrenceId: 'saved-view-occurrence',
                dangerLevel: action.dangerLevel, confirmation: action.confirmation, confirmationWhen: action.confirmationWhen,
                scopes: action.scopes, surfaces: action.surfaces,
                ...(options.savedViewApprovalRequired === true ? { approvalRequiredByActionSettings: true } : {}),
                authorization: { generation: { targetGeneration: '1', desiredGeneration: '1', appliedGeneration: '1' },
                    resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
            } }),
            requestCurrentIntent: async ({ fingerprint }) => {
                intentPrompts += 1;
                return { status: 'approved', fingerprint };
            },
        });
        return (await gate.admit({ input, surface: 'ui', invocationSurface: 'ui', invocationAuthority: 'present_user' })).status === 'admitted';
    };
    const declaration = PLUGIN_MANIFEST.contributes.actions.find((action) => action.id === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1);
    if (declaration?.execution.target !== 'client') throw new Error('Missing mounted UI Action');
    const target = { ...declaration.execution.client, platform: 'web' as const };
    const client = await createPluginClientTestkit({ manifest: PLUGIN_MANIFEST, target, activate: activateMountedActions });
    clients.push(client);
    const handler = client.registration('actions', declaration.id);
    if (!handler) throw new Error('Mounted UI Action was not registered');
    let mountId: string | undefined;
    let fixture!: PluginUiTestkit;
    const invokeMounted = async (input: unknown, invocationSurface: 'ui' | 'agent') => {
        const parsed = TriageMountedUiInputV1Schema.parse(input);
        mountId = parsed.mountId;
        return TriageMountedUiResultV1Schema.parse(await handler(parsed, {
            plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
            contribution: { id: declaration.id, qualifiedId: `${PLUGIN_MANIFEST.id}/actions/${declaration.id}` },
            invocationSurface, signal: new AbortController().signal,
            ui: fixture.context.hostApi, ephemeralSharedScope,
        }));
    };
    const adapter = createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope, overlays: true });
    await act(async () => {
        fixture = await createPluginUiTestkit({
            identity: { instanceId: 'fixture-instance-189', mountNonce: 'fixture-mount-189' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surface: renderShellSurface,
            surfaceContext: createSurfaceContextFixture(),
            adapter: options.directAccountRead ? {
                mount: async (mountInput) => await adapter.mount({
                    ...mountInput,
                    surface: (context) => cloneElement(
                        renderShellSurface(context) as ReactElement<{ dataClient?: PluginUiDataClient }>,
                        { dataClient: harness.dataClient },
                    ),
                }),
            } : adapter,
            ...(options.subPath === undefined ? {} : { subPath: options.subPath }),
            handlers: {
                publishCurrentUiContext: () => undefined,
                notify: ({ message }) => { notifications.push(message); },
                executeAction: async ({ action, input }) => {
                    if (action === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) return await invokeMounted(input, 'ui');
                    if (action === TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1) {
                        if (!await admitSavedView(input)) throw new Error('Saved-view Action was not admitted');
                        if (options.canReachSourceMachine?.() === false) {
                            // Model the unreachable Machine at the host transport boundary. The installed declaration
                            // determines whether the browser can run the Account Action directly.
                            const write = PLUGIN_MANIFEST.contributes.actions.find((entry) => entry.id === action);
                            if (write?.execution.target !== 'account' || write.execution.invokingUi !== true) {
                                throw new PluginError({ code: 'target_unavailable', retryable: false });
                            }
                        }
                    }
                    return await harness.executeAction({ action, input });
                },
                replacePageLocation: async ({ subPath: written }) => {
                    if (options.rejectRoute === true || (typeof options.rejectRoute === 'function' && await options.rejectRoute(written))) {
                        throw new Error('host rejected replacement');
                    }
                    locations.push(written);
                    return written;
                },
            },
        });
    });
    mounted.push(fixture);
    await act(async () => {
        await refreshTriageListWindow('view', fixture.context.hostApi, ephemeralSharedScope);
    });
    // Let the saved-view read settle before anything is asserted about it.
    await act(async () => { await Promise.resolve(); });
    return {
        shell: fixture,
        locations,
        accountKv: harness.accountKv,
        enableViewsRead: harness.enableViewsRead,
        failNextWrite: harness.failNextWrite,
        notifications,
        intentPromptCount: () => intentPrompts,
        selectFromAgent: async (viewId) => {
            if (mountId === undefined) throw new Error('Select a view from the filter menu first to obtain its mounted address');
            return await invokeMounted({ mountId, operation: { kind: 'selectSavedView', viewId } }, 'agent');
        },
    };
}

function storedValue(accountKv: ReturnType<typeof createTestkitAccountKv>) {
    return accountKv.read(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1) as {
        views: readonly {
            viewId: string;
            label: string;
            query: string;
            filters: { states: readonly string[] };
        }[];
        selectedViewId: string | null;
    };
}

/** Exercise RNW's real text-input event boundary; the semantic testkit exposes presses only. */
async function editViewName(value: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="View name"]');
    if (input === null) throw new Error('View name input is missing');
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

/** The Account notice owns this retry; linked-Session activity has an independent one. */
function accountRetryButton(): HTMLElement {
    const notice = Array.from(document.querySelectorAll<HTMLElement>('[role="status"]')).find(
        (candidate) => candidate.textContent ===
            'Happier cannot reach your account right now, so saved views cannot be changed.',
    );
    if (notice?.parentElement === undefined || notice.parentElement === null) {
        throw new Error('The saved-views Account notice is missing.');
    }
    const buttons = Array.from(notice.parentElement.querySelectorAll<HTMLElement>('[role="button"], button'))
        .filter((button) => (button.getAttribute('aria-label') ?? button.textContent) === 'Retry');
    if (buttons.length !== 1) throw new Error('The Account notice must have exactly one Retry button.');
    return buttons[0]!;
}

afterEach(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    for (const client of clients.splice(0)) await client.dispose();
});

describe('the PRs & Issues saved-view lens', () => {
    // SIMPLIFY-CHALLENGE-1106 #5/M1: a reversible in-app press is the default intent.
    it.each([false, true])('saves and selects the exact mounted lens with explicit Ask=%s', async (savedViewApprovalRequired) => {
        const { shell, accountKv, intentPromptCount, locations } = await mountShell({
            savedViewApprovalRequired,
            directAccountRead: true,
        });
        await act(async () => { await shell.press(await filterFacetOption(shell, 'State', { name: 'Open' })); });
        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Save current filters as a view…' })); });
        await editViewName('My direct saved view');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        const saved = storedValue(accountKv).views.find((view) => view.label === 'My direct saved view');
        expect(saved).toMatchObject({ filters: { states: ['open'] } });
        expect(parseTriageRouteSubPathV1(locations.at(-1))).toMatchObject({ selectedViewId: saved?.viewId });
        expect(intentPromptCount()).toBe(savedViewApprovalRequired ? 1 : 0);
    });

    it('creates, renames, updates and deletes a saved view after the source Machine stops', async () => {
        let machineReachable = true;
        const { shell, accountKv } = await mountShell({ directAccountRead: true, canReachSourceMachine: () => machineReachable });
        await act(async () => { await shell.press(await filterFacetOption(shell, 'State', { name: 'Open' })); });
        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Save current filters as a view…' })); });
        await editViewName('My Account view');
        machineReachable = false;
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        const saved = storedValue(accountKv).views.find((view) => view.label === 'My Account view');
        expect(saved).toMatchObject({ filters: { states: ['open'] } });
        expect(await shell.queryByRole('textbox', { name: 'View name' })).toBeUndefined();

        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Rename' })); });
        await editViewName('Renamed while offline');
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        expect(storedValue(accountKv).views.find((view) => view.viewId === saved?.viewId)?.label).toBe('Renamed while offline');

        await act(async () => { await shell.press(await filterFacetOption(shell, 'State', { name: 'Done' })); });
        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Update this view' })); });
        expect(storedValue(accountKv).views.find((view) => view.viewId === saved?.viewId)?.filters.states.slice().sort()).toEqual(['done', 'open']);

        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Delete' })); });
        expect(storedValue(accountKv).views.map((view) => view.viewId)).toEqual([VIEW_ID]);
    });

    it.each(['create', 'rename'] as const)('retains the exact %s name after a conflict and retries it', async (kind) => {
        const { shell, accountKv } = await mountShell({ subPath: SELECTED_VIEW_LOCATION });
        await act(async () => {
            await shell.press(await filterMenuItem(shell, 'menuitem', {
                name: kind === 'create' ? 'Save current filters as a view…' : 'Rename',
            }));
        });
        const label = 'My exact naming draft';
        await editViewName(label);
        accountKv.seed(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, {
            ...storedSetting(VIEW_ID),
            views: [{ ...storedSetting(VIEW_ID).views[0], label: 'Renamed elsewhere' }],
        });
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        expect((await shell.getByRole('textbox', { name: 'View name' })).value).toBe(label);
        expect(storedValue(accountKv).views.some((view) => view.label === label)).toBe(false);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        expect(storedValue(accountKv).views.some((view) => view.label === label)).toBe(true);
        expect(await shell.queryByRole('textbox', { name: 'View name' })).toBeUndefined();
    });

    it('reports a failed write and preserves the create draft for retry', async () => {
        const { shell, accountKv, failNextWrite, notifications } = await mountShell();
        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Save current filters as a view…' })); });
        await editViewName('Retry this name');
        const priorNotificationCount = notifications.length;
        failNextWrite();
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        expect((await shell.getByRole('textbox', { name: 'View name' })).value).toBe('Retry this name');
        expect(notifications.slice(priorNotificationCount)).toEqual([expect.stringContaining('account_storage_failed')]);
        expect(storedValue(accountKv).views.some((view) => view.label === 'Retry this name')).toBe(false);
        await act(async () => { await shell.press(await shell.getByRole('button', { name: 'Save view' })); });
        expect(storedValue(accountKv).views.some((view) => view.label === 'Retry this name')).toBe(true);
    });
    it('offers an explicit retry when the Account read is transiently unavailable', async () => {
        const { shell, enableViewsRead } = await mountShell({ viewsReadUnavailable: true });

        await expect(shell.getByText(
            'Happier cannot reach your account right now, so saved views cannot be changed.',
        )).resolves.toBeTruthy();
        expect(accountRetryButton()).toBeDefined();

        enableViewsRead();
        await act(async () => {
            accountRetryButton().click();
        });
        for (let settle = 0; settle < 3; settle += 1) {
            await act(async () => { await Promise.resolve(); });
        }

        await expect(filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL })).resolves.toBeTruthy();
        await expect(shell.queryByText(
            'Happier cannot reach your account right now, so saved views cannot be changed.',
        )).resolves.toBeUndefined();
    });

    it('replaces a settled search when applying a view with the previous query', async () => {
        const { shell, locations } = await mountShell({ subPath: `q,${VIEW_QUERY}` });
        const input = document.querySelector<HTMLInputElement>('input');
        if (input === null) throw new Error('Search input is missing');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'unmatched');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(locations.at(-1)).toContain('q,unmatched');
        await act(async () => {
            await shell.press(await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL }));
        });
        expect(locations.at(-1)).toContain(`q,${VIEW_QUERY}`);
        expect((await shell.getByRole('textbox')).value).toBe(VIEW_QUERY);
    });

    it('keeps a search in its field when it is too long to apply', async () => {
        const { shell, locations } = await mountShell({ subPath: `q,${VIEW_QUERY}` });
        const input = document.querySelector<HTMLInputElement>('input');
        if (input === null) throw new Error('Search input is missing');
        const settled = locations.at(-1);
        const pasted = 'x'.repeat(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 + 1);
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, pasted);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect((await shell.getByRole('textbox')).value).toBe(pasted);
        expect(locations.at(-1)).toBe(settled);
    });

    it('keeps a refused search entered while a saved view is settling', async () => {
        const savedViewWrite = Promise.withResolvers<void>();
        const savedViewReply = Promise.withResolvers<boolean>();
        const { shell, locations } = await mountShell({
            subPath: 'q,current',
            rejectRoute: subPath => {
                if (!subPath.includes(VIEW_ID)) return false;
                savedViewWrite.resolve();
                return savedViewReply.promise;
            },
        });
        const item = await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL });
        try {
            await act(async () => { await shell.press(item); });
            await savedViewWrite.promise;
            const input = document.querySelector<HTMLInputElement>('input');
            if (input === null) throw new Error('Search input is missing');
            const pasted = 'x'.repeat(PLUGIN_UI_SUB_PATH_MAX_UTF8_BYTES_V1 + 1);
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, pasted);
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect((await shell.getByRole('textbox')).value).toBe(pasted);

            await act(async () => { savedViewReply.resolve(false); });
            expect(locations.at(-1)).toContain(VIEW_ID);
            expect((await shell.getByRole('textbox')).value).toBe(pasted);
        } finally {
            savedViewReply.resolve(false);
        }
    });

    it('keeps typed search text when the host refuses the route', async () => {
        let rejectSearch = true;
        const { shell } = await mountShell({ subPath: `q,${VIEW_QUERY}`, rejectRoute: () => rejectSearch });
        const input = document.querySelector<HTMLInputElement>('input');
        if (input === null) throw new Error('Search input is missing');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'edited search');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await expect(shell.getByText('This page could not be updated')).resolves.toBeDefined();
        expect((await shell.getByRole('textbox')).value).toBe('edited search');
        rejectSearch = false;
        await act(async () => {
            await shell.press(await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL }));
        });
        expect((await shell.getByRole('textbox')).value).toBe(VIEW_QUERY);
    });

    it('keeps the latest typed text when queued search changes are refused', async () => {
        const firstRefusal = Promise.withResolvers<boolean>();
        const firstWrite = Promise.withResolvers<void>();
        const { shell } = await mountShell({
            subPath: `q,${VIEW_QUERY}`,
            rejectRoute: subPath => {
                if (subPath.includes('first-search')) {
                    firstWrite.resolve();
                    return firstRefusal.promise;
                }
                return subPath.includes('next-search');
            },
        });
        const input = document.querySelector<HTMLInputElement>('input');
        if (input === null) throw new Error('Search input is missing');
        const type = (value: string) => act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        try {
            await type('first-search');
            await firstWrite.promise;
            await type('next-search');
            await act(async () => { firstRefusal.resolve(true); });
            await expect(shell.getByText('This page could not be updated')).resolves.toBeDefined();
            expect((await shell.getByRole('textbox')).value).toBe('next-search');
        } finally {
            firstRefusal.resolve(true);
        }
    });

    it('applies a selected view’s query, facets, order and Smart policy together', async () => {
        const { shell, locations, accountKv } = await mountShell();

        const option = await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL });
        await act(async () => { await shell.press(option); });

        // All four halves of the stored lens reach the one reducer, so the
        // shareable location names exactly the view the reader chose. A
        // selection that carried only the facets would look right on screen and
        // rank the rows by the wrong ladder.
        const written = locations[locations.length - 1] ?? '';
        expect(written).toContain(`sv,${VIEW_ID}`);
        expect(written).toContain('o,smart');
        expect(written).toContain('sp,activity');
        expect(written).toContain('fst,done');
        expect(written).toContain(`q,${VIEW_QUERY}`);
        expect((await shell.getByRole('textbox')).value).toBe(VIEW_QUERY);
        expect(accountKv.setCallCount()).toBe(0);
        await expect(filterFacetOption(shell, 'State', {
            name: 'Done',
            state: { checked: true },
        })).resolves.toBeTruthy();
    });

    it('retains the prior device selection when the host refuses the route', async () => {
        const { shell, accountKv, locations } = await mountShell({ rejectRoute: true });

        await act(async () => {
            await shell.press(await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL }));
        });
        for (let settle = 0; settle < 3; settle += 1) {
            await act(async () => { await Promise.resolve(); });
        }

        expect(locations).toEqual([]);
        expect(accountKv.setCallCount()).toBe(0);
        expect(storedValue(accountKv).selectedViewId).toBeNull();
        expect((await shell.getByRole('textbox')).value).toBe('');
        await expect(filterFacetOption(shell, 'State', {
            name: 'Done',
            state: { checked: false },
        })).resolves.toBeTruthy();
    });

    it('shares UI and agent selection through the registered Action and restores the settled device location', async () => {
        const { shell, locations, accountKv, selectFromAgent } = await mountShell();
        await act(async () => { await shell.press(await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL })); });
        expect((await shell.getByRole('textbox')).value).toBe(VIEW_QUERY);
        await act(async () => { expect(await selectFromAgent(null)).toEqual({ status: 'applied' }); });
        await expect(filterMenuItem(shell, 'menuitemradio', { name: 'No saved view', state: { checked: true } })).resolves.toBeTruthy();
        await act(async () => { expect(await selectFromAgent(VIEW_ID)).toEqual({ status: 'applied' }); });
        await act(async () => { expect(await selectFromAgent('unknown')).toEqual({ status: 'unavailable' }); });
        expect(accountKv.setCallCount()).toBe(0);
        const subPath = locations[locations.length - 1];
        expect(subPath).toContain(`sv,${VIEW_ID}`);
        await act(async () => { await shell.dispose(); });
        mounted.splice(mounted.indexOf(shell), 1);
        const restarted = await mountShell({ subPath });
        expect((await restarted.shell.getByRole('textbox')).value).toBe(VIEW_QUERY);
        await expect(filterMenuItem(restarted.shell, 'menuitemradio', { name: VIEW_LABEL, state: { checked: true } })).resolves.toBeTruthy();
        expect(restarted.accountKv.setCallCount()).toBe(0);
    });

    it('marks the lens modified after an edit without writing the saved view', async () => {
        const { shell, accountKv } = await mountShell();

        const option = await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL });
        await act(async () => { await shell.press(option); });
        const writesAfterSelect = accountKv.setCallCount();

        const openFacet = await filterFacetOption(shell, 'State', { name: 'Open' });
        await act(async () => { await shell.press(openFacet); });

        // The reader is looking at something the saved view does not describe,
        // and they are told so — but nothing durable moved. An implementation
        // that saved on every edit would silently overwrite the lens they
        // started from. The token line ends in "Save as view" while the filters differ from the applied view.
        await expect(shell.getByRole('button', { name: 'Save as view' })).resolves.toBeTruthy();
        expect(accountKv.setCallCount()).toBe(writesAfterSelect);
        expect(storedValue(accountKv).views[0]?.filters.states).toEqual(['done']);
    });

    it('writes the edited lens at the current revision on an explicit mounted Update', async () => {
        const { shell, accountKv } = await mountShell({ directAccountRead: true });

        const option = await filterMenuItem(shell, 'menuitemradio', { name: VIEW_LABEL });
        await act(async () => { await shell.press(option); });
        const openFacet = await filterFacetOption(shell, 'State', { name: 'Open' });
        await act(async () => { await shell.press(openFacet); });

        const update = await filterMenuItem(shell, 'menuitem', { name: 'Update this view' });
        expect(accountKv.setCallCount()).toBe(0);
        await act(async () => { await shell.press(update); });
        await act(async () => { await Promise.resolve(); });

        expect(accountKv.setCallCount()).toBe(1);
        expect([...(storedValue(accountKv).views[0]?.filters.states ?? [])].sort())
            .toEqual(['done', 'open']);
        // The label is the reader's, not the lens's: Update saves what they are
        // looking at under the name they already gave it.
        expect(storedValue(accountKv).views[0]?.label).toBe(VIEW_LABEL);
    });

    it('refuses a stale full-view update, re-reads, and shows the conflict', async () => {
        const { shell, accountKv } = await mountShell({ subPath: SELECTED_VIEW_LOCATION });
        const openFacet = await filterFacetOption(shell, 'State', { name: 'Open' });
        await act(async () => { await shell.press(openFacet); });

        // Another device renames the view after this mount read it. The local
        // Update still carries the old full draft, including the old label.
        accountKv.seed(TRIAGE_SAVED_VIEWS_ACCOUNT_KV_KEY_V1, {
            ...storedSetting(VIEW_ID),
            views: [{ ...storedSetting(VIEW_ID).views[0], label: 'Renamed elsewhere' }],
        });

        await act(async () => {
            await shell.press(await filterMenuItem(shell, 'menuitem', { name: 'Update this view' }));
        });
        for (let settle = 0; settle < 3; settle += 1) {
            await act(async () => { await Promise.resolve(); });
        }

        await expect(shell.getByText(
            'Your saved views changed somewhere else, so nothing was changed here. Try again.',
        )).resolves.toBeTruthy();
        expect(storedValue(accountKv).views[0]).toMatchObject({
            label: 'Renamed elsewhere',
            filters: { states: ['done'] },
        });
        await expect(filterMenuItem(shell, 'menuitemradio', { name: 'Renamed elsewhere' })).resolves.toBeTruthy();
    });

    it('clears only the selected view id when the view is deleted', async () => {
        const { shell, accountKv, locations } = await mountShell({ subPath: SELECTED_VIEW_LOCATION });
        const openFacet = await filterFacetOption(shell, 'State', { name: 'Open' });
        await act(async () => { await shell.press(openFacet); });
        const editedLens = parseTriageRouteSubPathV1(locations.at(-1));
        expect(editedLens).toMatchObject({
            selectedViewId: VIEW_ID,
            query: VIEW_QUERY,
            filters: { states: ['done', 'open'] },
        });

        const remove = await filterMenuItem(shell, 'menuitem', { name: 'Delete' });
        await act(async () => { await shell.press(remove); });
        await act(async () => { await Promise.resolve(); });

        expect(storedValue(accountKv).views).toEqual([]);
        expect(storedValue(accountKv)).not.toHaveProperty('selectedViewId');
        expect(parseTriageRouteSubPathV1(locations.at(-1))).toEqual({ ...editedLens, selectedViewId: null });
    });

    it('ignores the retired Account selection when the location carries no lens', async () => {
        const { shell, accountKv } = await mountShell({ selectedViewId: VIEW_ID });

        // Retired Account state must never override this device's page location.
        await expect(filterFacetOption(shell, 'State', {
            name: 'Done',
            state: { checked: false },
        })).resolves.toBeTruthy();
        await expect(filterMenuItem(shell, 'menuitemradio', {
            name: VIEW_LABEL,
            state: { checked: false },
        })).resolves.toBeTruthy();
        expect(accountKv.setCallCount()).toBe(0);
    });

    it('clears a view id the stored set does not answer to while its route lens survives', async () => {
        const { shell, accountKv, locations } = await mountShell({
            selectedViewId: VIEW_ID,
            // Deleted on another device, or minted under another Account: the
            // id names nothing here, but the lens beside it is still what the
            // reader followed.
            subPath: 'sv,0000000c-0000-4000-8000-00000000000c/fst,open',
        });

        await expect(filterFacetOption(shell, 'State', {
            name: 'Open',
            state: { checked: true },
        })).resolves.toBeTruthy();
        const written = locations[locations.length - 1] ?? '';
        expect(written).toContain('fst,open');
        expect(written).not.toContain('sv,');
        // Clearing a dangling id is a statement about this page, never a write.
        expect(accountKv.setCallCount()).toBe(0);
    });

    it('does not restore a view over an edit the reader made while the read was in flight', async () => {
        let release!: () => void;
        const gateViewsRead = new Promise<void>((resolve) => { release = resolve; });
        const { shell, accountKv } = await mountShell({
            selectedViewId: VIEW_ID,
            gateViewsRead,
        });

        const openFacet = await filterFacetOption(shell, 'State', { name: 'Open' });
        await act(async () => { await shell.press(openFacet); });

        await act(async () => {
            release();
            await gateViewsRead;
            await Promise.resolve();
        });

        // The reader said something more current than the durable preference
        // behind it. Restoring over it would take their narrowing away seconds
        // after they made it, with nothing on screen saying why.
        await expect(filterFacetOption(shell, 'State', {
            name: 'Open',
            state: { checked: true },
        })).resolves.toBeTruthy();
        await expect(filterFacetOption(shell, 'State', {
            name: 'Done',
            state: { checked: false },
        })).resolves.toBeTruthy();
        expect(accountKv.setCallCount()).toBe(0);
    });

    it('lets an explicit route lens win without mutating Account KV', async () => {
        const { shell, accountKv } = await mountShell({
            selectedViewId: VIEW_ID,
            subPath: 'fst,open',
        });

        // The location the reader arrived at is the lens they see; the durable
        // selection is not applied over it and, above all, is not rewritten to
        // match it.
        await expect(filterFacetOption(shell, 'State', {
            name: 'Open',
            state: { checked: true },
        })).resolves.toBeTruthy();
        await expect(filterFacetOption(shell, 'State', {
            name: 'Done',
            state: { checked: false },
        })).resolves.toBeTruthy();
        expect(accountKv.setCallCount()).toBe(0);
    });
});
