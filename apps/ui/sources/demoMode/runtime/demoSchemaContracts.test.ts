// @vitest-environment jsdom
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DECISION_ACTION_IDS, INBOX_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_TURN_CANCEL_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { CLIPBOARD_ACTION_IDS } from '@happier-dev/protocol/actions/clipboardActionIdsV1';
import { EXTERNAL_LINK_ACTION_IDS } from '@happier-dev/protocol/actions/externalLinkActionIdsV1';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { SESSION_TERMINAL_ACTION_IDS } from '@happier-dev/protocol/actions/sessionTerminalActionIdsV1';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { SessionInteractionResponseSuccessSchema } from '@happier-dev/protocol/actions/specs/session/interaction';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { parseCapabilitiesDetectResponse, PluginMarketplaceCapabilityDataV1Schema } from '@happier-dev/protocol/capabilities';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import {
    DaemonTerminalCloseResponseSchema, DaemonTerminalEnsureResponseSchema, DaemonTerminalInputResponseSchema,
    DaemonTerminalListResponseV1Schema, DaemonTerminalResizeResponseSchema,
} from '@happier-dev/protocol/daemon/terminal';
import { MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachinePoolViewV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { ProjectAccountRowV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS, WorkspaceStatFileResponseSchema } from '@happier-dev/protocol/rpc';
import { ScmBackendDescribeResponseSchema, ScmDiffCommitResponseSchema, ScmDiffFileResponseSchema, ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { SessionOrganizationSnapshotSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { TerminalStreamInputResponseSchema } from '@happier-dev/protocol/terminal/input';
import { TerminalStreamAckResponseSchema, TerminalStreamReadResponseSchema } from '@happier-dev/protocol/terminal/stream';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamIdentityConnectionV1Schema } from '@happier-dev/protocol/teams/identity/connection';
import { TeamMembershipV1Schema } from '@happier-dev/protocol/teams/membership';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { DemoActionDispatch, DemoRpcRequest } from '@/sync/runtime/demoDispatchSlots';
import { installDemoBrowserStorage } from './demoStorage';

const registrations = vi.hoisted(() => ({ actions: new Set<ActionId>(), rpc: new Set<string>() }));
vi.mock('./demoBackend', async importOriginal => {
    const original = await importOriginal<typeof import('./demoBackend')>();
    return {
        ...original,
        createDemoBackend(origin: string) {
            const backend = original.createDemoBackend(origin);
            // Observe registrations while retaining the actual handlers and dispatch behavior.
            const { registerAction, registerRpc } = backend;
            vi.spyOn(backend, 'registerAction').mockImplementation((id, handler) => {
                if (registrations.actions.has(id)) throw new Error(`Duplicate demo Action registration: ${id}`);
                registrations.actions.add(id);
                registerAction(id, handler);
            });
            vi.spyOn(backend, 'registerRpc').mockImplementation((method, handler) => {
                if (registrations.rpc.has(method)) throw new Error(`Duplicate demo RPC registration: ${method}`);
                registrations.rpc.add(method);
                registerRpc(method, handler);
            });
            return backend;
        },
    };
});

installDemoBrowserStorage();
const triageManifestSource = '../../../../../packages/plugins/triage/src/manifest';
const { PLUGIN_MANIFEST } = await vi.importActual<{ PLUGIN_MANIFEST: unknown }>(triageManifestSource);
const triage = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
afterAll(installBundledPluginUiDeclarationsForTests([{
    pluginId: triage.id, pluginVersion: triage.version, packageName: '@happier-dev/plugins-triage',
    displayName: 'Triage', entriesById: projectPluginPortableUiDeclarationsV1(triage),
}]));
afterAll(installBrowserStorageLockBoundary());
const { bootDemoRuntime } = await import('./demoBoot');
const { backend, story, scope } = await bootDemoRuntime(new URL('/?capture', location.href));
const { storage } = await import('@/sync/domains/state/storage');
const actions = new Set<ActionId>();
const methods = new Set<string>();
const machine = { serverId: scope.serverId, machineId: story.machines[0].id };
const context = { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
const presentUser = { ...context, authority: 'present_user', actionCaller: { kind: 'host' } } as const;
const sessionId = story.featuredSessionId;
const missingId = 'demo-unseeded';
const rootPath = story.checkout.root;
const path = story.checkout.diff.path;
const discussionId = story.discussion.summary.id;
const definitionId = story.workflow.id;
const runId = story.workflow.runSteps.at(-1)!.run.id;
const team = { v: 1, teamId: story.team.summary.id };
const deployment = { serverId: scope.serverId, environmentId: story.deployment.environment.environment.id };
const deploymentId = story.deployment.receipt.deployment.id;
const registryItem = story.plugins.items[0].summary;
const registry = { kind: registryItem.kind, sourceId: registryItem.sourceId, itemId: registryItem.itemId };
const [ , permissionAction ] = DECISION_ACTION_IDS;

it('advertises bundled plugin UI and projects the packaged Tasks aliases in Demo', async () => {
    const features = await backend.fetch(new URL('/v1/features', location.origin)).then(response => response.json());
    expect(readServerEnabledBit(features, 'plugins.ui.reactNativeBundles')).toBe(true);
    const projection = readPluginAccountAvailability(scope).readAccountUiProjection();
    const tasks = Object.values(projection?.surfacePlacementsById ?? {}).find(placement =>
        placement.binding.container === 'appPage' && placement.binding.destination.pluginId === triage.id
        && placement.binding.destination.localId === 'tasks');
    expect(tasks?.routeAliases?.map(alias => alias.pathname)).toEqual(['/zen', '/zen/new', '/zen/view', '/zen/[id]']);
});

async function action(id: ActionId, input: unknown, errorCode?: string,
    caller: Parameters<DemoActionDispatch>[2] = context, options?: Parameters<DemoActionDispatch>[3]) {
    const schema = getActionSpec(id).outputSchema;
    if (!schema) throw new Error(`Missing ${id} result schema`);
    const envelope = ActionExecuteResultSchema.parse(await backend.dispatchAction(id, input, caller, options));
    if (errorCode) expect(envelope).toMatchObject({ ok: false, errorCode });
    else {
        if (!envelope.ok) throw new Error(`${id} refused: ${envelope.errorCode ?? envelope.error}`);
        schema.parse(envelope.result);
        actions.add(id);
    }
    return envelope;
}

function dispatchRpc(method: string, payload: unknown, target: DemoRpcRequest['target'] = { kind: 'machine', id: machine.machineId }) {
    return backend.dispatchRpc({ target, method, payload });
}

async function rpc<T>(method: string, payload: unknown, schema: { parse(value: unknown): T }, target?: DemoRpcRequest['target']) {
    const value = schema.parse(await dispatchRpc(method, payload, target));
    methods.add(method);
    return value;
}

it.each([
    ['artifact.get', { artifactId: story.artifacts[0].id }],
    ['artifact.access.grants.list', { artifactId: definitionId }],
    ['prompts.library.list', {}],
    ['prompt_doc.get', { artifactId: 'demo-checkout-prompt' }],
    ['memory.read', { ref: { kind: 'doc', artifactId: 'demo-checkout-memory', serverId: scope.serverId } }],
    ['boards.list', {}],
    ['boards.apply', { intent: { kind: 'update', boardId: story.board.id, patch: { mode: 'by_status' } } }],
    ['home.hub.layout.get', {}],
    ['machines.vitals.get', machine],
    ['machines.vitals.history.get', { ...machine, range: '1h' }],
    ['machines.pools.list', {}],
    ['projects.list', { serverId: scope.serverId }],
    ['projects.sources.list', { serverId: scope.serverId }],
    ['projects.sources.read', { serverId: scope.serverId, sourceId: story.projects.sources[0].id }],
    ['registries.sources.list', { kind: registry.kind }],
    ['registries.items.list', { kind: registry.kind, sourceIds: [registry.sourceId] }],
    ['registries.items.read', registry],
    ['teams.list', { v: 1, scope: 'member', archived: 'active' }],
    ['teams.get', team],
    ['teams.members.list', { ...team, filter: 'all' }],
    ['teams.members.get', { ...team, membershipId: story.team.members[0].id }],
    ['teams.identity.connections.list', team],
    ['teams.directory.sources.list', team],
    ['deployments.environments.list', { serverId: scope.serverId }],
    ['deployments.environments.get', deployment],
    ['deployments.receipts.list', deployment],
    ['deployments.receipts.get', { ...deployment, deploymentId }],
    ['deployments.domains.list', deployment],
    ['deployments.logs.read', { ...deployment, deploymentId, kind: 'runtime' }],
    ['settings.set', { anchor: 'appearance.themeMode', value: 'dark' }],
    ['workflow.trigger.list', { scope: 'account_all' }],
    ['workflow.trigger.list', { scope: 'account_inline' }],
    [INBOX_GET_ACTION_ID_V1, { projection: 'automation_attention' }],
    ['workflow.definition.list', {}],
    ['workflow.definition.get', { definitionId }],
    ['workflow.run.start', { runId: 'e29a8724-bfb1-4c6f-8507-e473545226ee', source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } } }],
    ['workflow.run.list', {}],
    ['workflow.run.get', { runId }],
    ['workflow.activity.list', { includeRunDisplay: true }],
    ['workflow.run.invocations.list', { runId, includeContent: true }],
    ['discussion.list', {}],
    ['discussion.get', { discussionId }],
    ['discussion.read', { discussionId }],
    ['discussion.post', { discussionId, content: story.discussion.reply.content }],
    ['discussion.reply', story.discussion.reply],
    ['session.status.get', { sessionId, readiness: true }],
    [SESSION_SPAWN_NEW_ACTION_ID_V1, { executionTarget: machine, directory: { kind: 'path', path: rootPath },
        agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude } }],
    [SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: story.sessions[1].id, message: 'Describe this checkout', localId: 'schema-audit' }],
    [SESSION_TURN_CANCEL_ACTION_ID_V1, { sessionId: story.sessions[1].id }],
] satisfies [ActionId, unknown][])('%s emits the Action owner result', async (id, input) => {
    await action(id, input);
});

