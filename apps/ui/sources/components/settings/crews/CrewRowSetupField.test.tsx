import React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PROFILE_RECORDS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowMutationV1Schema,
    ProfileRowReadRequestV1Schema, ProfileRowReadResponseV1Schema, ProfileRowReadWithTransferV1Schema, ProfileRowV1Schema,
    type ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import { RoleDetailScreen } from '@/components/settings/roles/RoleDetailScreen';
import { DropdownMenu, type DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactListHttpResponse, createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { CrewDetailScreen } from './CrewDetailScreen';
import { preparePortableCrewDraft } from './preparePortableCrewDraft';
import { useOpenCrewDraft } from './useOpenCrewDraft';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module);
beforeEach(() => stubBrowserEventWindowForTests('https://app.happier.test'));
afterEach(async () => { navigation.push.mockReset(); await standardCleanup(); });

const CREW: CrewArtifactV1 = {
    name: 'Delivery',
    lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', job: '' },
    members: [
        { rowId: 'build', as: 'session', roleId: 'builder', job: 'Build it' },
        { rowId: 'parent', as: 'session', roleId: 'planner', job: 'Plan it' },
        { rowId: 'child', as: 'subagent', parentRowId: 'parent', roleId: 'scout', job: 'Look around' },
    ],
};

