import { createDemoStory } from '@happier-dev/protocol/demo/story';
import { MachinePoolListInputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { ONBOARDING_SHOWCASE_MANIFEST } from '@/onboarding/showcase/manifest';
import { setShowcaseSeenVersion } from '@/onboarding/showcase/storage';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { normalizePlainMachineRow } from '@/sync/domains/machines/normalizePlainMachineRow';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { registerDemoServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { recordAppRailArrival } from '@/sync/domains/state/appRailArrivalsUiState';
import { configureSessionDraftRepository } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { installDemoDispatchSlots } from '@/sync/runtime/demoDispatchSlots';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { registerSyncRuntime } from '@/sync/sync';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createDemoBackend } from './demoBackend';
import { registerDemoDiscussion } from './demoDiscussionRuntime';
import { createDemoCheckout, registerDemoFiles } from './demoFilesRuntime';
import { registerDemoTerminal } from './demoTerminalRuntime';
import { registerDemoWorkflow } from './demoWorkflowRuntime';
import { createDemoFeaturesResponse } from './demoFeatures';
import { registerDemoArtifactActions } from './demoArtifactActions';
import { registerDemoLocalActions } from './demoLocalActions';
import { createDemoSessionRuntime } from './demoSessionRuntime';
import { createDemoSyncRuntime } from './createDemoSyncRuntime';
import { registerDemoBrowse } from './demoBrowseRuntime';
import { registerDemoBoards } from './demoBoardsRuntime';
import { registerDemoHome } from './demoHomeRuntime';
import { registerDemoSettings } from './demoSettingsRuntime';
import { createDemoThemeRuntime } from './demoThemeRuntime';
import { registerDemoPlugins } from './demoPluginsRuntime';
import { registerDemoDeployments } from './demoDeploymentsRuntime';
import { registerDemoTeams } from './demoTeamsRuntime';
import type { DemoClock } from './turnPlayer';

export async function bootDemoRuntime(url: URL, clock: DemoClock = {
    now: Date.now,
    setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimeout: timer => globalThis.clearTimeout(timer),
}) {
    const backend = createDemoBackend(url.origin);
    const features = createDemoFeaturesResponse();
    backend.registerHttp('/health', () => new Response('OK'));
    backend.registerHttp('/v1/features', () => Response.json(features));
    setRuntimeFetch(backend.fetch);
    installDemoDispatchSlots(backend.dispatchAction, backend.dispatchRpc);

    await upsertAndActivateServer({ name: 'Northstar Demo Home', serverUrl: url.origin, scope: 'tab' });
    const home = await setServerProfileIdentityForUrl(url.origin, 'srv_demo_northstar');
    if (!home?.serverIdentityId) throw new Error('Demo Home identity unavailable');
    const snapshot = getActiveServerSnapshot();
    primeServerFeaturesSnapshot({
        serverId: snapshot.serverId,
        snapshot: { status: 'ready', features, serverIdentityId: home.serverIdentityId },
    });
    const story = createDemoStory(clock.now(), snapshot.serverId);
    const still = url.searchParams.has('capture')
        || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const sessions = createDemoSessionRuntime(story, clock, still);
    sessions.register(backend);
    const scope = { serverId: story.serverId, accountId: story.profile.id };
    const theme = createDemoThemeRuntime(scope);
    registerSyncRuntime(createDemoSyncRuntime(story, sessions, theme.sync));
    registerDemoLocalActions(backend, scope, theme.executeTheme);
    const profile = { ...profileDefaults, ...story.profile };
    storage.getState().activateProfileScope(scope);
    storage.getState().applyProfileForScope(scope, profile);
    storage.getState().activateProjectAccountRowsScope(scope);
    await storage.getState().activateSettingsScope(scope);
    storage.getState().applySettingsForScope(scope, settingsParse(story.settings), 1);
    configureSessionDraftRepository({ scope, syncEnabled: false });
    storage.getState().applySessionOrganizationSnapshot(scope.serverId, story.organization);

    const checkout = createDemoCheckout(story.checkout);
    registerDemoFiles(backend, checkout, clock.now());
    registerDemoTerminal(backend, checkout);
    registerDemoDiscussion(backend, story.discussion, scope, clock, sessions.player);
    registerDemoWorkflow(backend, story, clock, sessions.player);
    registerDemoArtifactActions(backend, story);
    registerDemoBrowse(backend, story);
    registerDemoBoards(backend, story);
    registerDemoHome(backend);
    registerDemoSettings(backend, scope, profile, features, story.nowMs);
    registerDemoDeployments(backend, story);
    registerDemoTeams(backend, story);
    backend.registerAction('machines.pools.list', (input) => {
        const { projection } = MachinePoolListInputV1Schema.parse(input ?? {});
        return { ok: true, result: { pools: projection === 'eligibility' ? [] : story.machinePools, memberEligibility: [] } };
    });

    storage.getState().applyMachines(story.machines.map(row => normalizePlainMachineRow(row)), true, {
        sourceServerId: scope.serverId,
        sourceAccountId: scope.accountId,
    });
    storage.getState().markMachineListSettled(scope.serverId);
    setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
    recordAppRailArrival(scope, 'deployments');
    recordAppRailArrival(scope, 'app-rail-machines');
    recordAppRailArrival(scope, 'monitoring');
    sessions.start();
    publishAppliedActiveServerSnapshot(snapshot);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Demo Home scope unavailable');
    registerDemoServerCredentialAccountScope(lifetime, snapshot.generation);
    await registerDemoPlugins(backend, story, home.serverIdentityId);
    // The in-process backend is this Home's endpoint: it answers every read, with its own refusal where it has no record.
    storage.getState().setEndpointConnectivity({ status: 'online', reason: null, attempt: 0, nextRetryAt: null,
        lastConnectedAt: clock.now(), lastDisconnectedAt: null, lastErrorMessage: null });
    storage.getState().applyReady();
    const featuredRoute = new URL(url);
    if (featuredRoute.pathname === '/' && !featuredRoute.searchParams.has('id') && !featuredRoute.hash) {
        featuredRoute.pathname = `/session/${encodeURIComponent(story.featuredSessionId)}`;
    }
    return { backend, story, scope, featuredRoute };
}