it.each([
    ['workflow.definition.get', { definitionId: missingId }],
    ['artifact.access.grants.list', { artifactId: missingId }],
    ['machines.vitals.get', { ...machine, machineId: missingId }],
    ['file.editor.save', {}],
    ['file.editor.resolve', { resolution: 'useMine' }],
    ...SESSION_TERMINAL_ACTION_IDS.map(id => [id, {}] as const),
] satisfies (readonly [ActionId, unknown])[])('%s emits a typed unavailable Action envelope', async (id, input) => {
    await action(id, input, 'demo_unavailable');
});

it('keeps secrets, deletion and Reviews unavailable to the demo host', async () => {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    for (const [id, input] of [
        ['account.apiTokens.create', { label: 'Preview token' }],
        ['artifact.delete', { artifactId: story.artifacts[0].id }],
        ['review.start', { sessionId }],
    ] satisfies [ActionId, unknown][]) {
        expect(await executor.execute(id, input, presentUser)).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    }
});

const fileReads = [
    [FILESYSTEM_BROWSER_ACTION_IDS_V1.listRoots, {}],
    [FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory, { path: rootPath, includeFiles: true }],
    [FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles, { rootPath }],
    ['daemon.filesystem.readFile', { rootPath, path }],
    ['daemon.filesystem.listDirectory', { rootPath, path: '.' }],
    ['daemon.filesystem.getDirectoryTree', { rootPath, path: '.', maxDepth: 2 }],
] satisfies [ActionId, unknown][];

