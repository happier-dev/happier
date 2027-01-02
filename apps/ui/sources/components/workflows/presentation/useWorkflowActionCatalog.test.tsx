import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { WorkflowEventsListOutputV1Schema, type WorkflowEventsListOutputV1 } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, Children, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import type { WorkflowSentenceEditorIntent } from '../authoring/workflowSentenceAuthoring';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { WORKFLOW_EFFECT_ACTION_IDS_V1 } from '@happier-dev/protocol/workflows';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { buildDeferredDaemonProjectionSections, demandedDaemonProjectionSections,
    DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { readBundledTriggerEvent } from '@/dev/testkit/fixtures/bundledTriggerEvent';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 480, maxWidth: 420, placement: 'bottom' }));

// The daemon RPC behind the real network boundary is the only substitute; Sync, the
// projection loader, its section reader and the catalog hook stay real.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { forgetDaemonProjectionSectionStore } = await import('@/sync/ops/machineProjectionSectionStore');
const { WORKFLOW_STEP_ACTION_CATALOG_SECTIONS, WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS,
    WORKFLOW_TRIGGER_EVENT_CATALOG_SECTIONS } = await import('@/sync/domains/plugins/ui/projectionSections');
const { storage } = await import('@/sync/domains/state/storage');
const { clearMachineRequestReachabilityForMachine } = await import('@/sync/domains/machines/reachability/machineReachability');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { readWorkflowApprovalStarts, readWorkflowApprovalReading } = await import('./workflowApprovalStarts');
const { useWorkflowActionCatalog } = await import('./useWorkflowActionCatalog');
const { useWorkflowAuthoringHost } = await import('../screens/useWorkflowAuthoringHost');
const { useWorkflowTriggerEventOptions } = await import('../triggers/useWorkflowTriggerEventOptions');
const { useWorkflowEventIntents } = await import('../events/WorkflowEventDetail');
const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
const { WorkflowTriggerBlock } = await import('../triggers/WorkflowTriggerBlock');
const { TriggerPluginEventRows } = await import('../triggers/TriggerPluginEventRows');
const { InlinePluginEventEditor, PluginEventAutomationEditor } = await import('../../automations/editor/PluginEventAutomationEditor');
const { EMPTY_WORKFLOW_TRIGGER_DRAFT } = await import('../triggers/workflowTriggerDraft');
const { buildWorkflowTriggerStartOptions, createWorkflowTriggerIncompleteSeed, readWorkflowTriggerStartId } = await import('../triggers/workflowTriggerStarts');
const { WorkflowTriggerSentenceLines } = await import('../triggers/WorkflowTriggerSentenceLines');
import type { WorkflowTriggerIncomplete } from '../triggers/workflowTriggerStarts';

afterAll(async () => { await network.dispose(); });

const projection = {
    v: 2 as const, generation: 3,
    installedPackagesById: { 'acme.deploy': { id: 'acme.deploy', displayName: 'Deploy', version: '1.0.0', enabled: true,
        source: { kind: 'path' as const, locator: '/plugins/acme.deploy' } } },
    actionsById: { 'acme.deploy/ship': { id: 'ship', pluginId: 'acme.deploy', occurrenceId: 'occurrence-a', title: 'Ship it',
        scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true } },
    agentsById: { 'acme.deploy/agent': { id: 'acme.deploy/agent', identity: { pluginId: 'acme.deploy', localId: 'agent' }, title: 'Agent' } },
    familiesById: {
        pluginBrowser: { family: 'pluginBrowser', entriesById: {} },
        subjectKinds: { family: 'subjectKinds', entriesById: {} },
        pluginUi: { family: 'pluginUi', entriesById: {} },
    },
};

function releaseEventProjection(nativePresence = false, deploymentFailure = false, watcher?: Readonly<{
    materializationId: string; generation: number;
}>, strangersCanWrite?: true) {
    const { pluginId, localId } = deploymentFailure ? DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed : { pluginId: 'acme.deploy', localId: 'released' };
    const declared = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1, projection: watcher ? { ...projection, generation: watcher.generation } : projection,
        projectionDigest: watcher ? String(watcher.generation).repeat(64) : 'c'.repeat(64), automationEligibleEvents: [{
            event: { id: `${pluginId}/${localId}`, identity: { pluginId, localId }, occurrenceId: 'occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'catalog-root' },
                title: deploymentFailure ? 'Deployment failed (catalog title)' : 'A release ships', description: null,
                ...(nativePresence ? { payloadSchema: { type: 'object', properties: { machineId: { type: 'string' } } } } : {}),
                automation: { v: 1, eligible: true, subjectKinds: ['environment'],
                    ...(deploymentFailure ? { completesActionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], completionOutcome: 'failed' } : {}),
                    source: { sourceContractVersion: 1,
                    ...(strangersCanWrite ? { strangersCanWrite } : {}),
                    ...(nativePresence ? { nativeActivity: { kind: 'machinePresence', transition: 'offline' } } : {}),
                    supportedObservationTransports: ['checkpointedPull'], sourceConfigSchema: { type: 'object' },
                    setupActionRef: { pluginId, localId: 'setup' } } } },
            setupAction: { id: `${pluginId}/setup`, identity: { pluginId, localId: 'setup' }, occurrenceId: 'occurrence-a',
                title: 'Set up releases', description: null, inputSchema: { type: 'object' }, inputHints: null },
            ...(watcher ? { observationBinding: {
                executionOrigin: { serverIdentityId: 'srv_events', sourceRef: {
                    machineId: 'machine-1', pluginId, sourceCustody: { kind: 'development', registeredRootId: 'catalog-root' },
                } },
                materializationRef: { machineId: 'machine-1', pluginId, materializationId: watcher.materializationId },
            } } : {}),
        }],
    });
    const first = declared.automationEligibleEvents?.[0];
    if (!nativePresence || first === undefined) return buildDeferredDaemonProjectionSections(declared);
    const { nativeActivity: _nativeActivity, ...source } = first.event.automation.source;
    return buildDeferredDaemonProjectionSections({ ...declared, automationEligibleEvents: [
        ...(declared.automationEligibleEvents ?? []), { ...first, event: { ...first.event, id: `${pluginId}/alternate`,
            identity: { ...first.event.identity, localId: 'alternate' }, automation: { ...first.event.automation, source } } },
    ] });
}

