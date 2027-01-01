import * as React from 'react';
import 'fake-indexeddb/auto';
import { LEVELED_SETTING_IDS_V1 } from '@happier-dev/protocol/teams/managedDefaults';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, createMachineFixture, createPlainProjectAccountRowListFixture, renderHook, renderScreen, standardCleanup, teamSummaryFixture, teamPolicyFixture, teamCapabilitiesFixture, teamGroupFixture } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ProjectSessionDefaultsRowV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installNewSessionScreenModelCommonModuleMocks } from './newSessionScreenModelTestHelpers';
import { CREW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { CrewArtifactHeaderV1Schema, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import type { SessionAccessEditorProps } from '@/components/sessions/access/sessionAccessEditorTypes';
import type { NewSessionMachineSelectionContentProps } from '../components/NewSessionMachineSelectionContent';

// This model never renders Markdown; only the external rendering dependency is replaced.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
const viewport = vi.hoisted(() => ({ width: 1440 }));
installNewSessionScreenModelCommonModuleMocks({
    routerConfig: { pathname: '/', params: {} },
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: () => ({ width: viewport.width, height: 900, scale: 1, fontScale: 1 }),
    }),
});
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { router } = await import('expo-router');
const { useSessionAccessTeamNames } = await import('@/components/sessions/access/useSessionAccessTeamNames');
const { useTeamBinding } = await import('@/hooks/teams/useTeamBinding');
const { useNewSessionScreenModel } = await import('./useNewSessionScreenModel');
const { NewSessionMachineSelectionContent } = await import('../components/NewSessionMachineSelectionContent');
const { SelectionList } = await import('@/components/ui/selectionList');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { applyTeamProjection, resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');

beforeEach(async () => { viewport.width = 1440; network.resetRequests(); storage.setState(storage.getInitialState(), true); resetTeamsSnapshotsForTests(); await prepareSessionDraftPersistenceStorage(); });
afterEach(async () => { standardCleanup(); resetTeamsDirectoryEngineForTests(); resetTeamsSnapshotsForTests(); await disconnectActiveServerConnection(); });
afterAll(() => network.dispose());

describe('shared Team defaults through New Session', () => {
    it.each(['Project', 'Home', 'Prefilled Home'] as const)('uses the Project defaults when opening New Session from %s', async entry => {
        const home = await network.addHome(`https://project-team-defaults-${entry.toLowerCase().replace(' ', '-')}.test`, 'member');
        const scope = { serverId: home.id, accountId: 'member' };
        const sourceProfile = { id: 'project-profile', name: 'Project profile' };
        const machineProfile = { id: 'machine-profile', name: 'Machine profile' };
        // Somebody who never chose what counts for a start has nothing stored for it.
        const stored: Partial<typeof settingsDefaults> = { ...settingsDefaults };
        for (const id of LEVELED_SETTING_IDS_V1) delete (stored as Record<string, unknown>)[id];
        const settings = { ...stored, useEnhancedSessionWizard: false, sessionMessageCollect: { afterMinutes: 10 },
            actionsSettingsV1: { ...settingsDefaults.actionsSettingsV1, machineApprovalProfiles: { 'machine-1': machineProfile.id } } };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        for (const profile of [sourceProfile, machineProfile]) {
            const { id, ...content } = profile;
            const header = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, name: profile.name, title: profile.name };
            artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id, isDecrypted: true, title: profile.name,
                header, rawHeader: header, body: JSON.stringify({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: content }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
        }
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: home.serverUrl,
            initialAccounts: [{ accountId: scope.accountId, snapshot: { content: { t: 'plain', v: settings }, version: 1 } }] });
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const modelId = 'gpt-5.1-codex';
        const group = teamGroupFixture({ id: 'developers' });
        const team = teamSummaryFixture({ viewerRole: 'member', managedDefaultsGroupIds: [group.id, 'dispatch'],
            policy: teamPolicyFixture({ managedDefaultsStatus: 'available',
            managedDefaults: { groups: { [group.id]: { settings: { sessionMessageCollect: { afterMinutes: 5 } } }, dispatch: {} }, team: {
                permissionModeByAgentTargetKey: { [agentTargetKey]: 'read-only' },
                modelByAgentTargetKey: { [agentTargetKey]: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
                    ref: { agentTargetKey, providerConnectionId: null, modelId } }) },
            } },
        }) });
        const source = { id: 'shared-source', name: 'Shared project', revision: 1,
            owner: { kind: 'team', teamId: team.id }, audience: [], createdByAccountId: 'owner' };
        const checkout = { id: 'project-checkout', projectKey: 'project-anchor', serverId: home.id, machineId: 'machine-1',
            rootPath: '/repo', createdAtMs: 1, source: { sourceId: source.id, revision: source.revision } };
        const projectRows = createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] });
        const sourceArrival = createDeferred<void>();
        let sourceRequested = false;
        const requestedGroupIds: string[] = [];
        network.setHttpResponder(async (input, init) => {
            const response = accountSettings.handle(input, init);
            if (response) return response;
            const path = new URL(String(input)).pathname;
            const artifactResponse = artifacts.handle(String(input), init);
            if (artifactResponse) return artifactResponse;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            if (path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (path === '/v1/teams/get') return Response.json(team);
            if (path === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            if (path === '/v1/teams/groups/get') {
                requestedGroupIds.push(JSON.parse(String(init?.body)).groupId);
                return Response.json(group);
            }
            if (path === `/v1/projects/sources/${source.id}`) {
                sourceRequested = true;
                await sourceArrival.promise;
                return Response.json({ ok: true, source, canManage: false,
                    sessionDefaults: ProjectSessionDefaultsRowV1Schema.parse({ revision: 1, defaults: { approvalProfileId: sourceProfile.id,
                        settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } } }) });
            }
            if (path === '/v1/account/project-rows/list') return Response.json(projectRows);
            if (path === '/v1/account/project-rows/read') return Response.json({ status: 'absent' });
            return null;
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(scope));
        storage.getState().applySettingsLocal(settings);
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })], false,
            { sourceServerId: home.id });
        if (entry === 'Prefilled Home') storage.getState().applyAuthoringMemory({
            recentMachinePaths: [{ machineId: checkout.machineId, path: checkout.rootPath }],
        });
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toContainEqual(expect.objectContaining({ id: checkout.id })));
        const { buildProjectNewSessionOrigin, admitProjectAuthoringOrigin } = await import('@/components/projects/detail/projectRouteState');
        const { workspaceAddressFromRefV1 } = await import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1');
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        const origin = buildProjectNewSessionOrigin({ scope, workspace: workspaceAddressFromRefV1(checkout), page: 'defaults', routeParams: {} });
        if (!origin) throw new Error('Expected a Project origin');
        router.setParams({ draftId: undefined, machineId: undefined, spawnServerId: undefined, directory: undefined,
            path: undefined, directoryKind: undefined });
        let draftId = 'home-folder-selection';
        if (entry === 'Project') {
            const opened = seedAndOpenNewSession({ scope, isCurrent: () => true,
                admitOrigin: candidate => admitProjectAuthoringOrigin(candidate, scope),
                seed: { origin, placement: { kind: 'exactTarget', serverId: checkout.serverId, machineId: checkout.machineId, directory: checkout.rootPath } },
                navigateToNewSession: ({ draftId }) => router.setParams({ draftId }),
            });
            if (opened.kind !== 'opened') throw new Error(`Expected a seeded Project draft, got ${opened.kind}`);
            draftId = opened.draftId;
            const draft = readNewSessionDraftFromRepository({ scope, draftId });
            expect(draft).toMatchObject({ authoringOrigin: origin });
            expect(draft).not.toHaveProperty('modelSelection');
        }
        const model = await renderHook(() => useNewSessionScreenModel({ draftId }));
        const pickFolder = async (directory: string) => {
            await act(async () => router.setParams({ machineId: checkout.machineId, spawnServerId: home.id, directory, directoryKind: 'path' }));
            await model.rerender();
        };
        const simple = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple composer');
            return current.simpleProps;
        };
        try {
            await act(async () => {
                const codex = simple().agentPickerOptions?.find(option => option.id.includes('codex'));
                if (!codex || !simple().onAgentPickerSelect) throw new Error('Expected Codex in the Agent picker');
                simple().onAgentPickerSelect?.(codex.id);
            });
            expect(simple().permissionMode).toBe('default');
            const options = () => simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'options')?.collapsedContentPopover;
            if (entry === 'Home') {
                await vi.waitFor(() => expect(options()?.fieldValue).toBe('leveledSettings.start.set(count=1)'));
                expect(sourceRequested).toBe(false);
                await pickFolder(checkout.rootPath);
            }
            await vi.waitFor(() => expect(sourceRequested).toBe(true));
            await vi.waitFor(() => expect(simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'approvalProfile')
                ?.collapsedOptionsPopover?.label).toContain(machineProfile.name));
            await act(async () => sourceArrival.resolve());
            await vi.waitFor(() => expect({ permissionMode: simple().permissionMode, modelMode: simple().modelMode })
                .toEqual({ permissionMode: 'read-only', modelMode: modelId }));
            await vi.waitFor(() => expect(model.getCurrent().managedDefaults?.approvalProfileId)
                .toMatchObject({ value: sourceProfile.id, source: 'project', teamOrGroupDerived: true }));
            await vi.waitFor(() => expect(simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'approvalProfile')
                ?.collapsedOptionsPopover?.label).toBe(sourceProfile.name));
            // The project's own setting counts before the start; a choice in the picker is for this start and stays in it.
            expect(options()?.fieldValue).toBe('leveledSettings.start.set(count=2)');
            expect(requestedGroupIds).toEqual([]);
            const renderOptions = () => {
                const render = options()?.renderContent;
                if (typeof render !== 'function') throw new Error('Expected the Options picker');
                return <>{render({ requestClose: () => {}, maxHeight: 560 })}</>;
            };
            const line = 'before-start.coordinationHelperQuietReport';
            const picker = await renderScreen(renderOptions());
            await vi.waitFor(() => expect(requestedGroupIds).toEqual([group.id]));
            expect(picker.findByTestId(`${line}.from`)?.props.children).toBe('leveledSettings.source.project');
            await picker.pressByTestIdAsync(line);
            // The composer calls the Project what its folder and the lists do, not what its shared source is called.
            await act(async () => { picker.findByTestId(`${line}.sheets`)?.props.onLayout?.({ nativeEvent: { layout: { width: 408, height: 134, x: 0, y: 0 } } }); });
            expect(picker.getTextContent()).toContain('repo');
            expect(picker.getTextContent()).not.toContain('Shared project');
            await picker.pressByTestIdAsync(`${line}:30`);
            await picker.update(renderOptions());
            expect(picker.findByTestId(`${line}.from`)?.props.children).toBe('leveledSettings.place.request');
            expect(requestedGroupIds).toEqual([group.id]);
            await picker.unmount();
            const menu = simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'approvalProfile')?.collapsedOptionsPopover;
            if (menu?.presentation !== 'list') throw new Error('Expected the approval profile choice list');
            const rootStep = menu.buildRootStep?.() ?? menu.rootStep;
            if (!rootStep) throw new Error('Expected choices when the approval profile control opens');
            const machineChoice = rootStep.sections.flatMap(section => 'options' in section ? section.options : [])
                .find(option => option.id === machineProfile.id);
            expect(machineChoice?.label).toContain(machineProfile.name);
            await act(async () => simple().promptStore.setPrompt('Continue the Project task'));
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.input).toBe('Continue the Project task'));
            if (entry === 'Project') {
                await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.primaryTeamId).toBe(team.id));
            }
            const saved = readNewSessionDraftFromRepository({ scope, draftId });
            expect(saved).not.toHaveProperty('approvalProfileId');
            if (entry !== 'Project') {
                expect(saved).not.toHaveProperty('projectContext');
                expect(saved?.primaryTeamId).toBeFalsy();
            }

            await pickFolder('/outside');
            await vi.waitFor(() => expect(simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'approvalProfile')
                ?.collapsedOptionsPopover?.label).toContain(entry === 'Project' ? sourceProfile.name : machineProfile.name));
        } finally {
            sourceArrival.resolve();
            await model.unmount();
            router.setParams({ draftId: undefined, machineId: undefined, spawnServerId: undefined, directory: undefined,
                path: undefined, directoryKind: undefined });
        }
    });

    it.each([
        { presetId: 'builtin:work', label: 'Work' },
        { presetId: 'preset-owned-by-mara', label: 'projects.sessionDefaults.notShared' },
    ])('starts as the Project default $presetId, lists Project choices first and keeps the draft choice unauthored', async ({ presetId, label }) => {
        const home = await network.addHome('https://project-start-as.test', 'member');
        const scope = { serverId: home.id, accountId: 'member' };
        const settings = { ...settingsDefaults, useEnhancedSessionWizard: false };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        const header = CrewArtifactHeaderV1Schema.parse({ kind: CREW_ARTIFACT_KIND_V1, v: 1, title: 'Web crew', startable: true, marks: [] });
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const leadModel = { v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', agentTargetKey,
            providerConnectionId: 'connection-zai', modelId: 'glm-4.7' } };
        const crew = CrewArtifactV1Schema.parse({ name: header.title, members: [], lead: { rowId: 'lead', as: 'session', label: 'Lead', job: 'Lead the work',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: agentTargetKey, preferredModelSelection: leadModel,
                approvalProfileId: 'approval-lead', defaultPermissionModeByTargetKey: { [agentTargetKey]: 'read-only' } } } } });
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'crew-web', isDecrypted: true, title: header.title,
            header, rawHeader: header, body: JSON.stringify(crew), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: home.serverUrl,
            initialAccounts: [{ accountId: scope.accountId, snapshot: { content: { t: 'plain', v: settings }, version: 1 } }] });
        const team = teamSummaryFixture({ viewerRole: 'member' });
        const source = { id: 'shared-source', name: 'acme/web', revision: 1, owner: { kind: 'team', teamId: team.id },
            audience: [], createdByAccountId: 'owner', attachments: ['crew-web', 'crew-not-shared']
                .map(artifactId => ({ purpose: 'crew', ref: { kind: 'crew', artifactId } })) };
        const checkout = { id: 'project-checkout', projectKey: 'project-anchor', serverId: home.id, machineId: 'machine-1',
            rootPath: '/repo', createdAtMs: 1, source: { sourceId: source.id, revision: source.revision } };
        network.setHttpResponder(async (input, init) => {
            const { pathname: path, search } = new URL(String(input));
            const response = accountSettings.handle(input, init) ?? await artifacts.handle(path + search, init);
            if (response) return response;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            if (path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (path === '/v1/teams/get') return Response.json(team);
            if (path === `/v1/projects/sources/${source.id}`) return Response.json({ ok: true, source, canManage: false,
                sessionDefaults: ProjectSessionDefaultsRowV1Schema.parse({ revision: 1, defaults: { startAsPresetId: presetId } }) });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }));
            if (path.endsWith('/profiles/reference-guard')) return Response.json({ status: 'ready', revision: 'absent' });
            if (path.endsWith('/profiles/transfer')) return Response.json({ status: 'absent' });
            if (path === '/v1/account/entity-rows/profiles') return Response.json({ status: 'listed', rows: [], nextCursor: null,
                complete: true, diagnostics: [], referenceGuardRevision: 'absent', transferControl: { status: 'absent' } });
            if (path === '/v1/account/project-rows/read') return Response.json({ status: 'absent' });
            return null;
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(scope));
        storage.getState().applySettingsLocal(settings);
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })], false,
            { sourceServerId: home.id });
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toContainEqual(expect.objectContaining({ id: checkout.id })));
        const { buildProjectNewSessionOrigin, admitProjectAuthoringOrigin } = await import('@/components/projects/detail/projectRouteState');
        const { workspaceAddressFromRefV1 } = await import('@happier-dev/protocol/workspaces/workspaceRefResolutionV1');
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        const origin = buildProjectNewSessionOrigin({ scope, workspace: workspaceAddressFromRefV1(checkout), page: 'defaults', routeParams: {} });
        if (!origin) throw new Error('Expected a Project origin');
        const opened = seedAndOpenNewSession({ scope, isCurrent: () => true,
            admitOrigin: candidate => admitProjectAuthoringOrigin(candidate, scope),
            seed: { origin, placement: { kind: 'exactTarget', serverId: checkout.serverId, machineId: checkout.machineId, directory: checkout.rootPath } },
            navigateToNewSession: ({ draftId }) => router.setParams({ draftId }),
        });
        if (opened.kind !== 'opened') throw new Error(`Expected a seeded Project draft, got ${opened.kind}`);
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: opened.draftId }));
        const simple = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected simple composer');
            return current.simpleProps;
        };
        const savedPresetId = () => readNewSessionDraftFromRepository({ scope, draftId: opened.draftId })?.selectedProfileId ?? null;
        try {
            await act(async () => { await vi.waitFor(() => expect(simple().selectedProfileId).toBe(presetId), { timeout: 10_000 }); });
            if (label !== 'Work') await act(async () => { await vi.waitFor(() => expect(simple().startAsLabel).toBe(label), { timeout: 10_000 }); });
            await act(async () => simple().promptStore.setPrompt('Review the header'));
            expect(savedPresetId()).toBeNull();

            const render = simple().profilePopover?.renderContent;
            if (typeof render !== 'function') throw new Error('Expected the Start as picker');
            const requestClose = vi.fn();
            const picker = await renderScreen(<>{render({ requestClose, maxHeight: 560 })}</>);
            type StartAsSection = Readonly<{ title?: string; options: readonly { id: string; subtitle?: string; disabled?: boolean; onSelect: () => void }[] }>;
            const sections = () => picker.tree.root.findByType(SelectionList).props.rootStep.sections as readonly StartAsSection[];
            await act(async () => { await vi.waitFor(() => expect(sections()[0]!.options.map(option =>
                [option.id, option.disabled === true])).toEqual([
                [`preset:${presetId}`, label !== 'Work'], ['crew:crew-web', false], ['crew:crew-not-shared', true],
            ]), { timeout: 10_000 }); });
            // The Project's own name, as the lists and the folder beside it say it; not its shared source's.
            expect(sections()[0]!.title).toBe('repo');
            // The choice itself says it can't start, before Send refuses it.
            expect([sections()[0]!.options[0]!.subtitle === label, simple().profilePopover?.selectionUnavailable === true])
                .toEqual([label !== 'Work', label !== 'Work']);
            expect(simple().profilePopover?.selectionAccessibilityLabel).toBe(label === 'Work' ? undefined
                : 'newSession.wizardSection.startAs: newSession.wizardSection.profile, projects.sessionDefaults.notShared');
            await act(async () => { await vi.waitFor(() => expect(sections()[0]!.options[2]!.subtitle).toBe(
                'projects.sessionDefaults.notShared · projects.sessionDefaults.projectCrewRecovery',
            )); });
            // Sections still loading have no rows yet.
            const laterIds = () => sections().slice(1).flatMap(section => (section.options ?? []).map(option => option.id));
            expect(laterIds()).not.toContain('crew:crew-web');

            const code = sections().slice(1).flatMap(section => section.options ?? [])
                .find(option => option.id === 'preset:builtin:code');
            if (!code) throw new Error('Expected Code among the Presets');
            await act(async () => code.onSelect());
            expect(requestClose).toHaveBeenCalledTimes(1);
            requestClose.mockClear();
            await picker.unmount();
            expect(simple().selectedProfileId).toBe('builtin:code');
            await act(async () => { await vi.waitFor(() => expect(savedPresetId()).toBe('builtin:code')); });

            // Choosing a Crew keeps the picker open on its own option, without moving the row.
            const reopen = simple().profilePopover?.renderContent;
            if (typeof reopen !== 'function') throw new Error('Expected the Start as picker');
            const again = await renderScreen(<>{reopen({ requestClose, maxHeight: 560 })}</>);
            const againSections = () => again.tree.root.findByType(SelectionList).props.rootStep.sections as readonly StartAsSection[];
            await act(async () => { await vi.waitFor(() => expect(againSections()[0]!.options[1]!.id).toBe('crew:crew-web')); });
            expect(again.findByTestId('new-session-crew-bot')).toBeNull();
            await act(async () => againSections()[0]!.options[1]!.onSelect());
            expect(requestClose).not.toHaveBeenCalled();
            const withCrew = simple().profilePopover?.renderContent;
            if (typeof withCrew !== 'function') throw new Error('Expected the Start as picker');
            await again.update(<>{withCrew({ requestClose, maxHeight: 560 })}</>);
            expect(again.findByTestId('new-session-crew-bot')).not.toBeNull();
            expect(againSections()[0]!.options[1]!.id).toBe('crew:crew-web');
            await again.unmount();
            // The composer checks sign-in for the model the lead starts on, not for the Agent's own.
            await act(async () => { await vi.waitFor(() => expect({ startAs: simple().startAsLabel, model: simple().modelMode }).toEqual({ startAs: 'Web crew', model: 'glm-4.7' }), { timeout: 10_000 }); });
            expect(readNewSessionDraftFromRepository({ scope, draftId: opened.draftId })).not.toHaveProperty('modelSelection');
            // So do its permissions and approval profile: what the lead starts with, without authoring them.
            expect({ permission: simple().permissionMode, approval: model.getCurrent().managedDefaults?.approvalProfileId?.value })
                .toEqual({ permission: 'read-only', approval: 'approval-lead' });
            expect(readNewSessionDraftFromRepository({ scope, draftId: opened.draftId })).not.toHaveProperty('approvalProfileId');
            await act(async () => simple().handlePermissionModeChange?.('default'));
            expect(simple().permissionMode).toBe('default');
            await act(async () => { await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId: opened.draftId }))
                .toMatchObject({ permissionMode: 'default', permissionModeExplicit: true })); });
            // The chips say it as the picker does: the Crew's own mark, and that the Agent is its lead's.
            const crewChoice = simple().profilePopover;
            expect(crewChoice?.selectionAgentRole).toBe('crews.lead');
            if (typeof crewChoice?.selectionIcon !== 'function') throw new Error('Expected the Crew to draw its own mark');
            const chipMark = await renderScreen(crewChoice.selectionIcon(18));
            const { CrewMark } = await import('@/agents/presentation/CrewMark');
            expect(chipMark.tree.root.findByType(CrewMark).props.agentIds).toHaveLength(1);
            await chipMark.unmount();
        } finally { await model.unmount(); }
    });

    it.each([false, true])('captures effective Machine approval defaults with inherited placement=%s without rereading settings', async inherited => {
        const home = await network.addHome('https://machine-approval-capture.test', 'member');
        const targetMachineId = inherited ? 'machine-2' : 'machine-1';
        const profileId = inherited ? 'approval-inherited-machine' : 'approval-machine';
        const team = teamSummaryFixture({ policy: teamPolicyFixture({ managedDefaults: { team: {
            placement: { kind: 'machine', target: { serverId: home.id, machineId: 'machine-2' } },
        }, groups: {} }, managedDefaultsStatus: 'available' }) });
        const settings = { ...settingsDefaults, useEnhancedSessionWizard: false,
            actionsSettingsV1: { ...settingsDefaults.actionsSettingsV1,
                machineApprovalProfiles: { 'machine-1': 'approval-machine', 'machine-2': 'approval-inherited-machine' } } };
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: home.serverUrl,
            initialAccounts: [{ accountId: 'member', snapshot: { content: { t: 'plain', v: settings }, version: 1 } }] });
        network.setHttpResponder(async (input, init) => {
            const settingsResponse = accountSettings.handle(input, init);
            if (settingsResponse) return settingsResponse;
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            if (path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (path === '/v1/teams/get') return Response.json(team);
            return null;
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        const scope = { serverId: home.id, accountId: 'member' };
        await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
        // Publish through Settings' persistence owner so scoped subscribers
        // observe the same preference as the admitted Home HTTP baseline.
        storage.getState().applySettingsLocal(settings);
        storage.getState().applyMachines(['machine-1', 'machine-2'].map(id => createMachineFixture({ id, active: true, storageMode: 'plain' })), false,
            { sourceServerId: home.id });
        storage.getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: 'machine-1', path: '/repo' }] });
        const model = await renderHook(() => useNewSessionScreenModel({ draftId: 'machine-approval-capture' }));
        try {
            const simple = () => {
                const current = model.getCurrent();
                if (current.variant !== 'simple') throw new Error('Expected Home composer');
                return current.simpleProps;
            };
            if (inherited) {
                applyTeamProjection({ scope, address: { serverId: home.id, teamId: team.id }, observedAt: 1, team });
                await act(async () => { await vi.waitFor(() => expect(simple().agentInputExtraActionChips
                    ?.some(chip => chip.key === 'session-access')).toBe(true)); });
                const render = simple().agentInputExtraActionChips?.find(chip => chip.key === 'session-access')?.collapsedContentPopover?.renderContent;
                if (typeof render !== 'function') throw new Error('Expected access editor');
                const editor = render({ requestClose: () => {}, maxHeight: 600 });
                if (!React.isValidElement<SessionAccessEditorProps>(editor)) throw new Error('Expected access editor element');
                await act(async () => editor.props.actions.addPrincipal({ kind: 'team', teamId: team.id }));
            }
            await act(async () => { await vi.waitFor(() => {
                expect(simple().selectedMachineId).toBe(targetMachineId);
                expect(model.getCurrent().managedDefaults?.approvalProfileId.value).toBe(profileId);
            }); });
            const captured = model.getCurrent().managedDefaults;
            if (!captured) throw new Error('Expected captured creation defaults');
            const { createUiPrepareSessionSpawnNewInput } = await import('@/sync/ops/actions/prepareSessionSpawnNewInput');
            const { resolveManagedSessionDefaults } = await import('@happier-dev/protocol/teams/managedDefaults');
            // These ports are the settings/network boundary: the admitted UI
            // capture must serve preparation without another context read.
            const unexpectedRead = async (): Promise<never> => { throw new Error('captured defaults must not reread'); };
            const prepare = createUiPrepareSessionSpawnNewInput({ readSettings: unexpectedRead,
                createLoader: () => ({ readPersonalDefaults: unexpectedRead, readSource: unexpectedRead,
                    readTeam: unexpectedRead, readHome: unexpectedRead }), resolveDefaultAgentTarget: unexpectedRead });
            const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
            const executionTarget = { serverId: home.id, machineId: targetMachineId };
            const prepared = await prepare({ executionTarget, agentTarget, directory: { kind: 'path', path: '/repo' } }, {
                surface: 'ui', sessionCreationDefaults: { context: captured.context,
                    authoredChoices: { executionTarget, agentTarget } },
            });
            expect(resolveManagedSessionDefaults({ ...prepared.defaults.context, agentTargetKey: '' }).approvalProfileId)
                .toMatchObject({ value: profileId, source: 'machine' });
            expect(prepared.input.approvalProfileId).toBeUndefined();
        } finally { await model.unmount(); }
    });
    it('reopens No primary Team with its retained Team row and defaults', async () => {
        const home = await network.addHome('https://clear-primary-team.test', 'member');
        const scope = { serverId: home.id, accountId: 'member' };
        const draftId = 'cleared-primary-team';
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const modelId = 'sonnet';
        const approvalProfileId = 'team-approval';
        const team = teamSummaryFixture({ viewerRole: 'member', policy: teamPolicyFixture({
            sessionCreationPolicy: 'team_default', externalSharingPolicy: 'team_admins_only', managedDefaultsStatus: 'available',
            managedDefaults: { groups: {}, team: {
                approvalProfileId,
                modelByAgentTargetKey: { [agentTargetKey]: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
                    ref: { agentTargetKey, providerConnectionId: null, modelId } }) },
            } },
        }) });
        const defaultGrant = { accessLevel: 'edit', canApprovePermissions: false } as const;
        const settings = { ...settingsDefaults, useEnhancedSessionWizard: false };
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: home.serverUrl,
            initialAccounts: [{ accountId: scope.accountId, snapshot: { content: { t: 'plain', v: settings }, version: 1 } }] });
        network.setHttpResponder(async (input, init) => {
            const response = accountSettings.handle(input, init);
            if (response) return response;
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            if (path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (path === '/v1/teams/get') return Response.json(team);
            if (path === '/v1/session-access/principals/resolve') {
                const { creationTeamId } = JSON.parse(String(init?.body ?? '{}')) as { creationTeamId?: string };
                return Response.json({ v: 1, principals: [], ...(creationTeamId === team.id ? { creationDecision: {
                    v: 1, teamId: team.id, teamName: team.name, requiredByPolicy: false,
                    defaultGrant, externalSharingPolicy: 'team_admins_only',
                } } : {}) });
            }
            return null;
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
        storage.getState().applySettingsLocal(settings);
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })], false,
            { sourceServerId: home.id });
        storage.getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: 'machine-1', path: '/repo' }] });

        let model = await renderHook(() => useNewSessionScreenModel({ draftId }));
        const editor = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected the simple composer');
            const access = current.simpleProps.agentInputExtraActionChips?.find(chip => chip.key === 'session-access');
            const render = access?.collapsedContentPopover?.renderContent;
            if (typeof render !== 'function') throw new Error('Expected the access editor');
            const element = render({ requestClose: () => {}, maxHeight: 600 });
            if (!React.isValidElement<SessionAccessEditorProps>(element)) throw new Error('Expected the access editor element');
            return element;
        };
        await vi.waitFor(() => expect(React.isValidElement(editor())).toBe(true));
        let sheet: Awaited<ReturnType<typeof renderScreen>> | null = await renderScreen(editor());
        try {
            await vi.waitFor(() => expect(editor().props.model.context?.options).toContainEqual(expect.objectContaining({ teamId: team.id })));
            // Added by mistake and removed again: the draft is private, without a primary Team.
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected the simple composer');
            await act(async () => current.simpleProps.promptStore.setPrompt('A private task'));
            await act(async () => editor().props.actions.addPrincipal({ kind: 'team', teamId: team.id }));
            await act(async () => { await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.primaryTeamId).toBe(team.id)); });
            await act(async () => editor().props.actions.requestRemove({ kind: 'team', teamId: team.id }));
            await act(async () => { await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.primaryTeamId).toBeNull()); });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.access?.grants ?? []).toEqual([]);
            expect(editor().props.model.context?.primaryTeamId).toBeNull();

            await act(async () => editor().props.actions.setContext(team.id));
            await vi.waitFor(() => expect(editor().props.model.context?.confirmation?.teamId).toBe(team.id));
            await act(async () => editor().props.actions.confirmContext());
            expect(editor().props.model.context?.primaryTeamId).toBe(team.id);
            await act(async () => editor().props.actions.setContext(null));
            expect(editor().props.model.context?.confirmation?.teamId).toBeNull();
            await act(async () => editor().props.actions.confirmContext());
            expect(editor().props.model.context?.primaryTeamId).toBeNull();
            expect(editor().props.model.grants.map(({ principal }) => principal.ref)).toEqual([{ kind: 'team', teamId: team.id }]);

            await sheet?.unmount();
            sheet = null;
            await model.unmount();
            const saved = readNewSessionDraftFromRepository({ scope, draftId });
            expect.soft(saved?.primaryTeamId).toBeNull();
            expect(saved?.access?.grants).toEqual([{ subject: { kind: 'team', teamId: team.id }, ...defaultGrant }]);
            model = await renderHook(() => useNewSessionScreenModel({ draftId }));
            await vi.waitFor(() => expect(model.getCurrent().managedDefaults?.approvalProfileId?.value).toBe(approvalProfileId));
            expect(editor().props.model.context?.primaryTeamId).toBeNull();
            expect(editor().props.model.grants.map(({ principal }) => principal.ref)).toEqual([{ kind: 'team', teamId: team.id }]);
            const reopened = model.getCurrent();
            if (reopened.variant !== 'simple') throw new Error('Expected the reopened simple composer');
            expect(reopened.simpleProps.modelMode).toBe(modelId);
        } finally {
            await sheet?.unmount();
            await model.unmount();
        }
    });

    it.each<{ late: boolean; override: boolean; blank?: boolean }>([{ late: false, override: true }, { late: true, override: true },
        { late: false, override: false }, { late: true, override: false },
        { late: false, override: false, blank: true }])('restores explicit placement=$override and Team label with late snapshot=$late blank=$blank', async ({ late, override, blank }) => {
        const home = await network.addHome('https://shared-team-defaults.test', 'admin-a');
        const placement = { kind: 'preset', homeId: home.id, presetId: '0459116f-1a83-483a-b734-fdcfe8c7f2bf' } as const;
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const policy = teamPolicyFixture({ managedDefaults: { team: { placement,
            permissionModeByAgentTargetKey: { [agentTargetKey]: 'read-only' },
            modelByAgentTargetKey: { [agentTargetKey]: SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1,
                ref: { agentTargetKey, providerConnectionId: null, modelId: 'sonnet' } }) },
        }, groups: {} }, managedDefaultsStatus: 'available' });
        // A's projection cannot satisfy B's qualified read, even on the same Home.
        applyTeamProjection({ scope: { serverId: home.id, accountId: 'admin-a' }, address: { serverId: home.id, teamId: 'team-1' }, observedAt: 1,
            team: teamSummaryFixture({ policy, capabilities: teamCapabilitiesFixture({ manageSettings: true }) }) });
        const member = await network.addHome(home.serverUrl, 'member-b');
        const team = teamSummaryFixture({ policy, viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) });
        let teamArrival = createDeferred<void>();
        network.setHttpResponder(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }));
            if (path === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (path === '/v1/teams/get') { await teamArrival.promise; return Response.json(team); }
            return null;
        });
        await upsertAndActivateServer({ serverUrl: member.serverUrl });
        await restoreConnectionToActiveServer({ token: member.token });
        const scope = { serverId: member.id, accountId: 'member-b' };
        await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
        storage.setState({ profileScope: scope, settingsScope: scope, settings: { ...settingsDefaults, useEnhancedSessionWizard: false } });
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })], false, { sourceServerId: member.id });
        storage.getState().applyAuthoringMemory({ recentMachinePaths: [{ machineId: 'machine-1', path: '/repo' }] });
        const publish = () => { teamArrival.resolve(); applyTeamProjection({ scope, address: { serverId: member.id, teamId: 'team-1' }, observedAt: 2, team }); };
        if (!late) publish();
        let model = await renderHook(() => useNewSessionScreenModel({ draftId: `shared-team-${late}-${override}-${blank ?? false}` }));
        const simple = () => {
            const current = model.getCurrent();
            if (current.variant !== 'simple') throw new Error('Expected Home composer');
            return current.simpleProps;
        };
        await act(async () => { await vi.waitFor(() => expect(simple().agentInputExtraActionChips?.some(chip => chip.key === 'session-access')).toBe(true)); });
        const chip = simple().agentInputExtraActionChips?.find(chip => chip.key === 'session-access');
        const render = chip?.collapsedContentPopover?.renderContent;
        if (typeof render !== 'function') throw new Error('Expected access editor');
        const editor = render({ requestClose: () => {}, maxHeight: 600 });
        if (!React.isValidElement<SessionAccessEditorProps>(editor)) throw new Error('Expected access editor element');
        if (!blank) await act(async () => simple().promptStore.setPrompt('Continue the Team task'));
        await act(async () => editor.props.actions.addPrincipal({ kind: 'team', teamId: 'team-1' }));
        // Sharing with one Team, without touching Primary Team, still makes it primary.
        if (!blank) await act(async () => { await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope,
            draftId: `shared-team-${late}-${override}-false` })?.primaryTeamId).toBe('team-1')); });
        if (late) {
            expect(simple().selectedMachineId).toBe('machine-1');
            await act(async () => { publish(); });
        }
        const machineContent = simple().machinePopover?.renderContent;
        if (typeof machineContent !== 'function') throw new Error('Expected Machine picker');
        // The open Machine picker is store-subscribed (A5, 3ac1dfedeb6): mount it and read the
        // props the real selection content receives.
        const pickerScreen = await renderScreen(<>{machineContent({ requestClose: () => {}, maxHeight: 600 })}</>);
        const picker = pickerScreen.tree.root.findByType(NewSessionMachineSelectionContent) as unknown as
            { props: NewSessionMachineSelectionContentProps };
        expect(picker.props.managedPlacementPreset).toEqual(placement);
        expect(simple().selectedMachineId).not.toBe('machine-1');
        // Pick through the real New Session Machine picker, leave, then restore
        // the same draft through its repository reader (not a hand-built seed).
        if (override) await act(async () => picker.props.onSelectMachine(createMachineFixture({ id: 'machine-1', active: true, storageMode: 'plain' })));
        await pickerScreen.unmount();
        expect(simple().permissionMode).toBe('read-only');
        expect(simple().modelMode).toBe('sonnet');
        if (override) await act(async () => {
            const { handlePermissionModeChange, setModelMode } = simple();
            if (!handlePermissionModeChange || !setModelMode) throw new Error('Expected the simple launcher controls');
            handlePermissionModeChange('default');
            setModelMode('default');
        });
        expect(simple().permissionMode).toBe(override ? 'default' : 'read-only');
        expect(simple().modelMode).toBe(override ? 'default' : 'sonnet');
        if (override) expect(simple().selectedMachineId).toBe('machine-1');
        // Resize at the RN window boundary, then restore the same draft as a
        // responsive host remount does. Sharing is authored even before typing.
        viewport.width = 390;
        await model.rerender();
        expect(simple().permissionMode).toBe(override ? 'default' : 'read-only');
        expect(simple().agentInputExtraActionChips?.find(chip => chip.key === 'session-access')?.collapsedContentPopover?.label).toBe(team.name);
        viewport.width = 1440;
        await model.rerender();
        expect(simple().permissionMode).toBe(override ? 'default' : 'read-only');
        await model.unmount();
        const saved = readNewSessionDraftFromRepository({ scope, draftId: `shared-team-${late}-${override}-${blank ?? false}` });
        expect(saved?.input).toBe(blank ? '' : 'Continue the Team task');
        expect(saved?.permissionModeExplicit).toBe(override ? true : undefined);
        expect(saved?.permissionMode).toBe('default');
        expect(saved?.modelSelection).toBe(override ? null : undefined);
        expect(saved?.access?.grants[0]?.subject).toEqual({ kind: 'team', teamId: 'team-1' });
        if (late) { teamArrival = createDeferred<void>(); resetTeamsSnapshotsForTests(); }
        // Returning from another page opens the draft without the old picker route handoff.
        router.setParams({ machineId: undefined, spawnServerId: undefined, machinePoolId: undefined });
        model = await renderHook(() => useNewSessionScreenModel({ draftId: `shared-team-${late}-${override}-${blank ?? false}` }));
        if (late) await act(async () => { publish(); });
        // Wait for the same qualified binding that supplies restored defaults.
        const binding = await renderHook(() => useTeamBinding(member.id, 'team-1'));
        await act(async () => { await vi.waitFor(() => {
            const current = binding.getCurrent();
            expect(current.kind === 'bound' ? current.state.kind : null).toBe('ready');
        }); });
        await binding.unmount();
        expect(simple().permissionMode).toBe(override ? 'default' : 'read-only');
        expect(simple().modelMode).toBe(override ? 'default' : 'sonnet');
        if (override) expect(simple().selectedMachineId).toBe('machine-1');
        const restoredChip = simple().agentInputExtraActionChips?.find(chip => chip.key === 'session-access');
        expect(restoredChip?.collapsedContentPopover?.label).toBe(team.name);
        if (!late && !override) {
            let renders = 0;
            const labels = await renderHook(() => {
                renders += 1;
                return useSessionAccessTeamNames(scope, [{ kind: 'team', teamId: 'team-1' }]);
            });
            const previous = labels.getCurrent();
            renders = 0;
            await act(async () => {
                for (let index = 0; index < 1000; index += 1) applyTeamProjection({ scope,
                    address: { serverId: member.id, teamId: `unrelated-${index}` }, observedAt: 3,
                    team: teamSummaryFixture({ id: `unrelated-${index}` }) });
            });
            expect(renders).toBe(0);
            expect(labels.getCurrent()).toBe(previous);
            await act(async () => { applyTeamProjection({ scope,
                address: { serverId: member.id, teamId: 'team-1' }, observedAt: 4,
                team: { ...team, name: 'Renamed Team' } }); });
            expect(labels.getCurrent().get('team-1')).toBe('Renamed Team');
            expect(renders).toBeGreaterThan(0);
            await labels.unmount();
        }
        await model.unmount();
    });
});