it.each(fileReads)('%s validates the Action and its bound RPC aliases', async (id, input) => {
    await action(id, input);
    const { outputSchema, bindings } = getActionSpec(id);
    if (!outputSchema) throw new Error(`Missing ${id} result schema`);
    for (const method of [bindings?.rpcMethod, ...(bindings?.rpcMethodAliases ?? [])]) {
        if (method) await rpc(method, input, outputSchema);
    }
});

it('validates Copy and Get Happier at the host boundary', async () => {
    const copy = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
    const link = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    try {
        await action(CLIPBOARD_ACTION_IDS[0], { text: 'Northstar' });
        await action(EXTERNAL_LINK_ACTION_IDS[0], { url: 'https://happier.dev/' });
    } finally {
        copy.mockRestore();
        link.mockRestore();
    }
});

it('reads the declaration-backed appearance setting without opening Account credentials', async () => {
    expect(await action('settings.get', { anchor: 'appearance.themeMode' })).toMatchObject({
        result: { value: storage.getState().localSettings.themePreference },
    });
});

it('serves the built-in roles as the Demo Account role catalog', async () => {
    const listed = await action('roles.list', {});
    expect(listed.ok && listed.result).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ roleId: 'orchestrator' })]) });
    const read = await action('roles.get', { roleId: 'orchestrator' });
    expect(read.ok && read.result).toMatchObject({ roleId: 'orchestrator', role: { name: 'Orchestrator' } });
});