describe('useWorkflowActionCatalog', () => {
    let serverId: string;
    const sectionsRead = new Set<string>();
    let deferred: ReturnType<typeof buildDeferredDaemonProjectionSections>;
    let holdProjection: (() => Promise<void>) | undefined;
    let transportUnavailable: boolean;
    let manifestReads: number;
    /** What the computer says about its own plugin switches; unset, it can't say. */
    let capabilitiesAnswer: unknown;

    beforeEach(async () => {
        network.resetRequests();
        storage.setState(storage.getInitialState(), true);
        sectionsRead.clear();
        holdProjection = undefined;
        transportUnavailable = false;
        manifestReads = 0;
        capabilitiesAnswer = undefined;
        deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projection, projectionDigest: 'b'.repeat(64) }));
        let sectionByIndexDigest: Map<string, string>;
        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return null;
        });
        const home = await network.addHome('https://workflow-action-catalog.example.test', 'account-a');
        serverId = home.id;
        network.setRpcAckResponder(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT && capabilitiesAnswer !== undefined) return { ok: true, result: capabilitiesAnswer };
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Unsupported fixture RPC', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            const read = (request.payload as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
            if (!read) {
                manifestReads += 1;
                if (transportUnavailable) return { ok: false, error: 'Machine transport unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE };
                await holdProjection?.();
                sectionByIndexDigest = new Map(Object.entries(deferred.manifest.sections).map(([section, digest]) => [digest, section]));
                return { ok: true, result: deferred.manifest };
            }
            for (const digest of [read.digest, ...read.includeDigests ?? []]) {
                const section = sectionByIndexDigest.get(digest);
                if (section) sectionsRead.add(section);
            }
            return { ok: true, result: deferred.read(read.digest, read.offset, read.includeDigests) };
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        clearDaemonMergedProjectionCacheForTests();
    });

    afterEach(async () => {
        standardCleanup();
        clearDaemonMergedProjectionCacheForTests();
        await disconnectActiveServerConnection();
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
    });

    it('offers the Machine\'s plugin Actions with only Workflow step catalog sections', async () => {
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }));
        try {
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => {
                const { phase, specs } = hook.getCurrent();
                expect(phase, `Projection sections: ${[...sectionsRead].join(', ')}`).toBe('ready');
                expect(specs).toEqual(expect.arrayContaining([
                    ...WORKFLOW_EFFECT_ACTION_IDS_V1.map(id => expect.objectContaining({
                        id, automation: expect.objectContaining({ workflowStep: true }),
                    })),
                    expect.objectContaining({
                        title: 'Ship it', plugin: expect.objectContaining({ id: 'acme.deploy' }),
                        automation: expect.objectContaining({ workflowStep: true }),
                    }),
                ]));
            });
            expect([...sectionsRead].sort()).toEqual([...demandedDaemonProjectionSections(deferred.manifest, WORKFLOW_STEP_ACTION_CATALOG_SECTIONS)].sort());
            expect(sectionsRead.has('agentsById')).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('offers a Workflow that runs on a preset\'s computer only the plugins every computer has', async () => {
        const shipped = { id: 'first.party', displayName: 'First party', version: '1.0.0', enabled: true,
            source: { kind: 'bundled' as const, locator: 'first-party' } };
        deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'd'.repeat(64), projection: { ...projection,
                installedPackagesById: { ...projection.installedPackagesById, [shipped.id]: shipped },
                actionsById: { ...projection.actionsById, 'first.party/ship': { ...projection.actionsById['acme.deploy/ship'],
                    pluginId: shipped.id, occurrenceId: 'occurrence-b', title: 'Ship everywhere' } } } }));
        const { WorkflowBlockListEditor } = await import('../editor/WorkflowBlockListEditor');
        const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        const { createWorkflowAuthoringComposerCustody } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        const localAction = formatQualifiedPluginActionId({ pluginId: 'acme.deploy', localId: 'ship' });
        const bundledAction = formatQualifiedPluginActionId({ pluginId: 'first.party', localId: 'ship' });
        const draft = createWorkflowEditorDraft({ draftId: 'preset-actions', name: 'Release', blocks: [
            { kind: 'action', id: 'local', actionId: localAction, input: {} },
            { kind: 'action', id: 'bundled', actionId: bundledAction, input: {} },
        ] });
        const custody = createWorkflowAuthoringComposerCustody(draft.draftId);
        const validation = validateWorkflowEditorDraft(draft);
        function Steps({ preset }: { preset: boolean }) {
            const { composerScope } = useWorkflowAuthoringHost({ serverId, projectTarget: {
                machineId: 'machine-1', directory: '/repo',
                ...(preset ? { sessionPlacement: { kind: 'preset' as const, homeId: 'home-1', presetId: 'cloud' } } : {}),
            } });
            return <WorkflowBlockListEditor draft={draft} list={{ kind: 'root' }} blocks={draft.blocks} depth={0}
                composerScope={composerScope} composerCustody={custody} selectedBlockId="local" validation={validation}
                onChange={() => {}} onSelect={() => {}} onCustomize={() => {}} />;
        }
        const screen = await renderScreen(<Steps preset={false} />);
        const rowText = (id: string) => screen.findByTestId(`workflow-editor-action-${id}`)?.findAll(
            node => typeof node.props.children === 'string').map(node => node.props.children).join(' ');
        const available = (id: string) => screen.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.endsWith(`:option:${id}`) && typeof node.props.onPress === 'function').at(-1)?.props.testID;
        await waitForHomeGovernance(() => expect(rowText('local')).toContain('Ship it'));
        expect(rowText('bundled')).toContain('Ship everywhere');
        await screen.pressByTestIdAsync('workflow-editor-add-root');
        const actions = await waitForHomeGovernance(() => {
            const option = available('workflow-editor-add-root-action');
            expect(option).toBeDefined();
            return option!;
        });
        await screen.pressByTestIdAsync(actions);
        await act(async () => screen.changeTextByTestId('selection-list:header:input', 'Ship'));
        await waitForHomeGovernance(() => {
            expect(available(`workflow-editor-add-root-action:${localAction}`)).toBeDefined();
            expect(available(`workflow-editor-add-root-action:${bundledAction}`)).toBeDefined();
        });
        await screen.update(<Steps preset />);
        await waitForHomeGovernance(() => {
            expect(rowText('local')).not.toContain('Ship it');
            expect(rowText('bundled')).toContain('Ship everywhere');
            expect(available(`workflow-editor-add-root-action:${localAction}`)).toBeUndefined();
            expect(available(`workflow-editor-add-root-action:${bundledAction}`)).toBeDefined();
        });
        await screen.unmount();
    });

    it('reads resource When choices once on demand, including settled Actions and Event setup declarations', async () => {
        deferred = releaseEventProjection();
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const { buildResourceWorkflowTriggerStartOptions } = await import('../triggers/workflowTriggerStarts');
        const { createPluginUiTranslationRuntime, PluginUiTranslationRuntimeProvider } = await import('@/sync/domains/plugins/ui/i18n');
        const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
        const runtime = createPluginUiTranslationRuntime({ projection: EMPTY_PLUGIN_UI_PROJECTION, readResourceBytes: async () => null });
        let subscriptions = 0;
        const observedRuntime = { ...runtime, subscribe(listener: Parameters<typeof runtime.subscribe>[0]) {
            subscriptions++;
            const stop = runtime.subscribe(listener);
            return () => { subscriptions--; stop(); };
        } };
        const hook = await renderHook((enabled: boolean) => {
            const catalog = useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }, 'automation', { enabled });
            const events = useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled });
            return { catalog, events, choices: buildResourceWorkflowTriggerStartOptions({
                subject: { kind: 'environment', serverId, environmentId: 'production' },
                actions: catalog.specs, events: events.events, machineId: 'machine-1' }) };
        }, { initialProps: false, wrapper: ({ children }) =>
            <PluginUiTranslationRuntimeProvider runtime={observedRuntime}>{children}</PluginUiTranslationRuntimeProvider> });
        try {
            expect(hook.getCurrent().catalog.phase).toBe('idle');
            expect(hook.getCurrent().choices).toEqual([]);
            expect(sectionsRead.size).toBe(0);
            expect(subscriptions).toBe(0);
            await hook.rerender(true);
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().catalog.phase).toBe('ready');
                expect(hook.getCurrent().events.status).toBe('ready');
            });
            expect(hook.getCurrent().choices).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'action:before:deployments.deploy', setupRequired: false }),
                expect.objectContaining({ id: 'action:after:deployments.deploy', setupRequired: false }),
                expect.objectContaining({ id: 'event:acme.deploy/released', setupRequired: true }),
            ]));
            expect(subscriptions).toBe(2);
            const { readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
            expect(readCachedDaemonMergedProjectionCacheEntry({ machineId: 'machine-1', serverId, sections: WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS })
                ?.workflowActionCatalog.current?.readers).toBe(1);
            await hook.rerender(false);
            expect(hook.getCurrent().choices).toEqual([]);
            expect(subscriptions).toBe(0);
        } finally { await hook.unmount(); runtime.dispose(); }
    });

    it('opens a cold offline Machine fact as native intent without demanding its catalog', async () => {
        const fact = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
            sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
        const hook = await renderHook(() => useWorkflowEventIntents({ fact, title: 'Machine went offline',
            subtitle: null, glyph: 'desktop', agentId: null, rowTitle: null, needsYou: false, lines: [], open: null, runsStarted: [] }, true));
        try {
            expect(hook.getCurrent().open).not.toBeNull();
            await act(async () => hook.getCurrent().open?.());
            const builder = hook.getCurrent().builder;
            if (!isValidElement<{ intent: WorkflowSentenceEditorIntent }>(builder)) throw new Error('Expected the sentence builder');
            expect(builder.props.intent).toMatchObject({ nativeEvent: fact });
            expect(builder.props.intent.eventSeed).toBeUndefined();
            expect(builder.props.intent.trigger).toBeUndefined();
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toEqual([]);
            expect(network.requests.some(request => request.targetId === 'offline-machine')).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('keeps native intent pending for Save while offering replacements from the selected Runs-on catalog', async () => {
        deferred = releaseEventProjection(true);
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the authoring Account');
        const nativeEvent = { key: 'presence', kind: 'machine', machineId: 'offline-machine', event: 'offline',
            sourceRevision: 999_999, occurredAt: 10, coverage: 'live' } as const;
        function findBlock(node: ReactNode): ReactElement<ComponentProps<typeof WorkflowTriggerBlock>> | null {
            for (const child of Children.toArray(node)) {
                if (!isValidElement<{ children?: ReactNode }>(child)) continue;
                if (child.type === WorkflowTriggerBlock && isValidElement<ComponentProps<typeof WorkflowTriggerBlock>>(child)) return child;
                const nested = findBlock(child.props.children);
                if (nested) return nested;
            }
            return null;
        }
        const hook = await renderHook((machineId: string | null) => {
            const [incomplete, updateIncomplete] = useState<WorkflowTriggerIncomplete>({ pending: [{ clientId: 'native',
                when: { kind: 'pluginEvent', value: null }, nativeEvent }], edits: {} });
            const element = WorkflowTriggerSection({ accountLifetime: lifetime, testIDPrefix: 'native', set: null,
                draft: EMPTY_WORKFLOW_TRIGGER_DRAFT, onChangeDraft: () => {}, status: 'ready', onRetry: () => {},
                stepsUnsaved: false, whereTarget: machineId === null ? null : { machineId, directory: '/repo' },
                whereSummary: null, inputs: [], incomplete: { state: incomplete, onChange: updateIncomplete } });
            return { incomplete, block: findBlock(element) };
        }, { initialProps: null as string | null });
        try {
            expect(hook.getCurrent().block?.props.when).toEqual({ kind: 'pluginEvent', value: null });
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toEqual([]);
            await hook.rerender('editor-controller');
            await vi.waitFor(() => expect(hook.getCurrent().block?.props.startOptions).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'event:acme.deploy/released' }),
                expect.objectContaining({ id: 'event:acme.deploy/alternate' }),
            ])));
            expect(hook.getCurrent().incomplete.pending[0]?.nativeEvent).toEqual(nativeEvent);
            expect(hook.getCurrent().block?.props.when).toEqual({ kind: 'pluginEvent', value: null });
            expect(hook.getCurrent().block?.props.initialEventSeed).toBeUndefined();
            expect(network.requests.some(request => request.targetId === 'offline-machine')).toBe(false);
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                && request.payload !== null && typeof request.payload === 'object' && !('sectionRead' in request.payload))
                .map(request => request.targetId)).toEqual(['editor-controller']);
            await act(async () => hook.getCurrent().block?.props.onSelectStart?.('event:acme.deploy/alternate'));
            expect(hook.getCurrent().incomplete.pending[0]?.nativeEvent).toBeUndefined();
            expect(hook.getCurrent().incomplete.pending[0]?.eventSeed).toBeUndefined();
            expect(hook.getCurrent().block?.props.when).toMatchObject({ eventRef: { pluginId: 'acme.deploy', localId: 'alternate' } });
        } finally { await hook.unmount(); }
    });

    it.each([undefined, 'explicit-watcher'])('authors an ordinary seed on its selected controller while preserving explicit monitoring %s', async monitoringMachineId => {
        deferred = releaseEventProjection(true);
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const eventRef = { pluginId: 'acme.deploy', localId: 'released' };
        const initialEventSeed = { eventRef, ...(monitoringMachineId === undefined ? {} : { monitoringMachineId }),
            setupInput: { v: 1, serverId, machineId: 'offline-machine' } };
        const screen = await renderScreen(<TriggerPluginEventRows testID="native-setup"
            when={{ kind: 'pluginEvent', value: null, eventRef }} machineId="editor-controller" serverId={serverId}
            initialEventSeed={initialEventSeed} editing onChange={() => {}} />);
        try {
            await vi.waitFor(() => {
                const editor = screen.findAllByType(InlinePluginEventEditor)[0];
                expect(editor?.props.model.eligibleEvents).toEqual(expect.arrayContaining([expect.objectContaining({
                    event: expect.objectContaining({ identity: eventRef }),
                })]));
            });
            expect(network.requests.some(request => request.targetId === (monitoringMachineId ?? 'editor-controller'))).toBe(true);
            expect(network.requests.some(request => request.targetId === 'offline-machine')).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('offers only Actions admitted by the Account discovery read', async () => {
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'machines.command.run': { enabled: false } } });
        network.setHttpResponder(async input => {
            const pathname = new URL(String(input)).pathname;
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (pathname === '/v2/account/settings') return Response.json({
                content: { t: 'plain', v: { actionsSettingsV1 } }, version: 2,
            });
            return null;
        });
        storage.getState().applySettingsLocal({ actionsSettingsV1 });
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().phase).toBe('ready'));
            expect(hook.getCurrent().specs.some(spec => spec.id === 'machines.command.run')).toBe(false);
            expect(hook.getCurrent().specs.some(spec => spec.id === 'notifications.notify_me')).toBe(true);
        } finally { await hook.unmount(); }
    });

    it('keeps an undemanded Event picker idle and honors the canonical Event read admission', async () => {
        deferred = releaseEventProjection();
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'workflow.events.list': { enabled: false } } });
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({ actionsSettingsV1 }), 2);
        const hook = await renderHook((enabled: boolean) => useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled }),
            { initialProps: false });
        try {
            expect(hook.getCurrent()).toMatchObject({ status: 'idle', events: [] });
            expect(sectionsRead.size).toBe(0);
            await hook.rerender(true);
            await vi.waitFor(() => expect(['ready', 'unavailable']).toContain(hook.getCurrent().status));
            expect(hook.getCurrent()).toMatchObject({ status: 'unavailable', events: [] });
            await act(async () => storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 3));
            await act(async () => hook.getCurrent().retry());
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(hook.getCurrent().events).toEqual(expect.arrayContaining([
                expect.objectContaining({ eventRef: { pluginId: 'acme.deploy', localId: 'released' } }),
            ]));
        } finally { await hook.unmount(); }
    });

    it('reopens an older outside Event without a saved approval profile as Restricted', async () => {
        deferred = releaseEventProjection(false, false, undefined, true);
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const hook = await renderHook(() => useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled: true }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            const trigger = {
                id: 'release', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
                kind: 'pluginEvent', sourceSelectorId: 'source-1', triggerDefinitionEnvelope: 'stored-definition',
                eventRef: { pluginId: 'acme.deploy', localId: 'released' }, sourceContractVersion: 1,
                observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
            };
            const reopen = (storedTrigger: object) => {
                const saved = WorkflowTriggerSetV1Schema.parse({
                    automationId: 'set-1', revision: 1, enabled: true, health: 'available',
                    project: { machineId: 'machine-1', directory: '/src/project' }, triggers: [storedTrigger],
                });
                const inputs = [saved, EMPTY_WORKFLOW_TRIGGER_DRAFT, hook.getCurrent().events] as const;
                return readWorkflowApprovalReading({ starts: readWorkflowApprovalStarts(...inputs) });
            };
            expect(reopen(trigger)).toEqual({
                kind: 'byStart', outside: { profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, from: 'outside_start' },
                otherwise: { profileId: undefined, from: 'none' },
            });
            expect(reopen({ ...trigger, defaultApprovalProfileId: null })).toEqual({
                kind: 'byStart', outside: { profileId: null, from: 'trigger' },
                otherwise: { profileId: undefined, from: 'none' },
            });
        } finally { await hook.unmount(); }
    });

    it('lists the plugin triggers of a sleeping computer by itself once it is up', async () => {
        deferred = releaseEventProjection();
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        transportUnavailable = true;
        const hook = await renderHook(() => useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled: true }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('unavailable'));
            const readsWhileAsleep = manifestReads;
            transportUnavailable = false;
            await act(async () => { clearMachineRequestReachabilityForMachine({ serverId, accountId: 'account-a' }, 'machine-1'); });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(hook.getCurrent().events.map(event => event.title)).toEqual(['A release ships']);
            expect(manifestReads - readsWhileAsleep).toBe(1);
        } finally { await hook.unmount(); }
    });

    it('offers all 45 Event declarations from the READY247 watcher capture', async () => {
        // Account A's headless workflow.events.list on daemon 39b4ed1b9936.
        // Only Machine and plugin installation identities are anonymized. The
        // declarations keep their original shapes and go through the real parser.
        const capture = new URL('./fixtures/ready247WorkflowEvents.json.gz', import.meta.url);
        const { machineId, events } = JSON.parse(gunzipSync(readFileSync(capture)).toString('utf8')) as WorkflowEventsListOutputV1;

        const describe = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projection, projectionDigest: 'd'.repeat(64),
        });
        deferred = buildDeferredDaemonProjectionSections({ ...describe, automationEligibleEvents: events });
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const hook = await renderHook(() => useWorkflowTriggerEventOptions({ machineId, serverId, enabled: true }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).not.toBe('loading'));
            const { readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
            const entry = readCachedDaemonMergedProjectionCacheEntry({ machineId, serverId, sections: WORKFLOW_TRIGGER_EVENT_CATALOG_SECTIONS });
            const parsed = WorkflowEventsListOutputV1Schema.safeParse({ machineId, events });
            expect(hook.getCurrent().status, JSON.stringify({
                projection: entry?.kind,
                reason: entry?.kind === 'error' ? entry.reason : undefined,
                hydration: entry?.deferredHydrationRejection,
                invalidPaths: parsed.success ? undefined : parsed.error.issues.map(issue => issue.path),
            })).toBe('ready');
            expect(hook.getCurrent().events).toHaveLength(45);
            expect(hook.getCurrent().events.map(({ eventRef }) => eventRef)).toEqual(events.map(({ event }) => event.identity));
        } finally { await hook.unmount(); }
    });

    it('keeps a connected service\'s name after When in the trigger chip and lowers Happier\'s own Events', async () => {
        const declared = [
            readBundledTriggerEvent('triage', 'task-created'),
            readBundledTriggerEvent('machine-services', 'backup-succeeded'),
            readBundledTriggerEvent('machine-services', 'machine-offline'),
            readBundledTriggerEvent('channel-slack', 'automation/channel-message-observed-v1'),
            readBundledTriggerEvent('linear', 'automation/issue-assigned-v1'),
        ];
        const describe = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projection, projectionDigest: 'e'.repeat(64),
        });
        deferred = buildDeferredDaemonProjectionSections({ ...describe, automationEligibleEvents: declared });
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const hook = await renderHook(() => useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled: true }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            const { events } = hook.getCurrent();
            const line = (key: string, eventRef: (typeof events)[number]['eventRef'], startTitle: string) => ({ key, startTitle,
                startId: readWorkflowTriggerStartId({ kind: 'pluginEvent', value: null, eventRef }), detail: null, enabled: true,
                incomplete: false, onSelectStart: () => {}, onRemove: () => {}, renderRows: () => null });
            const screen = await renderScreen(<WorkflowTriggerSentenceLines testIDPrefix="p" onAdd={() => {}} onStartsOpenChange={() => {}} editable
                startOptions={buildWorkflowTriggerStartOptions(events)}
                lines={[...events.map(({ eventRef, title }) => line(title, eventRef, title)),
                    // A start made from one Machine's own event names that Machine, not the option's general title.
                    line('one Machine', declared[2]!.event.identity, 'build-server went offline')]} />);
            const label = (key: string) => screen.findAll(node => node.props.testID === `p-sentence-trigger:${key}-start`)[0]?.props.label;
            expect(label('Task created')).toBe('task created');
            expect(label('Backup succeeded')).toBe('backup succeeded');
            expect(label('Machine went offline')).toBe('machine went offline');
            expect(label('one Machine')).toBe('build-server went offline');
            expect(label('Slack conversation message')).toBe('Slack conversation message');
            expect(label('Linear issue assigned')).toBe('Linear issue assigned');
        } finally { await hook.unmount(); }
    });

    it('shares the admitted Event catalog and one Machine projection across demanded menus', async () => {
        deferred = releaseEventProjection();
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const hook = await renderHook(() => [
            useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled: true }),
            useWorkflowTriggerEventOptions({ machineId: 'machine-1', serverId, enabled: true }),
        ]);
        try {
            await vi.waitFor(() => expect(hook.getCurrent().every(catalog => catalog.status === 'ready')).toBe(true));
            for (const catalog of hook.getCurrent()) expect(catalog.events).toMatchObject([{
                eventRef: { pluginId: 'acme.deploy', localId: 'released' }, title: 'A release ships', pluginName: 'Deploy',
                automation: { subjectKinds: ['environment'] },
            }]);
            expect(network.requests.filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                && request.payload !== null && typeof request.payload === 'object' && !('sectionRead' in request.payload))).toHaveLength(1);
        } finally { await hook.unmount(); }
    });

    it('shows why a saved Event cannot start and clears the warning when its saved watcher returns', async () => {
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the fixture Home lifetime');
        const machineId = 'machine-1';
        const project = { machineId, directory: '~' };
        const installed = releaseEventProjection(false, false, { materializationId: 'materialization', generation: 3 });
        deferred = installed;
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'event-set', revision: 1, enabled: true,
            health: 'available', project, triggers: [{ id: 'release', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
                kind: 'pluginEvent', eventRef: { pluginId: 'acme.deploy', localId: 'released' },
                sourceSelectorId: '11111111-1111-4111-8111-111111111111', sourceContractVersion: 1,
                observation: { kind: 'socket', watcher: { machineId, pluginId: 'acme.deploy',
                    machineInstallationId: 'installation', materializationId: 'materialization' } },
                sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: 'sealed-private' }] });
        const onChangeDraft = vi.fn();
        const screen = await renderScreen(<WorkflowTriggerSection accountLifetime={lifetime} presentation="sentence"
            testIDPrefix="saved-event" set={set} draft={EMPTY_WORKFLOW_TRIGGER_DRAFT} onChangeDraft={onChangeDraft}
            status="ready" onRetry={vi.fn()} stepsUnsaved={false} whereTarget={project} whereSummary={null} inputs={[]} />);
        const detailId = 'saved-event-sentence-trigger:saved:release-detail';
        const detail = () => screen.findAll(node => node.props.testID === detailId && typeof node.props.label === 'string')[0]?.props.label;
        const source = () => screen.findByTestId('saved-event-trigger:saved:release-configure-event')?.props.accessibilityLabel;
        const sourceLabel = (value: string) => `${t('workflows.triggers.card.source')}: ${value}`;
        const uninstalled = t('pluginSurfaces.originReason.no_materialization');
        // The row and the Source field stay short; the reason is written out under the field.
        const unavailable = t('workflows.triggers.activity.history.sourceUnavailable');
        const reason = t('automations.form.trigger.sourceUnavailable');
        const publish = async (answer: typeof deferred) => {
            deferred = answer;
            await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId, serverId }, 'authority'));
        };
        try {
            await vi.waitFor(() => expect(screen.findAll(node => node.props.testID === 'saved-event-sentence-trigger:saved:release-start'
                && node.props.label === 'a release ships')).not.toHaveLength(0));
            await screen.pressByTestIdAsync(detailId);
            expect(source()).toBe(sourceLabel(t('automations.form.trigger.sourceConfigured')));
            await publish(buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projection: { ...projection, generation: 4, installedPackagesById: {}, actionsById: {}, agentsById: {} },
                projectionDigest: 'a'.repeat(64), automationEligibleEvents: [],
            })));
            await vi.waitFor(() => {
                expect(detail()).toBe(unavailable);
                expect(source()).toBe(sourceLabel(unavailable));
                expect(screen.getTextContent()).toContain(uninstalled);
            });
            await publish(releaseEventProjection(false, false, { materializationId: 'replacement', generation: 5 }));
            await vi.waitFor(() => {
                expect(detail()).toBe(unavailable);
                expect(source()).toBe(sourceLabel(unavailable));
                expect(screen.getTextContent()).toContain(reason);
            });
            await publish(releaseEventProjection(false, false, { materializationId: 'materialization', generation: 6 }));
            await vi.waitFor(() => {
                expect(detail()).not.toBe(unavailable);
                expect(source()).toBe(sourceLabel(t('automations.form.trigger.sourceConfigured')));
            });
            expect(onChangeDraft).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each(['declared', 'different event', 'empty'] as const)(
        'keeps the seeded deployment event while its Machine catalog loads and settles (%s)', async (answer) => {
            if (answer === 'declared') deferred = releaseEventProjection(false, true);
            if (answer === 'different event') deferred = releaseEventProjection();
            if (answer === 'empty') deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projection, projectionDigest: 'b'.repeat(64), automationEligibleEvents: [],
            }));
            storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the fixture Home lifetime');
            const gate = createDeferred<void>();
            holdProjection = () => gate.promise;
            const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
                eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed, monitoringMachineId: 'machine-1',
                setupInput: { v: 1, serverId, environmentId: 'production' },
            } })!;
            const screen = await renderScreen(<WorkflowTriggerSection
                accountLifetime={lifetime} presentation="sentence" testIDPrefix="seed" set={null} draft={EMPTY_WORKFLOW_TRIGGER_DRAFT}
                onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()} stepsUnsaved whereSummary={null}
                whereTarget={{ machineId: 'machine-1', directory: '~' }} inputs={[]}
                incomplete={{ state: incomplete, onChange: vi.fn() }} />);
            const clientId = incomplete.pending[0]!.clientId;
            const title = () => screen.findAll(node => node.props.testID === `seed-sentence-trigger:new:${clientId}-start`
                && typeof node.props.label === 'string')[0]?.props.label;
            const reason = () => screen.findByTestId('seed-triggers-pending-reason')?.props.children;
            try {
                expect.soft(title()).toBe('deployment failed');
                expect(reason()).toBe(t('workflows.triggers.card.pluginTriggersLoading', { machine: 'tester.local' }));
                await act(async () => gate.resolve());
                await vi.waitFor(() => {
                    expect(title()).toBe(answer === 'declared' ? 'deployment failed (catalog title)' : 'deployment failed');
                    expect(reason()).toBe(answer === 'declared' ? undefined : t('automations.form.trigger.sourceUnavailable'));
                });
                expect(network.requests.some(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                    && request.targetId === 'machine-1')).toBe(true);
            } finally {
                gate.resolve();
                await screen.unmount();
            }
        },
    );

    it('reads one scoped Machine projection for resource Link choices and nothing while closed', async () => {
        await forgetDaemonProjectionSectionStore({ serverId, accountId: 'account-a' });
        deferred = releaseEventProjection();
        const { useResourceAutomationsSection } = await import('../triggers/useResourceAutomationsSection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        const subject = { kind: 'environment' as const, serverId, environmentId: 'production' };
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        network.setHttpResponder(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v3/automations/query') return Response.json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            return null;
        });
        const hook = await renderHook(() => useResourceAutomationsSection({ subject, machineId: 'machine-1', accountLifetime }),
            { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        try {
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            const machineRequests = () => network.requests.filter(request => request.targetId === 'machine-1');
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).not.toBe('loading'));
            await waitForHomeGovernance(() => expect(hook.getCurrent().link.whenStatus).not.toBe('loading'));
            expect(machineRequests()).toHaveLength(0);
            expect(hook.getCurrent().link.whenStatus).toBe('idle');
            await act(async () => hook.getCurrent().link.setOpen(true));
            await waitForHomeGovernance(() => expect(hook.getCurrent().link.whenStatus).toBe('ready'));
            expect(hook.getCurrent().link.whenOptions).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'action:before:deployments.deploy' }),
                expect.objectContaining({ id: 'event:acme.deploy/released' }),
            ]));
            expect(manifestReads).toBe(1);
            expect([...sectionsRead].sort()).toEqual([...demandedDaemonProjectionSections(deferred.manifest, [
                'actionsById', 'familiesById.pluginUi', 'familiesById.subjectKinds', 'resourcesById', 'automationEligibleEvents',
            ])].sort());
            await act(async () => hook.getCurrent().link.setOpen(false));
            expect(hook.getCurrent().link.whenStatus).toBe('idle');
        } finally { await hook.unmount(); }
    });

    it('forwards machineId externalActionTarget when linking a contributed Action on a canonical plugin subject without project', async () => {
        await forgetDaemonProjectionSectionStore({ serverId, accountId: 'account-a' });
        const { projectPluginSubjectKindDeclarationV1 } = await import('@happier-dev/protocol/plugins/contributions/subjectKinds');
        const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        const { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { useResourceAutomationsSection } = await import('../triggers/useResourceAutomationsSection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const pluginId = 'acme.tickets';
        const localId = 'close-ticket';
        const closeActionId = formatQualifiedPluginActionId({ pluginId, localId });
        const subjectKind = projectPluginSubjectKindDeclarationV1({
            pluginId, pluginVersion: '1.0.0',
            definition: {
                id: 'ticket', label: 'Ticket', listAction: 'list-tickets',
                identitySchema: { type: 'object', additionalProperties: false, required: ['ticketId'],
                    properties: { ticketId: { type: 'string' } } },
            },
        });
        deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'd'.repeat(64), automationEligibleEvents: [],
            projection: {
                v: 2, generation: 1,
                installedPackagesById: {
                    [pluginId]: {
                        id: pluginId, displayName: 'Tickets', version: '1.0.0', enabled: true,
                        source: { kind: 'path', locator: `/plugins/${pluginId}` },
                    },
                },
                actionsById: {
                    [buildQualifiedPluginContributionKey({ pluginId, localId })]: {
                        id: localId, pluginId, occurrenceId: 'tickets-v1', title: 'Close ticket', description: null,
                        dangerLevel: 'safe', readOnly: false,
                        approvalScope: { kind: 'plugin', subjectKindId: 'ticket', identityField: 'ticket' },
                        scopes: ['global'], surfaces: ['ui', 'mcp'], available: true, execution: { target: 'daemon' },
                    },
                },
                familiesById: { subjectKinds: { family: 'subjectKinds', entriesById: { [subjectKind.id]: subjectKind } } },
            },
        }));
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        const subject = {
            kind: 'plugin' as const, serverId, pluginId, subjectKindId: 'ticket', identity: { ticketId: 'ticket-1' },
        };
        storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({}), 2);
        const createdRequests: unknown[] = [];
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v3/automations/query') {
                const query: { details?: true } = JSON.parse(String(init?.body));
                return Response.json({ automations: [], nextCursor: null, ...(query.details ? {} : { attached: [], skippedNotSharedCount: 0 }) });
            }
            if (path === '/v3/automations' && (!init?.method || init.method === 'GET')) return Response.json({ automations: [], nextCursor: null });
            if (path === '/v3/automations' && init?.method === 'POST') {
                const parsed = AutomationDefinitionCreateRequestSchema.parse(JSON.parse(String(init.body)));
                createdRequests.push(parsed);
                return Response.json(AutomationDefinitionDetailSchema.parse({
                    id: parsed.automationId, name: parsed.name, description: parsed.description ?? null,
                    enabled: parsed.enabled, templateVersion: 1,
                    workflowDefinitionId: parsed.workflowDefinitionId ?? null, scopeSessionId: parsed.scopeSessionId ?? null,
                    targetType: null, existingSessionId: null, lastRunAt: null, createdAt: 1, updatedAt: 1,
                    executionRecipe: parsed.executionRecipe, assignments: [],
                    triggers: parsed.triggers.map(value => ({
                        ...value.trigger, id: value.triggerId, revision: 0, createdAt: 1, updatedAt: 1,
                        reachesOthers: false,
                        triggerDefinitionEnvelope: 'triggerDefinitionEnvelope' in value.trigger
                            ? JSON.stringify(value.trigger.triggerDefinitionEnvelope) : null,
                    })),
                }));
            }
            return null;
        });
        resetServerFeaturesClientForTests();
        const hook = await renderHook(() => useResourceAutomationsSection({ subject, machineId: 'machine-1', accountLifetime }),
            { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active>{children}</PluginSurfaceFocusEligibilityProvider> });
        try {
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => expect(hook.getCurrent().read.status).not.toBe('loading'));
            await act(async () => hook.getCurrent().link.setOpen(true));
            await waitForHomeGovernance(() => expect(hook.getCurrent().link.whenStatus).toBe('ready'));
            const beforeOption = hook.getCurrent().link.whenOptions.find(option => option.id === `action:before:${closeActionId}`);
            expect(beforeOption).toBeDefined();
            expect(beforeOption?.trigger).not.toBeNull();
            await act(async () => hook.getCurrent().link.setDraft({
                workflow: 'builtin:review-and-converge',
                trigger: beforeOption!.trigger!,
            }));
            expect(hook.getCurrent().project).toBeUndefined();
            let outcome: Awaited<ReturnType<ReturnType<typeof useResourceAutomationsSection>['link']['submit']>> | undefined;
            await act(async () => { outcome = await hook.getCurrent().link.submit('accept'); });
            if (!outcome?.ok) {
                const err = outcome && 'error' in outcome ? outcome.error : undefined;
                throw new Error(`Expected ok link outcome, got: ${JSON.stringify({
                    phase: outcome && 'phase' in outcome ? outcome.phase : undefined,
                    error: err instanceof Error
                        ? { name: err.name, message: err.message, rawCode: (err as { rawCode?: unknown }).rawCode, failure: (err as { failure?: unknown }).failure, rawDetails: (err as { rawDetails?: unknown }).rawDetails }
                        : err,
                })}`);
            }
            expect(outcome).toMatchObject({ ok: true, shared: [], write: { set: { target: { kind: 'workflow', ref: 'builtin:review-and-converge' } } } });
            expect(createdRequests).toHaveLength(1);
        } finally {
            await hook.unmount();
            resetServerFeaturesClientForTests();
        }
    });

    it('reads one scoped Machine projection for the plugin Subject declaration', async () => {
        await forgetDaemonProjectionSectionStore({ serverId, accountId: 'account-a' });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginAutomationSubjectPicker } = await import('@/components/plugins/surfaces/PluginAutomationSubjectPicker');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the admitted physical Account');
        const screen = await renderScreen(<PluginAutomationSubjectPicker value={null}
            kind={{ kind: 'plugin', pluginId: 'acme.deploy', subjectKindId: 'undeclared' }}
            target={{ kind: 'machine', serverId, machineId: 'machine-1' }} accountLifetime={accountLifetime}
            isCurrent={accountLifetime.isCurrent} onChange={vi.fn()} />);
        try {
            expect(manifestReads).toBe(0);
            await act(async () => screen.findByType(DropdownMenu).props.onOpenChange(true));
            await vi.waitFor(() => expect(sectionsRead.has('familiesById.subjectKinds')).toBe(true));
            expect(manifestReads).toBe(1);
            expect([...sectionsRead].sort()).toEqual(['base', 'familiesById.subjectKinds', 'installedPackagesById']);
        } finally { await screen.unmount(); }
    });

    it('recovers unreadable resource starts on retry while another reader retains the refused Account catalog', async () => {
        const { useResourceAutomationsSection } = await import('../triggers/useResourceAutomationsSection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const physicalAccount = captureActiveServerAccountScopeLifetime();
        if (!physicalAccount) throw new Error('Expected the admitted physical Account');
        const subject = { kind: 'environment' as const, serverId, environmentId: 'production' };
        const httpPaths: string[] = [];
        network.setHttpResponder(async input => {
            const path = new URL(String(input)).pathname;
            httpPaths.push(path);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v3/automations/query') return Response.json({ automations: [], attached: [], nextCursor: null, skippedNotSharedCount: 0 });
            return null;
        });
        const scope = { serverId, accountId: physicalAccount.scope.accountId };
        const refused = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'action.spec.search': { enabled: false } } });
        storage.getState().applySettingsForScope(scope, settingsParse({ actionsSettingsV1: refused }), 2);
        let presented = true;
        const hook = await renderHook(() => {
            const section = useResourceAutomationsSection({ subject, accountLifetime: physicalAccount });
            const other = useWorkflowActionCatalog({ kind: 'machine', machineId: null, serverId }, 'automation',
                { accountLifetime: physicalAccount });
            return { ...section, other };
        }, { wrapper: ({ children }) => <PluginSurfaceFocusEligibilityProvider active={presented}>{children}</PluginSurfaceFocusEligibilityProvider> });
        try {
            await act(async () => hook.getCurrent().link.setOpen(true));
            await vi.waitFor(() => expect(hook.getCurrent().link.whenStatus).toBe('unavailable'));
            expect(hook.getCurrent().other.phase).toBe('error');
            expect(hook.getCurrent().link.whenOptions).toEqual([]);
            const retry = hook.getCurrent().link.retryWhen;
            presented = false;
            await hook.rerender();
            expect(hook.getCurrent().link.whenStatus).toBe('idle');
            const reads = httpPaths.length;
            await act(async () => retry());
            expect(httpPaths).toHaveLength(reads);
            expect(network.requests).toEqual([]);
            presented = true;
            await hook.rerender();
            await act(async () => storage.getState().applySettingsForScope(scope, settingsParse({}), 3));
            await act(async () => hook.getCurrent().link.retryWhen());
            await vi.waitFor(() => expect(hook.getCurrent().link.whenStatus).toBe('ready'));
            expect(hook.getCurrent().link.whenOptions).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: 'action:before:deployments.deploy', subject }),
            ]));
            expect(hook.getCurrent().accountLifetime).toBe(physicalAccount);
            expect(network.requests).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('offers native Account choices before a Machine is selected without reading a daemon', async () => {
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: null, serverId }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().phase).toBe('ready'));
            expect(hook.getCurrent().specs.some(spec => spec.id === 'wait')).toBe(true);
            expect(hook.getCurrent().specs.some(spec => spec.id === 'notifications.notify_me')).toBe(true);
            expect(sectionsRead.size).toBe(0);
            expect(hook.getCurrent().specs.some(spec => spec.plugin !== undefined)).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('offers native Account choices beside the failure while the selected Machine cannot answer', async () => {
        transportUnavailable = true;
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: 'off-machine', serverId }));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().phase).toBe('error');
                expect(hook.getCurrent().specs.some(spec => spec.id === 'machines.command.run')).toBe(true);
            });
            expect(hook.getCurrent().specs.some(spec => spec.plugin !== undefined)).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('settles Account Action discovery when the addressed Home is missing', async () => {
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: null, serverId: 'unknown-home' }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().phase).toBe('unsupported'));
            expect(hook.getCurrent().specs).toEqual([]);
            expect(sectionsRead.size).toBe(0);
        } finally { await hook.unmount(); }
    });

    it('withdraws a pending Account read when that Account retires and admits its successor', async () => {
        let releaseOld: ((response: Response) => void) | undefined;
        const retiredRead = new Promise<Response>(resolve => { releaseOld = resolve; });
        let oldPending = false;
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: { wait: { enabled: false } } });
        network.setHttpResponder(async input => {
            const pathname = new URL(String(input)).pathname;
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (pathname !== '/v2/account/settings') return null;
            if (!oldPending) { oldPending = true; return retiredRead; }
            return Response.json({ content: { t: 'plain', v: { actionsSettingsV1 } }, version: 2 });
        });
        const hook = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: null, serverId }));
        try {
            await vi.waitFor(() => expect(oldPending).toBe(true));
            await act(async () => {
                await network.setAccount('https://workflow-action-catalog.example.test', 'account-b');
                // Connection restore precedes settings hydration. Publish the successor's
                // real scoped settings, then wait for its choices rather than an old ready frame.
                storage.getState().applySettingsForScope({ serverId, accountId: 'account-b' }, settingsParse({ actionsSettingsV1 }), 2);
            });
            await vi.waitFor(() => {
                expect(hook.getCurrent().phase).toBe('ready');
                expect(hook.getCurrent().specs.some(spec => spec.id === 'wait')).toBe(false);
            });
            await act(async () => { releaseOld?.(Response.json({ content: { t: 'plain', v: {} }, version: 1 })); });
            expect(hook.getCurrent().specs.some(spec => spec.id === 'wait')).toBe(false);
        } finally {
            releaseOld?.(Response.json({ content: { t: 'plain', v: {} }, version: 1 }));
            await hook.unmount();
        }
    });

    it('shares one discovery admission across Workflow and hook pickers for the same demanded target', async () => {
        const { readCachedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        const hook = await renderHook(() => [
            useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }),
            useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }, 'before'),
            useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }, 'after'),
        ]);
        try {
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => expect(hook.getCurrent().every(catalog => catalog.phase === 'ready')).toBe(true));
            const entry = readCachedDaemonMergedProjectionCacheEntry({ machineId: 'machine-1', serverId, sections: WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS });
            expect(entry?.workflowActionCatalog.current?.readers).toBe(3);
            const [steps, before, after] = hook.getCurrent();
            expect(steps.specs.some(spec => spec.id === 'wait')).toBe(true);
            expect(steps.specs.some(spec => spec.id === 'workspace.tabs.open')).toBe(false);
            for (const hooks of [before, after]) {
                expect(hooks.specs.some(spec => spec.id === 'wait')).toBe(false);
                expect(hooks.specs.some(spec => spec.id === 'workspace.tabs.open')).toBe(true);
                expect(hooks.specs.some(spec => spec.id === 'transcript.unfollow')).toBe(true);
            }
            const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: { wait: { enabled: false } } });
            await act(async () => {
                storage.getState().applySettingsForScope({ serverId, accountId: 'account-a' }, settingsParse({ actionsSettingsV1 }), 2);
            });
        } finally { await hook.unmount(); }
        expect(readCachedDaemonMergedProjectionCacheEntry({ machineId: 'machine-1', serverId, sections: WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS })?.workflowActionCatalog.current ?? null).toBeNull();
        const reopened = await renderHook(() => useWorkflowActionCatalog({ kind: 'machine', machineId: 'machine-1', serverId }));
        try {
            await vi.waitFor(() => expect(reopened.getCurrent().phase).toBe('ready'));
            expect(reopened.getCurrent().specs.some(spec => spec.id === 'wait')).toBe(false);
        } finally { await reopened.unmount(); }
    });

    it('reads agent-only Workflow choices through the addressed UI discovery Action', async () => {
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const result = await execute('action.spec.search', { purpose: 'workflow_step', query: 'wait', limit: 100 }, {
            surface: 'ui', serverId, expectedAccountId: 'account-a',
        });
        expect(result).toMatchObject({ ok: true });
        if (!result.ok) return;
        const { ActionSpecSearchResultSchema } = await import('@happier-dev/protocol/actions/specs/catalog');
        expect(ActionSpecSearchResultSchema.parse(result.result).actionSpecs.some(spec => spec.id === 'wait')).toBe(true);
        const complete = await execute('action.spec.search', { purpose: 'workflow_step', limit: null }, {
            surface: 'ui', serverId, expectedAccountId: 'account-a',
        });
        expect(complete).toMatchObject({ ok: true });
        if (!complete.ok) return;
        expect(ActionSpecSearchResultSchema.parse(complete.result).actionSpecs.map(spec => spec.id)).toContain('wait');
    });

    it.each(['pending', 'unavailable'] as const)('recovers the open Add Action submenu from %s Machine discovery', async (initial) => {
        const gate = createDeferred<void>();
        let requested = false;
        transportUnavailable = initial === 'unavailable';
        holdProjection = () => {
            requested = true;
            return gate.promise;
        };
        const { WorkflowAddBlockMenu } = await import('../editor/WorkflowAddBlockMenu');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu testID="add" scopeLabel="Workflow" onAdd={onAdd}
            composerScope={{ kind: 'machine', machineId: 'picker-machine', serverId }} />);
        const command = 'selection-list:add-action:option:add-action:machines.command.run';
        const webhook = 'selection-list:add-action:option:add-action:webhooks.call';
        const retry = 'add-action-retry';
        try {
            await screen.pressByTestIdAsync('add');
            await screen.pressByTestIdAsync('selection-list:add-root:option:add-action');
            let readsBeforeRetry: number | undefined;
            if (initial === 'unavailable') {
                await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
                expect(screen.getTextContent()).toContain('workflows.page.blocks.actionCatalogLoadFailed');
                expect(screen.getTextContent()).toContain('common.retry');
                // The Machine only adds its plugins' Actions: Happier's own stay within reach.
                await waitForHomeGovernance(() => expect(screen.findByTestId(command)).not.toBeNull());
                readsBeforeRetry = manifestReads;
                transportUnavailable = false;
                await screen.pressByTestIdAsync(retry);
            } else {
                expect(screen.findByTestId(command)).toBeNull();
                expect(screen.findByTestId(webhook)).toBeNull();
                await waitForHomeGovernance(() => expect(requested).toBe(true));
                expect(screen.getTextContent()).toContain('common.loading');
                expect(screen.getTextContent()).not.toContain('selectionList.emptyMatch');
            }
            await act(async () => { gate.resolve(); });
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(command)).not.toBeNull();
                expect(screen.findByTestId(webhook)).not.toBeNull();
                expect(screen.findByTestId(retry)).toBeNull();
            });
            if (readsBeforeRetry !== undefined) expect(manifestReads - readsBeforeRetry).toBe(1);
            await screen.pressByTestIdAsync(webhook);
            expect(onAdd).toHaveBeenCalledExactlyOnceWith({ kind: 'action', actionId: 'webhooks.call' });
        } finally {
            gate.resolve();
        }
    });

    it('names a step after the plugin Action it was added from', async () => {
        const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
        const { createWorkflowLeafBlock } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        const { WorkflowAddBlockMenu } = await import('../editor/WorkflowAddBlockMenu');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const actionId = formatQualifiedPluginActionId({ pluginId: 'acme.deploy', localId: 'ship' });
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu testID="add" scopeLabel="Workflow" onAdd={onAdd}
            composerScope={{ kind: 'machine', machineId: 'machine-1', serverId }} />);
        const row = `selection-list:add-action:option:add-action:${actionId}`;
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-action');
        await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
        await screen.pressByTestIdAsync(row);
        expect(createWorkflowLeafBlock(onAdd.mock.lastCall![0], new Set())).toMatchObject({ kind: 'action', actionId, name: 'Ship it' });
    });

    it('skips validateWorkflowEditorDraft and daemon Action catalog discovery for read-only built-in Action steps in WorkflowRunSteps', async () => {
        const authoringMod = await import('@/sync/domains/workflows/workflowAuthoring');
        const validateSpy = vi.spyOn(authoringMod, 'validateWorkflowEditorDraft');
        const { WorkflowRunSteps } = await import('../run/WorkflowRunSteps');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const definition = createWorkflowDefinitionFixture({
            blocks: [{
                kind: 'action',
                id: 'list-machines',
                actionId: 'machines.list',
                input: {},
            }],
        });
        validateSpy.mockClear();
        manifestReads = 0;
        try {
            const screen = await renderScreen(
                <WorkflowRunSteps
                    runId="readonly-builtin-action-run"
                    presentEngine={() => { throw new Error('An Action step has no Agent to name.'); }}
                    machineId="picker-machine"
                    serverId={serverId}
                    definition={definition}
                    invocations={[]}
                    structure={new Map()}
                    selectedInvocationId={null}
                    onSelectInvocation={() => {}}
                    occurrenceLabel={() => null}
                    testIDPrefix="readonly-steps"
                />,
            );
            try {
                expect(screen.getTextContent()).toContain('Happier');
                expect(validateSpy).not.toHaveBeenCalled();
                expect(manifestReads).toBe(0);
                expect(sectionsRead.size).toBe(0);
            } finally {
                await screen.unmount();
            }
        } finally {
            validateSpy.mockRestore();
        }
    });

    describe('a saved plugin Action on its step', () => {
        const pluginId = 'acme.deploy';
        const fields = [{ path: 'shipTo', title: 'Where to ship', widget: 'text' as const }];

        async function renderStep(options: Readonly<{
            machineId: string | null; localId?: string; input?: WorkflowActionLeafV1['input'];
            inputHints?: Readonly<{ fields: typeof fields }>; openSettings?: (part: string) => void;
            /** The trigger's "Do an action" rows instead of a workflow's step. */
            then?: true;
        }>) {
            const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
            const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
            const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
            const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
            const { WorkflowActionBlockEditor } = await import('../editor/WorkflowActionBlockEditor');
            const { WorkflowSettingsOpenerContext } = await import('../editor/workflowSettingsReveal');
            const { TriggerPopover } = await import('../triggers/TriggerPopover');
            // What the App itself carries for an installed plugin: its name and its Actions' own words.
            const pluginUiProjection = { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: { [pluginId]: {
                ...projection.installedPackagesById[pluginId], actionPresentationsById: {
                    ship: { title: 'Ship it', dangerLevel: 'safe' as const, ...(options.inputHints ? { inputHints: options.inputHints } : {}) },
                } } } } as unknown as typeof EMPTY_PLUGIN_UI_PROJECTION;
            const block: WorkflowActionLeafV1 = { kind: 'action', id: 'ship',
                actionId: formatQualifiedPluginActionId({ pluginId, localId: options.localId ?? 'ship' }),
                input: options.input ?? { rawStoredKey: { kind: 'literal', value: 'kept' } } };
            const changed = vi.fn();
            const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection, pluginBrowserProjection: null, phase: 'establishing', interactionEnabled: false, machineId: null, serverId,
                platform: 'web', accountLifetime: null, reloadConnectedAccountProjection: () => {},
                clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
            }}><WorkflowSettingsOpenerContext.Provider value={options.openSettings ?? null}>
                {options.then ? <TriggerPopover testID="saved" anchorRef={{ current: null }} onRequestClose={() => {}}
                    whenKinds={['turnEnds']} sessionId={null} workflowOptions={[]} machineId={options.machineId} serverId={serverId} onSubmit={changed}
                    initial={{ when: { kind: 'turnEnds' }, enabled: true,
                        then: { kind: 'doAction', actionId: block.actionId, input: { rawStoredKey: 'kept' } } }} />
                : <WorkflowActionBlockEditor block={block} draft={createWorkflowEditorDraft({ draftId: 'saved-action', blocks: [block] })}
                    ordinal={1} total={1} actions={[]} onSelect={() => {}} onChangeBlock={changed} testIDPrefix="saved"
                    composerScope={{ kind: 'machine', machineId: options.machineId, serverId }} />}
            </WorkflowSettingsOpenerContext.Provider></AppShellPluginUiProjectionValueProvider>);
            return { screen, changed };
        }
        const settled = async (check: () => void) =>
            (await import('@/dev/testkit/harness/homeGovernanceHarness')).waitForHomeGovernance(check);

        it('names the Action and its plugin and leads to the computer choice while no computer is chosen', async () => {
            const openSettings = vi.fn();
            const { screen, changed } = await renderStep({ machineId: null, openSettings });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionNeedsComputer'));
            const text = screen.getTextContent();
            expect(text).toContain('Ship it');
            expect(text).toContain('Deploy');
            expect(text).not.toMatch(/raw ?stored ?key/i);
            expect(text).not.toContain('acme.deploy');
            expect(text).not.toContain('workflows.page.blocks.actionNotInCatalog');
            const choose = screen.findAll(node => node.props.testID === 'saved-action-ship-missing-action' && typeof node.props.onPress === 'function')[0];
            await act(async () => choose!.props.onPress());
            expect(openSettings).toHaveBeenCalledWith('defaults');
            expect(changed).not.toHaveBeenCalled();
        });

        it('shows the named fields without a computer when the App carries all the step uses', async () => {
            const { screen } = await renderStep({ machineId: null, inputHints: { fields },
                input: { shipTo: { kind: 'literal', value: 'staging' } } });
            await settled(() => expect(screen.getTextContent()).toContain('Where to ship'));
            expect(screen.getTextContent()).toContain('Ship it');
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNeedsComputer');
        });

        it('reads the Action from the computer that answers', async () => {
            deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projectionDigest: 'e'.repeat(64), projection: { ...projection, actionsById: {
                    'acme.deploy/ship': { ...projection.actionsById['acme.deploy/ship'], title: 'Ship from here', inputHints: { fields } } } } }));
            const { screen } = await renderStep({ machineId: 'machine-1', input: { shipTo: { kind: 'literal', value: 'staging' } } });
            await settled(() => expect(screen.getTextContent()).toContain('Ship from here'));
            expect(screen.getTextContent()).toContain('Where to ship');
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNeedsComputer');
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNotInCatalog');
        });

        it('calls an Action missing only when the computer that answers does not know it', async () => {
            const { screen } = await renderStep({ machineId: 'machine-1', localId: 'retired' });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionNotInCatalog'));
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNeedsComputer');
        });

        it('says that the chosen computer cannot be reached and leads to another one', async () => {
            transportUnavailable = true;
            const openSettings = vi.fn();
            const { screen, changed } = await renderStep({ machineId: 'machine-1', openSettings });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionComputerUnreachable'));
            const text = screen.getTextContent();
            expect(text).toContain('Ship it');
            expect(text).toContain('Deploy');
            expect(text).not.toMatch(/raw ?stored ?key/i);
            expect(text).not.toContain('common.requestFailed');
            expect(text).not.toContain('workflows.page.blocks.actionNotInCatalog');
            const choose = screen.findAll(node => node.props.testID === 'saved-action-ship-missing-action' && typeof node.props.onPress === 'function')[0];
            await act(async () => choose!.props.onPress());
            expect(openSettings).toHaveBeenCalledWith('defaults');
            expect(changed).not.toHaveBeenCalled();
        });

        it('reads the Action once the computer answers again, where no other computer can be chosen', async () => {
            transportUnavailable = true;
            const { screen } = await renderStep({ machineId: 'machine-1' });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionComputerUnreachable'));
            transportUnavailable = false;
            const retry = screen.findAll(node => node.props.testID === 'saved-action-ship-missing-action' && typeof node.props.onPress === 'function')[0];
            await act(async () => retry!.props.onPress());
            await settled(() => expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionComputerUnreachable'));
            expect(screen.getTextContent()).toContain('Ship it');
        });

        it('keeps the failure of a computer that answers', async () => {
            // It answers, but with a catalog the App can't read.
            deferred = { ...deferred, manifest: { ...deferred.manifest, projectionDigest: 'unreadable' } };
            const { screen } = await renderStep({ machineId: 'machine-1' });
            await settled(() => expect(screen.getTextContent()).toContain('common.requestFailed'));
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionComputerUnreachable');
        });

        it('offers to turn on a plugin that is off for the Account', async () => {
            const { PluginAvailabilityActionHttpPathsV1 } = await import('@happier-dev/protocol/plugins/availability');
            const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
            // The computer's own answer while the plugin is off there: still installed, switched off, none of its Actions.
            const publishComputer = (generation: number, enabled: boolean) => {
                deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1, projectionDigest: String(generation).repeat(64), projection: { ...projection, generation,
                        installedPackagesById: { [pluginId]: { ...projection.installedPackagesById[pluginId], enabled } },
                        actionsById: enabled ? { 'acme.deploy/ship': { ...projection.actionsById['acme.deploy/ship'], inputHints: { fields } } } : {} } }));
            };
            publishComputer(4, false);
            const intentReads = [{ pluginId, response: { availabilityCursor: 1, hostingCapability: { enabled: false as const },
                packageAssets: [], uiArtifacts: [], release: null, intent: { pluginId, desiredVersion: null, enabled: false,
                    offlineUiHosting: 'disabled' as const, writableCollections: [], revision: 'disabled-1' } } }];
            network.setHttpResponder(async (input) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                    return Response.json({ availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads });
                }
                return null;
            });
            await act(async () => replacePluginAccountAvailabilityProjection({ scope: captureActiveServerAccountScopeLifetime()!.scope,
                snapshot: { availabilityCursor: 1, materializations: [], snapshots: [], intentReads } }));
            const { screen } = await renderStep({ machineId: 'machine-1', input: { shipTo: { kind: 'literal', value: 'staging' } } });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionPluginOff'));
            expect(screen.getTextContent()).toContain('inbox.pluginTurnOn');
            expect(screen.getTextContent()).toContain('Ship it');
            expect(screen.getTextContent()).not.toMatch(/ship ?to|staging/i);
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNotInCatalog');

            // Turned on for the Account; the computer still answers with what it knew before.
            await act(async () => replacePluginAccountAvailabilityProjection({ scope: captureActiveServerAccountScopeLifetime()!.scope,
                snapshot: { availabilityCursor: 2, materializations: [], snapshots: [], intentReads: intentReads.map(read => ({ ...read,
                    response: { ...read.response, availabilityCursor: 2, intent: { ...read.response.intent, enabled: true, revision: 'enabled-2' } } })) } }));
            const waits = () => {
                expect(screen.getTextContent()).toContain('common.loading');
                expect(screen.getTextContent()).toContain('Ship it');
                expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionPluginOff');
                expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionUnavailable');
                expect(screen.getTextContent()).not.toMatch(/ship ?to|staging/i);
                expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNotInCatalog');
            };
            await settled(waits);
            // It publishes its list again, for other reasons, before it has taken up the plugin.
            for (const generation of [5, 6]) {
                const read = manifestReads;
                publishComputer(generation, false);
                await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId }, 'refresh'));
                await settled(() => expect(manifestReads).toBeGreaterThan(read));
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
                waits();
            }
            publishComputer(7, true);
            await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId }, 'refresh'));
            await settled(() => expect(screen.getTextContent()).toContain('Where to ship'));
            expect(screen.getTextContent()).not.toContain('common.loading');
        });

        it('says in one sentence that the computer does not offer an Action the App has words for', async () => {
            deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projectionDigest: 'f'.repeat(64), projection: { ...projection, actionsById: {} } }));
            const { screen } = await renderStep({ machineId: 'machine-1' });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionUnavailable'));
            expect(screen.getTextContent()).toContain('Ship it');
            expect(screen.getTextContent()).toContain('Deploy');
            expect(screen.getTextContent()).not.toMatch(/raw ?stored ?key/i);
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionNotInCatalog');
        });

        it('waits on a trigger too until the computer has taken up the plugin, then names what it does not offer', async () => {
            const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
            const publishComputer = (generation: number, enabled: boolean) => {
                deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1, projectionDigest: String(generation).repeat(64), projection: { ...projection, generation, actionsById: {},
                        installedPackagesById: { [pluginId]: { ...projection.installedPackagesById[pluginId], enabled } } } }));
            };
            publishComputer(4, false);
            const { screen } = await renderStep({ machineId: 'machine-1', then: true });
            await settled(() => expect(screen.getTextContent()).toContain('common.loading'));
            expect(screen.getTextContent()).toContain('Ship it');
            expect(screen.getTextContent()).not.toContain('workflows.page.blocks.actionUnavailable');
            publishComputer(5, true);
            await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId: 'machine-1', serverId }, 'refresh'));
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionUnavailable'));
            expect(screen.getTextContent()).toContain('Ship it');
            expect(screen.getTextContent()).not.toContain('acme.deploy');
            expect(screen.getTextContent()).not.toMatch(/raw ?stored ?key/i);
        });

        it.each([
            ['its own switch', { machineEnabled: false }],
            ['its organization', { machineEnabled: true, organizationPolicy: { rule: 'blocked', organization: 'Acme' } }],
        ] as const)('does not wait for a plugin that %s keeps off on the computer', async (_by, facts) => {
            deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                protocolVersion: 1, projectionDigest: 'f'.repeat(64), projection: { ...projection, actionsById: {},
                    installedPackagesById: { [pluginId]: { ...projection.installedPackagesById[pluginId], enabled: false } } } }));
            capabilitiesAnswer = { protocolVersion: 1, results: { 'tool.plugins': { ok: true, checkedAt: 1, data: {
                installedPlugins: [{ pluginId, title: 'Deploy', description: null, version: '1.0.0', enabled: false, accountEnabled: true,
                    source: { kind: 'path', locator: '/plugins/acme.deploy' }, install: { mode: 'linked', manifestVersion: '1.0.0' },
                    compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [], ...facts }] } } } };
            const { screen } = await renderStep({ machineId: 'machine-1' });
            await settled(() => expect(screen.getTextContent()).toContain('workflows.page.blocks.actionUnavailable'));
            expect(screen.getTextContent()).not.toContain('common.loading');
            expect(screen.getTextContent()).not.toMatch(/raw ?stored ?key/i);
        });
    });
});