/** One Home whose crews and presets are stored by its own HTTP routes; only what the app writes ever appears there. */
async function openCrew({ background = false, saved = [], gonePreset, goneCrew, childAgent, builderEngine }: {
    childAgent?: string; background?: boolean; saved?: readonly ProfileRowV1[]; gonePreset?: string; goneCrew?: string;
    builderEngine?: string;
} = {}) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
    const store = (id: string, crew: CrewArtifactV1, revision = 1) => artifacts.replaceStoredRow({
        id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
        headerVersion: revision, bodyVersion: revision, seq: revision, createdAt: 1, updatedAt: revision,
    });
    const goneSetup: CrewRowV1['setup'] = gonePreset ? { kind: 'preset', presetId: 'gone', presetName: gonePreset }
        : goneCrew ? { kind: 'crew', crewId: 'gone', crewName: goneCrew } : undefined;
    store('delivery', goneSetup ? { ...CREW, members: CREW.members.map(row => row.rowId === 'build' ? { ...row, setup: goneSetup } : row) } : CREW);
    if (childAgent) store('delivery', { ...CREW, members: CREW.members.map(row => row.rowId === 'child'
        ? { ...row, setup: { kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey: childAgent } } } : row) });
    store('website', { name: 'Website', lead: { rowId: 'lead', as: 'session', roleId: 'builder', job: '' }, members: [] });
    const presets: ProfileRowV1[] = [...saved];
    const promptLibrary = createPromptLibraryCatalogBoundary(builderEngine ? { records: [{
        key: 'role-overrides', value: { v: 1, overrides: {
            builder: { roleId: 'builder', engine: { agentTargetKey: builderEngine } },
        } },
    }] } : {});
    const state: { refusePresets: boolean; refuseCrew?: boolean; holdPresets?: Promise<void>; onArtifactCreate?: (id: unknown) => Promise<Response | undefined> } = { refusePresets: false };
    const served = await serveActionHomes({
        homes: [
            { key: 'home', serverUrl: 'https://crew-setup.test', accountId: 'owner', currentAccount: true },
            ...(background ? [{ key: 'focused', serverUrl: 'https://crew-focused.test', accountId: 'other-owner', currentAccount: true }] : []),
        ],
        route: async request => {
            if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (request.path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            const addressed = request.home === 'home';
            const localPresets = addressed ? presets : [];
            const transferControl = { status: 'absent' } as const;
            if (request.path.endsWith('/profiles/reference-guard')) return Response.json({ status: 'ready', revision: 'absent' });
            if (request.path.endsWith('/profiles/transfer')) return Response.json(transferControl);
            // Role overrides, without which no Role is known.
            if (request.path.startsWith('/v1/account/entity-rows/prompt-library')) return await promptLibrary.handle(request.path) ?? undefined;
            if (request.path === '/v1/account/entity-rows/profiles') return Response.json({ status: 'listed', rows: localPresets,
                nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 'absent', transferControl });
            if (request.path === PROFILE_RECORD_READ_ROUTE_V1 && request.method === 'POST') {
                const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(request.body);
                const stored = localPresets.find(row => row.id === id);
                const row = ProfileRowReadResponseV1Schema.parse(stored
                    ? { status: 'present', content: stored.content, revision: stored.revision } : { status: 'absent' });
                return Response.json(includeTransferControl ? ProfileRowReadWithTransferV1Schema.parse({ row, transferControl }) : row);
            }
            if (request.path === PROFILE_RECORDS_ROUTE_V1 && request.method === 'POST') {
                const mutation = ProfileRowMutationV1Schema.parse(request.body);
                await state.holdPresets;
                if (!addressed || state.refusePresets) return Response.json({ status: 'conflict', revision: 4 });
                presets.push({ id: mutation.id, revision: 1, content: mutation.content });
                return Response.json({ status: 'updated', revision: 1, cursor: 1, referenceGuardRevision: 1 });
            }
            if (!addressed) {
                if (request.method === 'GET' && request.path === '/v1/artifacts') return createArtifactListHttpResponse(request.url, []);
                return undefined;
            }
            if (state.refuseCrew && request.method === 'POST' && request.path === '/v1/artifacts/delivery') {
                return Response.json({ error: 'forbidden' }, { status: 403 });
            }
            if (request.method === 'POST' && request.path === '/v1/artifacts') {
                const refused = await state.onArtifactCreate?.(Object(request.body).id);
                if (refused) return refused;
            }
            return artifacts.handle(`${request.path}${request.url.search}`, {
                method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            }) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const mount = () => renderScreen(<CrewDetailScreen serverId={served.homes.home!.id} crewId="delivery" />);
    let screen = await mount();
    const find = (id: string) => screen.findByTestId(id);
    const press = async (id: string) => {
        await vi.waitFor(() => expect(find(id)).toBeTruthy(), { timeout: 10_000 });
        await screen.pressByTestIdAsync(id);
    };
    const stored = () => CrewArtifactV1Schema.parse(JSON.parse(artifacts.readPlainBody('delivery')!));
    const banner = (id: string) => screen.findAllByType(AttentionBanner).find(entry => entry.props.testID === id);
    const row = (rowId: string) => [stored().lead, ...stored().members].find(candidate => candidate?.rowId === rowId);
    const setupLabel = (rowId: string) => find(`crew.row.${rowId}.setup.trigger`)?.props.accessibilityLabel as string | undefined;
    const openBuildMenu = async () => {
        await vi.waitFor(() => expect(find('crew.row.build.menu')).toBeTruthy());
        const readMenu = () => screen.findAllByType(DropdownMenu).map(node => node.props as DropdownMenuProps).find(props => {
            if (typeof props.trigger !== 'function') return false;
            const trigger = props.trigger({ open: false, toggle: () => {}, openMenu: () => {}, closeMenu: () => {}, selectedItem: null });
            return React.isValidElement<{ testID?: string }>(trigger) && trigger.props.testID === 'crew.row.build.menu';
        });
        const closedMenu = readMenu();
        if (!closedMenu) throw new Error('Crew row menu is missing');
        await act(async () => { closedMenu.onOpenChange(true); });
        return readMenu()!;
    };
    const agentRows = (): readonly AgentInputChipPickerOption[] => screen.findAllByType(AgentInputChipPickerPopover)
        .flatMap(picker => picker.props.open ? picker.props.options : []);
    return {
        openBuildMenu, presets, state, serverId: served.homes.home!.id, text: () => screen.getTextContent(), find, banner, press,
        agentChoices: () => agentRows().filter(option => !option.disabled).map(option => option.id), agentRows, row, setupLabel, stored,
        presetWrites: () => served.requests
            .filter(request => request.method === 'POST' && request.path === PROFILE_RECORDS_ROUTE_V1)
            .map(({ home, accountId }) => ({ home, accountId })),
        crewWrites: () => served.requests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts/delivery').length,
        type: (id: string, text: string) => act(async () => screen.changeTextByTestId(id, text)),
        openRow: async (rowId: string) => {
            await press(`crew.row.${rowId}`);
            await vi.waitFor(() => expect(setupLabel(rowId)).toBeTruthy());
        },
        async seedBuildSetup(setup: CrewRowV1['setup']) {
            await screen.unmount();
            store('delivery', { ...CREW, members: CREW.members.map(row => row.rowId === 'build' ? { ...row, setup } : row) }, 2);
            screen = await mount();
        },
        async saveBuildAsRole() {
            const menu = await openBuildMenu();
            const action = menu.items.find(item => item.id === 'save-role');
            if (!action) throw new Error('Save as a role menu is missing');
            await act(async () => { menu.onSelect(action.id); });
            await vi.waitFor(() => expect(row('build')?.roleId).not.toBe('builder'));
            const roleId = row('build')!.roleId!;
            await screen.unmount();
            const reopened = await renderScreen(<RoleDetailScreen target={{ kind: 'role', roleId }} />);
            await vi.waitFor(() => expect(reopened.findByTestId('settings.roles.detail.engine.field')).toBeTruthy());
            const role = RoleArtifactV1Schema.parse(JSON.parse(artifacts.readPlainBody(roleId)!));
            return { role, roleId, disclosure: action.subtitle };
        },
        async reopen() { await screen.unmount(); screen = await mount(); },
    };
}

it('saves a Custom agent as a preset, uses it in the row, and offers it again from the stored catalog', async () => {
    const f = await openCrew();
    await f.openRow('build');
    expect(f.setupLabel('build')).toMatch(/^Setup: Builder’s own/);

    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.placement');
    await f.press('crew.row.build.setup.custom.placement.menu:managed');
    await f.press('crew.row.build.setup.custom.keep');
    expect(f.find('crew.row.build.setup.custom.use')?.props.disabled).toBe(true);
    await f.type('crew.row.build.setup.custom.name', 'Careful builder');

    f.state.refusePresets = true;
    await f.press('crew.row.build.setup.custom.use');
    await vi.waitFor(() => expect(f.banner('crew.row.build.failure')?.props).toMatchObject({ title: t('crews.saveFailed'), details: ['profile_revision_conflict'] }));
    expect(f.row('build')).not.toHaveProperty('setup');

    f.state.refusePresets = false;
    await f.press('crew.row.build.setup.custom.use');
    await vi.waitFor(() => expect(f.row('build')?.setup).toEqual({ kind: 'preset', presetId: f.presets[0]?.id, presetName: 'Careful builder' }));
    expect(f.presets).toHaveLength(1);
    expect(f.presets[0]?.content).toMatchObject({ v: { definition: { profile: { name: 'Careful builder', placement: { kind: 'managed' } } } } });

    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup:own');
    await vi.waitFor(() => expect(f.row('build')).not.toHaveProperty('setup'));

    await f.reopen();
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await f.press(`crew.row.build.setup:preset:${f.presets[0]!.id}`);
    await vi.waitFor(() => expect(f.row('build')?.setup).toMatchObject({ kind: 'preset', presetName: 'Careful builder' }));
    await f.reopen();
    await f.openRow('build');
    expect(f.setupLabel('build')).toBe('Setup: Careful builder');
});

it('saves a row\u2019s Custom agent as a preset from the row\u2019s menu, and keeps the typed name with the reason when refused', async () => {
    const f = await openCrew();
    // Only a Custom agent is this row's own; the other Setups already have a name.
    expect((await f.openBuildMenu()).items.map(item => item.id)).not.toContain('save-preset');
    await f.seedBuildSetup({ kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, placement: { kind: 'managed' } } });
    let prompt: NonNullable<Parameters<typeof Modal.prompt>[2]> | undefined;
    // The modal host is the presentation boundary; the row's own handler runs through its options.
    const shown = vi.spyOn(Modal, 'prompt').mockImplementation(async (_title, _message, options) => { prompt = options; return null; });
    onTestFinished(() => shown.mockRestore());
    const menu = await f.openBuildMenu();
    expect(menu.items.find(item => item.id === 'save-preset')?.title).toBe(t('crews.saveAsPreset'));
    await act(async () => { menu.onSelect('save-preset'); });
    const confirm = async (name: string) => {
        let reason: string | null = null;
        await act(async () => { await prompt!.beforeConfirm!(name).catch((error: unknown) => { reason = prompt!.describeFailure!(error); }); });
        return reason;
    };

    expect(await confirm('  ')).toBe(t('profiles.nameRequired'));
    expect(f.presetWrites()).toEqual([]);
    f.state.refusePresets = true;
    expect(await confirm('Careful builder')).toBe(t('crews.saveFailed'));
    expect(f.row('build')?.setup).toMatchObject({ kind: 'custom', setup: { placement: { kind: 'managed' } } });
    expect(f.crewWrites()).toBe(0);

    // Once the Preset is saved the name is done; what the Crew refused is the row's to say and to try again.
    f.state.refusePresets = false;
    f.state.refuseCrew = true;
    expect(await confirm(' Careful builder ')).toBeNull();
    expect(f.banner('crew.row.build.failure')).toBeDefined();
    expect(f.row('build')?.setup).toMatchObject({ kind: 'custom' });
    f.state.refuseCrew = false;
    const refusedWrites = f.crewWrites();
    await f.press('crew.row.build.failure.action');
    await vi.waitFor(() => expect(f.row('build')?.setup).toMatchObject({ kind: 'preset' }));
    expect(f.row('build')?.setup).toEqual({ kind: 'preset', presetId: f.presets[0]?.id, presetName: 'Careful builder' });
    expect(f.presets).toHaveLength(1);
    expect(f.presets[0]?.content).toMatchObject({ v: { definition: { profile: { name: 'Careful builder', placement: { kind: 'managed' } } } } });
    expect(f.crewWrites()).toBe(refusedWrites + 1);
    expect((await f.openBuildMenu()).items.map(item => item.id)).not.toContain('save-preset');
});

it('sets a Crew row placement without saving the reader’s personal Role engine', async () => {
    const builderEngine = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' });
    const f = await openCrew({ builderEngine });
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.placement');
    await f.press('crew.row.build.setup.custom.placement.menu:managed');
    await vi.waitFor(() => expect(f.find('crew.row.build.setup.custom.placement')?.props.accessibilityLabel).toContain(t('newSession.folder.noFolder')));
    await f.press('crew.row.build.setup.custom.use');

    await vi.waitFor(() => {
        const setup = f.row('build')?.setup;
        expect(setup).toMatchObject({ kind: 'custom', setup: { placement: { kind: 'managed' } } });
        expect(setup?.kind === 'custom' && setup.setup.preferredAgentTargetKey).toBeUndefined();
    });
});

it.each([{ refused: false }, { refused: true }])('finishes saving a Custom agent as a preset after its row is closed: %o', async ({ refused }) => {
    const f = await openCrew();
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.keep');
    await f.type('crew.row.build.setup.custom.name', 'Careful builder');
    let release!: () => void;
    f.state.holdPresets = new Promise(resolve => { release = resolve; });
    f.state.refusePresets = refused;
    await f.press('crew.row.build.setup.custom.use');
    await vi.waitFor(() => expect(f.presetWrites()).toHaveLength(1));
    await f.press('crew.row.build.close');
    expect(f.find('crew.row.build.setup.custom')).toBeFalsy();
    release();
    if (refused) {
        await vi.waitFor(() => expect(f.banner('crew.row.build.failure')?.props).toMatchObject({ title: t('crews.saveFailed'), details: ['profile_revision_conflict'] }));
        expect(f.row('build')).not.toHaveProperty('setup');
        return;
    }
    await vi.waitFor(() => expect(f.row('build')?.setup).toEqual({ kind: 'preset', presetId: f.presets[0]?.id, presetName: 'Careful builder' }));
    expect(f.banner('crew.row.build.failure')).toBeUndefined();
    await f.openRow('build');
    expect(f.setupLabel('build')).toBe('Setup: Careful builder');
});

it('saves the Custom agent on the Crew Home while another Account is focused', async () => {
    const f = await openCrew({ background: true });
    await vi.waitFor(() => expect(storage.getState().settingsScope?.accountId).toBe('other-owner'));
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.keep');
    await f.type('crew.row.build.setup.custom.name', 'Crew Home only');
    await f.press('crew.row.build.setup.custom.use');

    await vi.waitFor(() => expect(f.presetWrites()).toEqual([{ home: 'home', accountId: 'owner' }]));
    expect(f.presets).toHaveLength(1);
    await vi.waitFor(() => expect(f.row('build')?.setup).toMatchObject({
        kind: 'preset', presetId: f.presets[0]?.id, presetName: 'Crew Home only',
    }));
    expect(f.crewWrites()).toBe(1);
    await f.reopen();
    await f.openRow('build');
    expect(f.setupLabel('build')).toBe('Setup: Crew Home only');
});

it('gives the row a Custom agent on Use here, and leaves it alone on Cancel or without a choice', async () => {
    const f = await openCrew();
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.use');
    expect(f.find('crew.row.build.setup.custom')).toBeFalsy();
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.placement');
    await f.press('crew.row.build.setup.custom.placement.menu:automatic');
    await vi.waitFor(() => expect(f.find('crew.row.build.setup.custom.placement')?.props.accessibilityLabel).toContain(t('profiles.launchPlacement.automatic')));
    await f.press('crew.row.build.setup.custom.cancel');
    expect(f.crewWrites()).toBe(0);

    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    await f.press('crew.row.build.setup.custom.placement');
    await f.press('crew.row.build.setup.custom.placement.menu:automatic');
    // A menu applies its choice one frame after it closes; the chip says when it has.
    await vi.waitFor(() => expect(f.find('crew.row.build.setup.custom.placement')?.props.accessibilityLabel).toContain(t('profiles.launchPlacement.automatic')));
    await f.press('crew.row.build.setup.custom.use');
    await vi.waitFor(() => expect(f.row('build')?.setup).toMatchObject({ kind: 'custom', setup: { placement: 'automatic' } }), { timeout: 10_000 });
    expect(f.crewWrites()).toBe(1);
    expect(f.presets).toEqual([]);
    await f.reopen();
    await f.openRow('build');
    expect(f.setupLabel('build')).toMatch(/^Setup: Custom agent/);
});

it('offers a read-only Role only the Agents that can be kept from changing files, and says so on the others', async () => {
    const f = await openCrew();
    const openChoices = async (rowId: string) => {
        await f.openRow(rowId);
        await f.press(`crew.row.${rowId}.setup.trigger`);
        await f.press(`crew.row.${rowId}.setup.custom.open`);
        await f.press(`crew.row.${rowId}.setup.custom-agentTarget`);
        await vi.waitFor(() => expect(f.agentChoices()).toContain('agent:happier.agent.claude/claude'));
    };
    await openChoices('child');
    // The Roles arrive from the Home after the row opens.
    await vi.waitFor(() => expect(f.agentChoices()).not.toContain('agent:happier.agent.kilo/kilo'), { timeout: 10_000 });
    expect(f.agentChoices()).toContain('agent:happier.agent.claude/claude');
    expect(f.agentRows().find(option => option.id === 'agent:happier.agent.kilo/kilo')?.subtitle).toBe(t('errors.rolePolicyUnenforceable'));
    await openChoices('build');
    expect(f.agentChoices()).toContain('agent:happier.agent.kilo/kilo');
});

it('keeps naming a saved Agent that its Role no longer offers', async () => {
    const f = await openCrew({ childAgent: 'agent:happier.agent.kilo/kilo' });
    await f.openRow('child');
    expect(f.setupLabel('child')).toContain('Kilo');
    await f.press('crew.row.child.setup.trigger');
    await f.press('crew.row.child.setup.custom.open');
    await vi.waitFor(() => expect(f.find('crew.row.child.setup.custom-agentTarget')?.props.accessibilityLabel).toContain('Kilo'));
});

it('says on the row that its Agent can\u2019t keep to a Role that changes no files', async () => {
    const f = await openCrew({ childAgent: 'agent:happier.agent.kilo/kilo' });
    await vi.waitFor(() => expect(f.find('crew.row.child.setupProblem')).toBeTruthy(), { timeout: 10_000 });
    expect(f.text()).toContain(t('errors.rolePolicyUnenforceable'));
    const allowed = await openCrew({ childAgent: 'agent:happier.agent.claude/claude' });
    await vi.waitFor(() => expect(allowed.text()).toContain('Claude'), { timeout: 10_000 });
    expect(allowed.find('crew.row.child.setupProblem')).toBeFalsy();
});

it('says it also of the Agent a row takes because nothing names another', async () => {
    const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { readBackendTargetRefV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const f = await openCrew();
    const useByDefault = (key: string) => act(async () => rememberLastUsedBackendSelection(getActiveServerAccountScope(), {
        lastUsedBackendTarget: readBackendTargetRefV2(key), lastUsedAgent: null }));
    await useByDefault('agent:happier.agent.kilo/kilo');
    await vi.waitFor(() => expect(f.find('crew.row.child.setupProblem')).toBeTruthy(), { timeout: 10_000 });
    expect(f.text()).toContain(t('errors.rolePolicyUnenforceable'));
    await useByDefault('agent:happier.agent.claude/claude');
    await vi.waitFor(() => expect(f.find('crew.row.child.setupProblem')).toBeFalsy());
});

it('names the presets that start this crew, and opens one', async () => {
    const saved = [['release-prep', 'delivery'], ['site-prep', 'website']].map(([id, crewId]) => ProfileRowV1Schema.parse({ id, revision: 1, content: { t: 'plain', v: {
        v: 1, id, definition: { kind: 'inline', profile: LaunchProfileV2Schema.parse({ v: 3, id, name: id, createdAt: 0, updatedAt: 0,
            startsAs: { kind: 'crew', crewId } }) }, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
    } } }));
    const f = await openCrew({ saved });
    await f.press('crew.usedBy.release-prep');
    expect(navigation.push).toHaveBeenCalledWith('/settings/profiles/release-prep');
    expect(f.find('crew.usedBy.site-prep')).toBeFalsy();
});

it.each([{ gonePreset: 'Quick fix' }, { goneCrew: 'Website crew' }])('says on the closed row that what it starts with is gone, and opens the row to choose another: %o', async gone => {
    const f = await openCrew(gone);
    await vi.waitFor(() => expect(f.find('crew.row.build.setupProblem')).toBeTruthy());
    await f.press('crew.row.build.setupProblem.action');
    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup:own');
    await vi.waitFor(() => expect(f.row('build')).not.toHaveProperty('setup'));
    expect(f.find('crew.row.build.setupProblem')).toBeFalsy();
});

it('offers a crew only where the row can lead it', async () => {
    const f = await openCrew();
    const website = (rowId: string) => `crew.row.${rowId}.setup:crew:website`;
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    await vi.waitFor(() => expect(f.find(website('build'))).toBeTruthy());
    // Not itself: a crew can't be led from inside.
    expect(f.find('crew.row.build.setup:crew:delivery')).toBeFalsy();
    await f.press(website('build'));
    await vi.waitFor(() => expect(f.row('build')?.setup).toEqual({ kind: 'crew', crewId: 'website', crewName: 'Website' }));

    for (const rowId of ['lead', 'parent', 'child']) {
        await f.openRow(rowId);
        await f.press(`crew.row.${rowId}.setup.trigger`);
        await vi.waitFor(() => expect(f.find(`crew.row.${rowId}.setup:own`)).toBeTruthy());
        expect(f.find(website(rowId)), rowId).toBeFalsy();
        await f.press(`crew.row.${rowId}.setup.trigger`);
    }
});

it('chooses a row\u2019s setup in the shared picker: search, a chip for each kind, and Add an agent', async () => {
    const saved = ['Careful builder', 'Quick fix'].map(name => ProfileRowV1Schema.parse({ id: name, revision: 1, content: { t: 'plain', v: {
        v: 1, id: name, definition: { kind: 'inline', profile: LaunchProfileV2Schema.parse({ v: 3, id: name, name, createdAt: 0, updatedAt: 0 }) },
        enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
    } } }));
    const f = await openCrew({ saved });
    await f.openRow('build');
    await f.press('crew.row.build.setup.trigger');
    const preset = (name: string) => `crew.row.build.setup:preset:${name}`;
    await vi.waitFor(() => expect(f.find(preset('Quick fix'))).toBeTruthy());
    await vi.waitFor(() => expect(f.find('crew.row.build.setup:crew:website')).toBeTruthy());

    await f.press('contextual-start-who-filter:crew');
    expect(f.find('crew.row.build.setup:crew:website')).toBeTruthy();
    expect(f.find(preset('Quick fix'))).toBeFalsy();
    await f.press('contextual-start-who-filter:all');

    await f.type('contextual-start-who:header:input', 'careful');
    await vi.waitFor(() => expect(f.find(preset('Quick fix'))).toBeFalsy());
    await f.press(preset('Careful builder'));
    await vi.waitFor(() => expect(f.row('build')?.setup).toMatchObject({ kind: 'preset', presetName: 'Careful builder' }));
    expect(f.find('contextual-start-composer')).toBeFalsy();

    await f.press('crew.row.build.setup.trigger');
    await f.press('crew.row.build.setup.custom.open');
    expect(f.find('contextual-start-composer')).toBeFalsy();
    expect(f.find('crew.row.build.setup.custom')).toBeTruthy();
});

it.each([
    [null, 'memoryContext.memory.offlineHeld'],
    ['server_restarting', 'homeGovernance.runtime.waitingForHome'],
] as const)('keeps the crew readable during a Home interruption (%s) and takes edits again when the Home is back', async (reason, noticeKey) => {
    const f = await openCrew();
    await f.openRow('build');
    await f.type('crew.name', 'Delivery team');
    // The realtime store's own connectivity write, as the endpoint supervisor reports it.
    const connect = (status: 'offline' | 'connecting' | 'online') => act(async () => storage.getState().setEndpointConnectivity({
        status, reason: status === 'online' ? null : reason, attempt: 1, nextRetryAt: null, lastConnectedAt: 1_000, lastDisconnectedAt: 2_000, lastErrorMessage: null,
    }));
    onTestFinished(() => storage.getState().resetEndpointConnectivity());

    // The Home's own late checks still report `online` while the page settles, so the outage is reported until it shows.
    await vi.waitFor(async () => {
        await connect('offline');
        expect(f.find('crew.offline')).toBeTruthy();
    });
    expect(f.text()).toContain(t(noticeKey));
    expect(f.find('crew.row.build')).toBeTruthy();
    expect(f.find('crew.name')).toBeFalsy();
    expect(f.find('crew.row.build.setup.trigger')).toBeFalsy();
    expect(f.find('crew.start')?.props.disabled).toBe(true);
    expect(f.crewWrites()).toBe(0);

    if (reason === 'server_restarting') {
        await vi.waitFor(async () => {
            await connect('connecting');
            expect(f.text()).toContain(t(noticeKey));
        });
        expect(f.find('crew.name')).toBeFalsy();
    }

    await connect('online');
    await vi.waitFor(() => expect(f.find('crew.name')?.props.value).toBe('Delivery team'));
    expect(f.find('crew.offline')).toBeFalsy();
    expect(f.setupLabel('build')).toBeTruthy();
});

it('saves the Roles a copied crew brings side by side, and after a refusal sends only what is still missing', async () => {
    const f = await openCrew();
    const recipient = readCurrentServerCredentialAccountScopeLifetime(f.serverId)!;
    const role = (name: string) => RoleArtifactV1Schema.parse({ name, instructions: roleInstructionsFromTextV1(name), runsAs: { kind: 'session' },
        workspaceWrites: 'allow', secondOpinion: 'off', enabled: true });
    const draft = await preparePortableCrewDraft({ v: 1, presets: [], roles: ['One', 'Two', 'Three'].map(role), crew: { name: 'Release', members: [1, 2, 3].map(at => (
        { rowId: `row-${at}`, as: 'session' as const, roleId: `role-${at}`, job: 'Help' })) } }, recipient.scope);
    const [one, two, three] = draft.roles.map(entry => entry.roleId);
    const sent: unknown[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    f.state.onArtifactCreate = async id => {
        sent.push(id);
        await held;
        return id === two && sent.length <= 3 ? Response.json({ error: 'unavailable' }, { status: 400 }) : undefined;
    };
    const first = draft.save(draft.crew);
    try { await vi.waitFor(() => expect(new Set(sent)).toEqual(new Set([one, two, three]))); } finally { release(); }
    expect((await first).ok).toBe(false);

    sent.length = 0;
    f.state.onArtifactCreate = async id => { sent.push(id); return undefined; };
    expect((await draft.save(draft.crew)).ok).toBe(true);
    expect(sent).toEqual([two, draft.crewId]);
});

it('lets a row take the preset a copied crew brings, and names its engine before and after the copy is saved', async () => {
    const f = await openCrew();
    const recipient = readCurrentServerCredentialAccountScopeLifetime(f.serverId)!;
    const targetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude', sourceKind: 'built_in' });
    const draft = await preparePortableCrewDraft({ v: 1, roles: [], presets: [LaunchProfileV2Schema.parse({
        v: 3, id: 'preset-1', name: 'Careful release', placement: 'automatic', createdAt: 0, updatedAt: 0,
        preferredAgentTargetKey: targetKey,
        preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'copied-engine' } },
    })], crew: { name: 'Release',
        lead: { rowId: 'row-1', as: 'session', label: 'Lead', job: 'Ship it',
            setup: { kind: 'preset', presetId: 'preset-1', presetName: 'Careful release' } },
        members: [{ rowId: 'row-2', as: 'session', label: 'Notes', job: 'Write them' }] } }, recipient.scope);
    const presetId = draft.presets[0]!.id;
    const open = await renderHook(() => useOpenCrewDraft());
    expect(open.getCurrent()(draft, recipient.scope)).toBe(true);
    const { crewDraftId } = navigation.push.mock.calls[0]![0].params;
    let screen = await renderScreen(<CrewDetailScreen serverId={f.serverId} crewId={null} crewDraftId={crewDraftId} />);
    const row = `crew.row.${draft.crew.members[0]!.rowId}`;
    const press = async (id: string) => {
        await vi.waitFor(() => expect(screen.findByTestId(id)).toBeTruthy());
        await screen.pressByTestIdAsync(id);
    };
    // The closed row's facts end its title's line; the open row leaves them to its Setup.
    const meta = () => {
        const heading = screen.findAllByType(Item).find(item => item.props.testID === row)?.props;
        return String(heading?.titleMeta ?? '');
    };
    const field = () => String(screen.findByTestId(`${row}.setup.trigger`)?.props.accessibilityLabel ?? '');

    // With no Setup it says whose Agent it will start on: here the lead's, which is the Account's own.
    await vi.waitFor(() => expect(meta()).toBe('Claude'));
    await press(row);
    await press(`${row}.setup.trigger`);
    await press(`${row}.setup:preset:${presetId}`);
    await vi.waitFor(() => expect(field()).toMatch(/^Setup: Careful release.*copied-engine/));
    expect(f.presets).toEqual([]);

    await press('crew.create');
    await vi.waitFor(() => expect(f.presets.map(preset => preset.id)).toEqual([presetId]));
    await screen.unmount();

    // Only the Home's own copy is left to read.
    screen = await renderScreen(<CrewDetailScreen serverId={f.serverId} crewId={draft.crewId} />);
    await vi.waitFor(() => expect(meta()).toMatch(/copied-engine.*Careful release/));
    await press(row);
    await vi.waitFor(() => expect(field()).toMatch(/^Setup: Careful release.*copied-engine/));
});

it.each(['account_provider_connection', 'team_resource'] as const)('starts with the engine kept by Save as a role (%s)', async source => {
    const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const agentTargetKey = buildBackendTargetKeyV2(target);
    const modelId = 'chosen-model';
    const providerConnectionId = 'my-provider';
    const model = source === 'team_resource'
        ? { source, teamId: 'team-one', resourceId: 'team-key', expectedResourceRevision: 1, deliveryMode: 'vendor-native' }
        : { source, providerConnectionId };
    const f = await openCrew();
    await f.seedBuildSetup({ kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
        preferredAgentTargetKey: agentTargetKey,
        preferredModelSelection: { v: 2, updatedAt: 1, ref: { ...model, agentTargetKey, modelId } },
        ...(source === 'account_provider_connection' ? { configuration: {
            mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
            permissionIntent: { value: null, updatedAtMs: 1 },
            options: { [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: 'high', updatedAtMs: 1 } },
        } } : {}),
    }) });
    const { role, roleId, disclosure } = await f.saveBuildAsRole();
    const selection = resolveRoleSelectionV1({ roleId, settingsRoles: { [roleId]: role } });
    if (!selection.ok) throw new Error('Could not resolve the saved Role');
    const prepared = prepareSessionSpawnStartV1({ roleId }, {
        documents: { role: selection.selection }, managed: {},
        routingFor: key => key === agentTargetKey ? { key: agentTargetKey, target } : undefined,
    });
    if (!prepared.ok) throw new Error('Role start refused');
    const start = prepared.complete();
    if (!start.ok) throw new Error('Role start refused');
    if (source === 'account_provider_connection') {
        expect(start.input.modelSelection?.ref).toEqual({ agentTargetKey, modelId, providerConnectionId });
        expect(start.input.configuration?.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value).toBe('high');
        expect(disclosure).toBeUndefined();
    } else {
        expect(role.engine).toEqual({ agentTargetKey });
        expect(start.input.modelSelection).toBeUndefined();
        expect(disclosure).toBe('This Role won’t keep the selected model.');
    }
});