it('toggles both mounted sidebars through the UI Action front door without an explicit Account', async () => {
    const { registerShellColumnActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const caller = { surface: 'ui' } as const;
    const executor = createDefaultActionExecutor();
    for (const column of ['navigation', 'side'] as const) {
        let visible = false;
        const unmount = registerShellColumnActionOwner(column, () => ({
            present: true, available: true, visible, setVisible: value => { visible = value; },
        }));
        try {
            const input = column === 'navigation' ? {} : { column };
            const opened = await executor.execute('shell.column.set', { ...input, visible: true }, caller);
            expect(opened).toMatchObject({ ok: true, result: { ok: true } });
            await action('shell.column.set', { ...input, visible: true }, undefined, caller);
            expect(await action('shell.column.get', input, undefined, caller)).toMatchObject({ result: { visible: true } });
            await action('shell.column.set', { ...input, visible: false }, undefined, caller);
            expect(visible).toBe(false);
        } finally {
            unmount();
        }
    }
    let activeTab = 'overview';
    const scopeActionOwner = { kind: 'shell.column', column: 'main', read: () => ({
        present: true, available: true, visible: true, tabs: ['overview', 'code'], activeTab,
        setVisible: () => {}, selectTab: (tab: string) => { activeTab = tab; },
    }) } as const;
    const projectExecutor = createDefaultActionExecutor({ scopeActionOwner });
    expect(await projectExecutor.execute('shell.column.set', { column: 'main', visible: true, tab: 'code' }, caller))
        .toMatchObject({ ok: true, result: { ok: true } });
    expect(await projectExecutor.execute('shell.column.get', { column: 'main' }, caller))
        .toMatchObject({ ok: true, result: { visible: true, activeTab: 'code' } });
});

it('reads the story Project Overview through the canonical stock layout', async () => {
    const checkout = storage.getState().projectAccountRows?.workspaceRefs.find(ref => ref.projectKey);
    if (!checkout?.projectKey) throw new Error('Missing story Project');
    const surface = { ...scope, owner: { kind: 'project', projectId: checkout.projectKey } };
    expect(await action('widgets.item.list', { surface }, undefined, presentUser)).toMatchObject({
        result: { state: 'missing', canEdit: false, instances: expect.arrayContaining([
            expect.objectContaining({ instance: expect.objectContaining({ id: 'code' }) }),
        ]) },
    });
    expect(await action('widgets.area.layout.list', { surface }, undefined, presentUser)).toMatchObject({
        result: { layouts: [expect.objectContaining({ name: 'Overview', isDefault: true, revision: null })] },
    });
    for (const subject of [
        { kind: 'project', serverId: scope.serverId, projectKey: checkout.projectKey },
        { kind: 'environment', ...deployment },
    ]) {
        expect(await action('workflow.trigger.list', { subject })).toMatchObject({
            ok: true, result: { sets: [], attached: [], skippedNotSharedCount: 0 },
        });
    }
});

it('opens the Scripts and Dev servers inventories on a story checkout without Machine access', async () => {
    const checkout = storage.getState().projectAccountRows?.workspaceRefs.find(ref => ref.rootPath === rootPath);
    if (!checkout) throw new Error('Missing story checkout');
    const workspace = { ...machine, workspaceId: checkout.id, rootPath };
    for (const kind of ['scripts', 'services'] as const) {
        expect(await action('projects.inspect', { workspace, read: { kind } }, undefined, presentUser)).toMatchObject({
            ok: true, result: { definition: { basis: { kind: 'absent' }, document: null }, detection: { entries: [] } },
        });
    }
    await action('projects.inspect', { workspace: { ...workspace, rootPath: '/unseeded' } }, 'demo_unavailable');
});

it('applies and resets the mounted Session, Workflow, Discussion and Settings views', async () => {
    const {
        registerSessionListScopeActionOwner, registerWorkflowViewScopeActionOwner,
        registerDiscussionListScopeActionOwner, registerSettingsColumnFilterScopeActionOwner,
    } = await import('@/sync/ops/actions/scopeActionFamily');
    const { resolveSessionListViewContextDefaults } = await import('@/components/sessions/shell/search/sessionListViewFilters');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { DEFAULT_WORKFLOW_LIST_FILTER_V1 } = await import('@happier-dev/protocol/workflows/listing/workflowListFilterV1');
    const { DEFAULT_WORKFLOW_RUN_LIST_FILTER_V1 } = await import('@happier-dev/protocol/workflows/listing/workflowRunListFilterV1');
    const { DEFAULT_DISCUSSION_LIST_FILTER_V1 } = await import('@happier-dev/protocol/discussions/listing/discussionListFilterV1');
    const viewContext = { kind: 'global' } as const;
    const { defaults, contextKey } = resolveSessionListViewContextDefaults(viewContext, [], 'all');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing story Home');
    let sessionFilters = defaults;
    const coverage = 'complete' as const;
    const selectedSpaceId = 'all';
    onTestFinished(registerSessionListScopeActionOwner(() => ({
        filters: sessionFilters, viewContext, viewContextKey: contextKey, corpusStorage: 'active', retentionScopeKey: 'demo',
        includeInactive: false, queryEnabled: true, followingAvailable: false, sourceAvailable: false,
        homeOptions: [], fixedHomeServerIds: [], spacesReady: true, spaceSettingsScope: scope, selectedSpaceId, coverage,
        updateFilters: next => { sessionFilters = typeof next === 'function' ? next(sessionFilters) : next; },
        resetFilters: () => { sessionFilters = defaults; },
    })));
    const filters = { searchQuery: 'checkout' };
    await action('session.list.view.set', { filters });
    expect(await action('session.list.view.get', {})).toMatchObject({ result: { filters } });
    await action('session.list.view.reset', {});
    expect(sessionFilters).toEqual(defaults);

    const filterResult = { coverage, matchedCount: 0 };
    let libraryQuery = '';
    onTestFinished(registerWorkflowViewScopeActionOwner(() => ({
        kind: 'library', lifetime, focused: true, view: 'all', filters: DEFAULT_WORKFLOW_LIST_FILTER_V1,
        searchQuery: libraryQuery, offeredViews: ['all'], visibleKeys: [], filterResult, selectedSpaceId,
        update: patch => { libraryQuery = patch.searchQuery ?? ''; return true; },
        reset: () => { libraryQuery = ''; return true; },
    })));
    await action('workflow.library.view.set', filters);
    expect(await action('workflow.library.view.get', {})).toMatchObject({ result: filters });
    await action('workflow.library.view.reset', {});
    expect(libraryQuery).toBe('');

    let runQuery = '';
    onTestFinished(registerWorkflowViewScopeActionOwner(() => ({
        kind: 'run', lifetime, focused: true, filters: DEFAULT_WORKFLOW_RUN_LIST_FILTER_V1,
        searchQuery: runQuery, visibleKeys: new Set(), filterResult, selectedSpaceId,
        update: patch => { runQuery = patch.searchQuery ?? ''; return true; },
        reset: () => { runQuery = ''; return true; },
    })));
    await action('workflow.run.view.set', filters);
    expect(await action('workflow.run.view.get', {})).toMatchObject({ result: filters });
    await action('workflow.run.view.reset', {});
    expect(runQuery).toBe('');

    let discussionQuery = '';
    onTestFinished(registerDiscussionListScopeActionOwner(() => ({
        lifetime, focused: true, filters: DEFAULT_DISCUSSION_LIST_FILTER_V1, searchQuery: discussionQuery, selectedSpaceId, coverage,
        update: patch => { discussionQuery = patch.searchQuery ?? ''; return true; },
        reset: () => { discussionQuery = ''; return true; },
    })));
    await action('discussion.list.view.set', { ...scope, filters: DEFAULT_DISCUSSION_LIST_FILTER_V1, ...filters });
    expect(await action('discussion.list.view.get', scope)).toMatchObject({ result: filters });
    await action('discussion.list.view.reset', scope);
    expect(discussionQuery).toBe('');

    let settingsQuery = '';
    const column = 'plugins';
    onTestFinished(registerSettingsColumnFilterScopeActionOwner(() => ({
        column, lifetime, presented: true, filters: {}, result: filterResult, searchQuery: settingsQuery,
        setSearchQuery: query => { settingsQuery = query; }, set: () => true, clear: () => { settingsQuery = ''; },
    })));
    const target = { ...scope, column };
    await action('settings.column.filter.set', { ...target, filters: {}, ...filters });
    expect(await action('settings.column.filter.get', target)).toMatchObject({ result: filters });
    await action('settings.column.filter.clear', target);
    expect(settingsQuery).toBe('');
});

it('lists and invokes the mounted palette and current controls and finds in a mounted surface', async () => {
    const { registerCommandPaletteActionCatalog } = await import('@/components/appShell/commandPalette/commandPaletteActionRuntime');
    const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { createFindSurfaceRegistry } = await import('@/keyboard/findSurfaceRegistry');
    const { registerFindActionRuntime } = await import('@/keyboard/findActionRuntime');
    const { createPdfFindModel } = await import('@/components/ui/media/pdf/pdfFindModel');
    let opened = false;
    const commandId = 'open-northstar';
    onTestFinished(registerCommandPaletteActionCatalog(() => [
        { id: commandId, title: 'Northstar Store', action: () => { opened = true; } },
    ]));
    expect(await action('ui.command_palette.list', {})).toMatchObject({ result: { commands: [{ id: commandId }] } });
    await action('ui.command_palette.invoke', { commandId });
    expect(opened).toBe(true);

    const command = {
        id: 'current-ui:open-files', retirementSignal: new AbortController().signal,
        command: { kind: 'hostLocal' as const, invoke: async () => ({ ok: true as const, result: 'files' }) },
    };
    let revealed = 0;
    const revealTarget = {
        id: 'current-ui:files-pane', retirementSignal: new AbortController().signal,
        command: { kind: 'hostReveal' as const, reveal: () => { revealed += 1; } },
    };
    onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
        invocationSurface, hostAction, readProjection: () => EMPTY_PLUGIN_UI_PROJECTION, readNavigationBinding: () => null,
        reader: {
            readCurrentUiContext: () => ({ navigation: { area: 'session', screen: 'session' }, commands: [{ id: command.id, title: 'Files' }] }),
            resolveCurrentUiCommand: id => id === command.id ? command : id === revealTarget.id ? revealTarget : null, subscribe: () => () => {},
        },
    })));
    expect(await action('ui.current_context.read', {})).toMatchObject({ result: { commands: [{ id: command.id }] } });
    expect(await action('ui.current_context.command.invoke', { commandId: command.id })).toMatchObject({ result: { value: 'files' } });
    expect(await action('ui.current_context.reveal', { targetId: revealTarget.id })).toMatchObject({ result: { revealed: true } });
    expect(revealed).toBe(1);

    const registry = createFindSurfaceRegistry();
    const controller = createPdfFindModel({ reveal() {} });
    controller.setDocument({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'Northstar Store' }] }) }) });
    onTestFinished(registerFindActionRuntime(registry));
    onTestFinished(() => controller.close());
    onTestFinished(registry.register({ surfaceId: 'demo-file', controller, containsFocus: () => true,
        open: controller.open, isOpen: () => controller.getSnapshot().open, isInputFocused: () => true }));
    await action('ui.find', { op: 'set', query: 'Northstar' });
    await controller.whenSettled();
    expect(await action('ui.find', { op: 'read' })).toMatchObject({ result: { status: 'results', total: 1 } });
});

it('opens the actual mounted prompt picker and dispatches its published controls', async () => {
    const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const composerRef = { kind: 'session', sessionId } as const;
    const history = {
        entries: [], coverage: 'complete' as const, hasMore: false, isLoading: false, error: false,
        progress: { pagesLoaded: 0, sessionsSearched: 0, totalSessions: 0 },
    };
    let opened = false;
    let selection: unknown;
    let applied: string | undefined;
    const picker = {
        select: (value: unknown) => { selection = value; return 'selected' as const; },
        apply: async (mode: string) => { applied = mode; return true; },
        history: { read: () => history, stop: () => history, page: async () => history, retry: async () => history },
    };
    onTestFinished(registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId }, {
        readScope: () => scope, readRevision: () => 1, replace: () => 1,
        readSnapshot: () => ({
            revision: 1, ref: composerRef, text: '', references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: true, editable: true, submittable: false, submitting: false, running: false },
        }),
        openPromptPicker: () => { opened = true; return true; },
        readPromptPicker: () => opened ? picker : null,
    }));
    expect(await action('ui.prompts.picker.open', { composerRef })).toMatchObject({ result: { status: 'opened', composerRef } });
    const selected = { kind: 'builtIn', token: 'summarize' };
    await action('ui.prompts.picker.select', { composerRef, selection: selected });
    expect(selection).toEqual(selected);
    await action('ui.prompts.picker.apply', { composerRef, mode: 'insert' });
    expect(applied).toBe('insert');
    expect(await action('ui.prompts.history', { composerRef, op: 'read' })).toMatchObject({ result: { status: 'ready', coverage: 'complete' } });
});

it('opens Sessions, the next request, saved drafts and the pet settings through their presentation owners', async () => {
    const { registerPendingNavigationRuntime } = await import('@/activity/source/pendingNavigationRuntime');
    const { getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { registerComposerPresentationTarget, registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
    const opened: string[] = [];
    expect(await action('session.open', { sessionId }, undefined, presentUser, {
        openSession: id => { opened.push(id); },
    })).toMatchObject({ result: { status: 'opened' } });
    expect(opened).toEqual([sessionId]);
    onTestFinished(registerPendingNavigationRuntime(async ({ expectedServerId }) => {
        expect(expectedServerId).toBe(scope.serverId);
        return { status: 'none' };
    }));
    await action('session.pending.next', {});
    await action('session.work.get', { sessionId });
    await action(INBOX_GET_ACTION_ID_V1, {});
    await action('ui.pet.choose', {}, undefined, presentUser, { openRoute: route => { opened.push(route); } });
    expect(opened.at(-1)).toBe('/settings/pets');

    let draftId: string | undefined;
    await action('session.authoring.open', { seed: { prompt: 'Review checkout copy' } }, undefined, presentUser, {
        sessionAuthoringPresentation: { navigateToNewSession: input => { draftId = input.draftId; } },
    });
    if (!draftId) throw new Error('Expected the canonical draft owner to open the seeded draft');
    expect(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })).toBeDefined();
    const ref = { kind: 'newSession', instanceId: 'demo-new-session-composer' } as const;
    await action('session.draft.open', { draftId });
    const composerRef = { kind: 'session', sessionId } as const;
    let text = '';
    onTestFinished(registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId }, {
        readScope: () => scope, readRevision: () => 1, replace: () => 1,
        readSnapshot: () => ({
            revision: 1, ref: composerRef, text, references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: true, editable: true, submittable: false, submitting: false, running: false },
        }),
        commitDocument: ({ mutation }) => { text = mutation.text ?? text; return { status: 'applied', revision: 2 }; },
    }));
    expect(await action('session.draft.append', { sessionId, text: 'Check the mobile totals' })).toMatchObject({
        result: { status: 'appended', sessionId },
    });
    expect(text).toBe('Check the mobile totals');
    const edits: unknown[] = [];
    onTestFinished(registerComposerPresentationTarget(ref, {
        readScope: () => scope, readRevision: () => 1, replace: () => 1,
        applyNewSessionDirectoryIntent: intent => { edits.push(intent); return true; },
        applyNewSessionModelIntent: async intent => { edits.push(intent); return true; },
        applyNewSessionAgentIntent: async intent => { edits.push(intent); return true; },
    }));
    const directory = { kind: 'path', path: rootPath };
    const model = { kind: 'mode', modelId: 'default' };
    const agent = { kind: 'mode', sessionModeId: null };
    await action('session.draft.directory.set', { ref, directory });
    await action('session.draft.model.set', { ref, model });
    await action('session.draft.agent.set', { ref, agent });
    expect(edits).toEqual([directory, model, agent]);
});

it('validates the mounted Workspace Action outputs', async () => {
    const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
    const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
    const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
    const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
    const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const tabId = 'story-session';
    let state = createWorkspaceState({ id: tabId, target: { kind: 'session', params: { id: sessionId, serverId: scope.serverId } },
        preview: false, pinned: false });
    const groupId = state.focusedGroupId;
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
    const createId = crypto.randomUUID.bind(crypto);
    const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
        dispatch: event => { state = reduceWorkspaceState(state, event); }, transport: { commit() {} }, createId, onChange() {} });
    navigation.initialize(`/session/${sessionId}?serverId=${scope.serverId}`);
    const availableSizePx = 1280;
    const minimumSizePx = 420;
    let measured = false;
    const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, createId,
        readCanvas: () => measured ? {
            readSplitMeasurement: () => ({ availableSizePx, minimumExistingSizePx: minimumSizePx }),
            resizeSplit: (splitId, ratio) => {
                if (state.root.kind !== 'split' || state.root.id !== splitId) return false;
                state = reduceWorkspaceState(state, { type: 'resize', splitId, ratio, availableSizePx,
                    minimumFirstSizePx: minimumSizePx, minimumSecondSizePx: minimumSizePx });
                return true;
            },
        } : null });
    const unmount = registerMountedWorkspaceAction(async ({ actionId, input }) => execute(actionId, input));
    try {
        for (const [id, input] of [
            ['workspace.tabs.list', {}],
            ['workspace.tabs.open', {}],
            ['workspace.tabs.activate', { tabId }],
            ['workspace.tabs.pin', { tabId, pinned: true }],
            ['workspace.tabs.reorder', { tabId, index: 0 }],
            ['workspace.tabs.move', { tabId, targetGroupId: groupId }],
            ['workspace.groups.focus', { groupId }],
            ['workspace.groups.maximize', { groupId }],
            ['workspace.groups.restore', {}],
            ['workspace.tabs.close_left', { tabId }],
            ['workspace.tabs.close_right', { tabId }],
            ['workspace.tabs.close_others', { tabId }],
            ['workspace.tabs.pin', { tabId, pinned: false }],
            ['workspace.tabs.close', { tabId }],
            ['workspace.tabs.closed.list', {}],
            ['workspace.tabs.reopen', { tabId }],
            ['workspace.tabs.close_all', { groupId }],
        ] satisfies [ActionId, unknown][]) await action(id, input);
        await action('workspace.split', { direction: 'right' }, 'workspace_layout_unmeasured');
        await action('workspace.resize', { splitId: 'unmeasured', ratio: 0.5 }, 'workspace_layout_unmeasured');
        measured = true;
        await action('workspace.split', { direction: 'right' });
        await action('workspace.resize', { splitId: state.root.id, ratio: 0.55 });
        expect(state.root).toMatchObject({ kind: 'split', ratio: 0.55 });
    } finally {
        unmount();
    }
});

it.each([
    ['scm.status.snapshot', RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: rootPath }, ScmStatusSnapshotResponseSchema],
    ['scm.diff.file', RPC_METHODS.SCM_DIFF_FILE, { cwd: rootPath, path }, ScmDiffFileResponseSchema],
    ['scm.diff.commit', RPC_METHODS.SCM_DIFF_COMMIT, { cwd: rootPath, commit: 'HEAD' }, ScmDiffCommitResponseSchema],
] satisfies [ActionId, string, unknown, { parse(value: unknown): unknown }][])('%s validates both SCM outputs', async (id, method, input, schema) => {
    await action(id, input);
    await rpc(method, input, schema);
});

it('validates SCM backend discovery', async () => {
    await rpc(RPC_METHODS.SCM_BACKEND_DESCRIBE, { cwd: rootPath }, ScmBackendDescribeResponseSchema);
});

it('validates present and missing workspace metadata and rejects an outside root', async () => {
    await expect(rpc(RPC_METHODS.STAT_FILE, { path, rootPath, includeContentHash: true }, WorkspaceStatFileResponseSchema))
        .resolves.toMatchObject({ success: true, exists: true, kind: 'file', contentHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await expect(rpc(RPC_METHODS.STAT_FILE, { path: missingId, rootPath }, WorkspaceStatFileResponseSchema))
        .resolves.toEqual({ success: true, exists: false });
    await expect(dispatchRpc(RPC_METHODS.STAT_FILE, { path, rootPath: '/outside' })).rejects.toMatchObject({ code: 'demo_unavailable' });
});

it('validates both terminal lifecycles through the registered transports', async () => {
    const open = { cwd: rootPath, terminalKey: 'schema-rpc' };
    const terminal = await rpc(RPC_METHODS.DAEMON_TERMINAL_ENSURE, open, DaemonTerminalEnsureResponseSchema);
    if (!terminal.ok) throw new Error(terminal.error);
    const { terminalId } = terminal;
    const event = { t: 'text', text: 'pwd\n' };
    await rpc(RPC_METHODS.DAEMON_TERMINAL_LIST, {}, DaemonTerminalListResponseV1Schema);
    await rpc(RPC_METHODS.DAEMON_TERMINAL_INPUT, { terminalId, data: 'pwd\n' }, DaemonTerminalInputResponseSchema);
    await rpc(RPC_METHODS.DAEMON_TERMINAL_RESIZE, { terminalId, cols: 80, rows: 24 }, DaemonTerminalResizeResponseSchema);
    await rpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES, { terminalId, byteOffset: 0 }, TerminalStreamReadResponseSchema);
    await rpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK, { terminalId, ackedByteOffset: 0 }, TerminalStreamAckResponseSchema);
    await rpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT, { terminalId, event }, TerminalStreamInputResponseSchema);
    await action('machines.terminal.open', { ...machine, ...open });
    await action('machines.terminal.list', machine);
    await action('machines.terminal.read', { ...machine, terminalId, byteOffset: 0 });
    await action('machines.terminal.write', { ...machine, terminalId, event });
    await action('machines.terminal.close', { ...machine, terminalId });
    await rpc(RPC_METHODS.DAEMON_TERMINAL_CLOSE, { terminalId }, DaemonTerminalCloseResponseSchema);
    await expect(rpc(RPC_METHODS.DAEMON_TERMINAL_ENSURE, { ...open, launch: { kind: 'shell_command', command: 'other' } },
        DaemonTerminalEnsureResponseSchema)).resolves.toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
});

it('validates the terminal pane Actions through the mounted pane owner', async () => {
    const { appPaneReduce, createAppPaneState } = await import('@/components/appShell/panes/model/appPaneReducer');
    const { registerSessionTerminalWorkspaceOwner, registerSessionTerminalSplitMeasurements, readSessionTerminalWorkspaceForScope } =
        await import('@/components/sessions/terminal/sessionTerminalWorkspaceRuntime');
    const { createSessionTerminalLeafHandles } = await import('@/components/sessions/terminal/strip/sessionTerminalLeafHandles');
    const scopeId = `session:address:${scope.serverId}:${sessionId}`;
    let state = appPaneReduce(createAppPaneState({ maxScopesInMemory: 3 }), { type: 'openBottom', scopeId, tabId: 'terminal' });
    const retire = registerSessionTerminalWorkspaceOwner({ getState: () => state,
        dispatch: event => { state = appPaneReduce(state, event); } });
    const availableWidthPx = 1000;
    const minimumTerminalWidthPx = 320;
    const retireMeasurements = registerSessionTerminalSplitMeasurements(scopeId, () => ({ availableWidthPx, minimumTerminalWidthPx }),
        (tabId, splitId, ratio) => {
            const root = readSessionTerminalWorkspaceForScope(scopeId)?.tabs.find(tab => tab.id === tabId)?.root;
            if (root?.kind !== 'split' || root.id !== splitId) return false;
            state = appPaneReduce(state, { type: 'terminalWorkspace', scopeId,
                command: { type: 'resize', tabId, splitId, ratio, availableWidthPx, minimumTerminalWidthPx } });
            return true;
        });
    const terminalId = 'embedded';
    const retireLeaf = createSessionTerminalLeafHandles(scopeId).register(terminalId,
        { copySelection: null, paste() {}, clear() {}, restart() {} });
    const terminal = (id: ActionId, input: Record<string, unknown> = {}, errorCode?: string) =>
        action(id, { scopeId, ...input }, errorCode, presentUser);
    try {
        await terminal('session.terminals.list');
        await terminal('session.terminals.restart', { terminalId });
        await terminal('session.terminals.open_in_details', { terminalId });
        await terminal('session.terminals.list_view', { showList: true });
        const target = { kind: 'terminal_view', machineId: machine.machineId, cwd: rootPath };
        await terminal('session.terminals.open', { target: { ...target, terminalId: 'borrowed', terminalKey: 'borrowed' } });
        const opened = readSessionTerminalWorkspaceForScope(scopeId)!;
        const tabId = opened.activeTabId!;
        await terminal('session.terminals.split', { tabId, target: { ...target, terminalId: 'other-output', terminalKey: 'other-output' } });
        const tab = readSessionTerminalWorkspaceForScope(scopeId)!.tabs.find(value => value.id === tabId)!;
        const [borrowed, split] = tab.terminals;
        await terminal('session.terminals.resize', { tabId, splitId: 'missing', ratio: 0.5 }, 'terminal_split_unavailable');
        if (tab.root.kind !== 'split') throw new Error('Expected a split terminal tab');
        await terminal('session.terminals.resize', { tabId, splitId: tab.root.id, ratio: 0.55 });
        expect(readSessionTerminalWorkspaceForScope(scopeId)?.tabs.find(value => value.id === tabId)?.root)
            .toMatchObject({ kind: 'split', ratio: 0.55 });
        await terminal('session.terminals.focus', { terminalId: borrowed.id });
        await terminal('session.terminals.rename', { terminalId: borrowed.id, title: 'Story output' });
        await terminal('session.terminals.detach', { terminalId: split.id });
        await terminal('session.terminals.reorder', { tabId, index: 0 });
        const detached = readSessionTerminalWorkspaceForScope(scopeId)!.tabs.find(value => value.terminals.some(member => member.id === split.id))!;
        await terminal('session.terminals.close_tab', { tabId: detached.id });
        await terminal('session.terminals.close', { terminalId: borrowed.id });
        await terminal('session.terminals.run_script', { machineId: machine.machineId, cwd: rootPath, runTargetId: 'demo-script' });
        const scriptTabId = readSessionTerminalWorkspaceForScope(scopeId)!.activeTabId!;
        await terminal('session.terminals.close_others', { tabId: scriptTabId });
    } finally {
        retireLeaf();
        retireMeasurements();
        retire();
    }
});

it('validates a file view change through its mounted owner', async () => {
    type FileOwner = import('@/sync/ops/actions/scopeActionFamily').FileViewActionOwner;
    const tabId = `file:${path}`;
    let file: FileOwner = { tabId, ...scope, active: true, mode: 'changes', blame: false,
        availableModes: ['view', 'changes'], blameAvailable: false, changesScopeAvailable: false,
        set: patch => { file = { ...file, ...patch }; return true; } };
    await action('file.view.set', { tabId, mode: 'view' }, undefined, presentUser,
        { scopeActionOwner: { kind: 'file.view', read: () => file } });
    expect(file.mode).toBe('view');
    expect(await action('file.view.get', { tabId }, undefined, presentUser,
        { scopeActionOwner: { kind: 'file.view', read: () => file } })).toMatchObject({ result: { mode: 'view' } });
    const settingsVersion = storage.getState().settingsVersion ?? 0;
    const mutation = { kind: 'select', selector: { kind: 'extension', value: '.tsx' }, viewer: { kind: 'builtin' } };
    expect(await action('file.view.preference.set', { mutation, expectedSettingsVersion: settingsVersion }))
        .toMatchObject({ result: { status: 'applied', settingsVersion: settingsVersion + 1 } });
    await action('file.view.preference.set', { mutation, expectedSettingsVersion: settingsVersion }, 'settings_conflict');
});

it('lists, opens, previews and applies built-in appearances on the demo device', async () => {
    const { getBuiltInThemeLibraryEntries, getBuiltInThemeProfileDocument } = await import('@/theme/profiles/builtInThemeProfiles');
    const { reference, mode } = getBuiltInThemeLibraryEntries()[0];
    if (reference.kind !== 'built-in') throw new Error('Expected a bundled theme preset');
    expect(await action(THEME_ACTION_IDS.list, {})).toMatchObject({ result: { themes: expect.arrayContaining([expect.objectContaining({ reference })]) } });
    expect(await action(THEME_ACTION_IDS.get, { ref: reference, include: ['document'] }))
        .toMatchObject({ result: { entry: { reference }, document: { profile: expect.any(Object) } } });
    const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
    const preview = await action(THEME_ACTION_IDS.tryOn, {
        mode, document: getBuiltInThemeProfileDocument(reference.presetId), origin: { kind: 'editor' },
    });
    if (!preview.ok) throw new Error('Expected a local theme preview');
    const previewRef = getThemeTryOnOwner().read()?.previewRef;
    expect(preview.result).toMatchObject({ previewRef: expect.any(String) });
    await action(THEME_ACTION_IDS.revert, { previewRef });
    expect(getThemeTryOnOwner().read()).toBe(null);
    const applied = await action(THEME_ACTION_IDS.apply, { mode, ref: reference });
    expect(storage.getState().localSettings.themeProfileSelection?.[mode]).toEqual(reference);
    expect(applied).toMatchObject({ result: { undoHandle: expect.any(String) } });
    if (!applied.ok || typeof applied.result !== 'object' || applied.result === null || !('undoHandle' in applied.result)) {
        throw new Error('Expected the canonical palette to return an undo handle');
    }
    await action(THEME_ACTION_IDS.undo, { undoHandle: applied.result.undoHandle });
    expect(storage.getState().localSettings.themeProfileSelection?.[mode]).toBe(null);
    await action(THEME_ACTION_IDS.export, { ref: reference });
    await action(THEME_ACTION_IDS.install, { listing: { sourceId: 'demo', itemId: 'theme' } }, 'demo_unavailable');
});

it('uses the canonical probes and rejects access to an unseeded machine', async () => {
    const { MARKETPLACE_CAPABILITY_ID } = await import('@/components/settings/plugins/model/pluginMarketplaceModel');
    const payload = { requests: [{ id: MARKETPLACE_CAPABILITY_ID }] };
    const result = await dispatchRpc(RPC_METHODS.CAPABILITIES_DETECT, payload);
    expect(parseCapabilitiesDetectResponse(result)).toEqual(result);
    const marketplace = parseCapabilitiesDetectResponse(result)?.results[MARKETPLACE_CAPABILITY_ID];
    expect(marketplace?.ok).toBe(true);
    PluginMarketplaceCapabilityDataV1Schema.parse(marketplace?.ok ? marketplace.data : undefined);
    methods.add(RPC_METHODS.CAPABILITIES_DETECT);
    await rpc(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {}, DaemonContributionRegistryProjectionDescribeResponseSchema);
    for (const method of [RPC_METHODS.CAPABILITIES_DETECT, RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE]) {
        await expect(dispatchRpc(method, payload, { kind: 'machine', id: missingId })).rejects.toMatchObject({ code: 'demo_unavailable' });
    }
    await expect(dispatchRpc('demo.unknown', payload, { kind: 'machine', id: missingId })).resolves.toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
});

it('validates permission outcomes and the stale permission refusal', async () => {
    const requestId = story.pendingApproval.id;
    const target = { kind: 'session', id: sessionId } as const;
    const payload = { id: requestId, approved: true };
    await rpc(RPC_METHODS.SESSION_PERMISSION_RESPOND, payload, SessionInteractionResponseSuccessSchema, target);
    await expect(dispatchRpc(RPC_METHODS.SESSION_PERMISSION_RESPOND, payload, target)).rejects.toMatchObject({ code: 'demo_unavailable' });

    const example = story.featuredTurn[0].content.v.content;
    if (example.type !== 'text') throw new Error('Expected a text prompt in the featured turn');
    await action(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message: example.text, localId: 'schema-permission' });
    const [nextRequestId] = Object.keys(storage.getState().sessions[sessionId].agentState?.requests ?? {});
    expect(nextRequestId).toBeDefined();
    await action(permissionAction, { sessionId, requestId: nextRequestId, decision: 'allow' });
});

it('validates every boot-seeded Session, message, Machine, Artifact, project and Account record', () => {
    AccountProfileResponseSchema.parse(story.profile);
    AccountSettingsSchema.parse(story.settings);
    SessionOrganizationSnapshotSchema.parse(story.organization);
    WorkBoardV1Schema.parse(story.board);
    TeamSummaryV1Schema.parse(story.team.summary);
    story.team.members.forEach(row => TeamMembershipV1Schema.parse(row));
    story.team.connections.forEach(row => TeamIdentityConnectionV1Schema.parse(row));
    story.machinePools.forEach(row => MachinePoolViewV1Schema.parse(row));
    for (const session of [...story.sessions, ...story.ambient.map(step => step.session)]) V2SessionRecordSchema.parse(session);
    for (const message of [...story.featuredTurn, ...story.sessionMessages.flatMap(row => row.messages)]) {
        SessionMessageV1Schema.parse(message);
        TranscriptRawRecordV1Schema.parse(message.content.v);
    }
    for (const row of story.machines) MachinePublishedRowWireV1Schema.parse(row);
    for (const row of story.artifacts) ArtifactHttpReadV1Schema.parse(row);
    for (const row of story.projects.rows) ProjectAccountRowV1Schema.parse(row);
});

it(`audits all ${registrations.actions.size} registered Actions and ${registrations.rpc.size} registered RPCs`, () => {
    expect({
        unauditedActions: [...registrations.actions].filter(id => !actions.has(id)).sort(),
        unauditedRpcMethods: [...registrations.rpc].filter(method => !methods.has(method)).sort(),
    }).toEqual({ unauditedActions: [], unauditedRpcMethods: [] });
});
