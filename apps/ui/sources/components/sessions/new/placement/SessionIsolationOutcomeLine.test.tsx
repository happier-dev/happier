import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';

import { findTestInstanceByTypeWithProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { proposeMachineIsolationOutcome } from '@/sync/domains/machines/machineIsolationPolicy';

installMachinesSettingsCommonModuleMocks();
// Collect the real component graph before the per-test deadline starts, including the Action
// executor the preset read imports lazily on first dispatch (about 5 s cold under Vitest).
await import('./SessionIsolationOutcomeLine');
await import('@/sync/ops/actions/defaultActionExecutor');

import { describeSessionIsolationOutcome, type SessionIsolationOutcomeInput } from './sessionIsolationOutcome';
import { describeAgentPlaceRefusal, resolveSessionTargetPlace } from './sessionTargetPlace';

const docker = { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' };
const policy: MachineIsolationPolicyV1 = {
    configuredSandboxes: { node: { provisioner: docker, presetId: 'node-22' } },
    workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'node', lifecycle: 'fresh' },
        botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'sandbox', configuredSandboxId: 'node', lifecycle: 'shared-kept' } },
};
const stored = { status: 'ready', source: 'stored', policy, metadataVersion: 3 } as const;
const unset = { status: 'ready', source: 'default', policy: { configuredSandboxes: {}, workKinds: {
    sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } }, metadataVersion: 1 } as const;

type LineProps = React.ComponentProps<typeof import('./SessionIsolationOutcomeLine').SessionIsolationOutcomeLine>;
type PlacementProps = Partial<SessionIsolationOutcomeInput> & Omit<LineProps, 'outcome' | 'serverId'> & { serverId?: string | null };

async function render(props: PlacementProps) {
    const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
    const outcome = describeSessionIsolationOutcome({ machineName: 'devbox', snapshot: unset, ...props });
    const screen = await renderScreen(<SessionIsolationOutcomeLine {...props} serverId={props.serverId ?? null} outcome={outcome} />);
    const text = screen.findAllByType(Text as never).map(node => String(node.props.children)).join(' ');
    const link = findTestInstanceByTypeWithProps(screen, TextLinkButton, { testID: 'session-isolation-outcome.link' })?.props;
    return { text, link };
}

describe('session isolation outcome line', () => {
    it('reads the proposed sandbox preset without loading the Home preset catalog', async () => {
        const homeId = 'srv_sandbox_outcome';
        const preset = createPlainManagedMachinePresetFixture({
            id: 'node-22', homeId, revision: 1, name: 'Node workspace', owner: { kind: 'account', accountId: 'owner' },
            launch: { provider: docker, schemaVersion: 1, name: 'Node workspace', choices: {} },
            projectFiles: { kind: 'sync', mode: 'keep_both_in_sync' },
        });
        const homes = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://sandbox-outcome.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset });
                if (request.path === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: [preset] });
            },
        });
        onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
        const serverId = homes.homes.home!.id;
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const outcome = proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined;
        const screen = await renderScreen(<SessionIsolationOutcomeLine serverId={serverId}
            outcome={describeSessionIsolationOutcome({ machineName: 'devbox', snapshot: stored, outcome })}
            projectFiles={{ source: { target: { serverId, machineId: 'devbox' }, directory: '/work/app' }, override: undefined, onChange: () => {} }} />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('machineDetailPage.projectFiles.withFresh'));
        expect(homes.requests.filter(request => request.path.startsWith('/v1/machines/presets/'))
            .map(({ path, body }) => ({ path, body }))).toEqual([
            { path: '/v1/machines/presets/get', body: { homeId, id: preset.id } },
        ]);
    });

    it('explains Cloud work and controller relay when a local sandbox has also been chosen', async () => {
        const { text } = await render({
            snapshot: stored,
            outcome: proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined,
            agentEnvironment: { text: 'Work runs in Codex Cloud using your Codex allowance. devbox relays live updates.' },
        });
        expect(text).toContain('Work runs in Codex Cloud using your Codex allowance. devbox relays live updates.');
        expect(text).not.toContain('machineDetailPage.isolation.outcome.fresh');
    });

    it('keeps a direct run on the selected Machine quiet', async () => {
        const { text, link } = await render({ outcome: proposeMachineIsolationOutcome(unset, 'sessions') ?? undefined });
        expect(text).toBe('');
        expect(link).toBeUndefined();
    });

    it('leaves whose Machine it runs on to the status badge above the composer', async () => {
        const { text } = await render({ sharedMachine: { machine: 'devbox', owner: 'Alice' } });
        expect(text).toBe('');
    });

    it('explains a worktree and carries the typed reason when the Machine policy is unreadable', async () => {
        const worktree = await render({ worktree: { kind: 'new', name: 'render-fix' } });
        expect(worktree.text).toContain('render-fix');
        const linked = await render({ worktree: { kind: 'existing', name: '/repo/.worktrees/release' } });
        expect(linked.text).toContain('/repo/.worktrees/release');
        const unknown = await render({ snapshot: { status: 'invalid' } });
        expect(unknown.text).toContain('machineDetailPage.isolation.invalid');
    });

    it('explains a one-run switch from sandbox to direct', async () => {
        const { text } = await render({ snapshot: stored,
            outcome: proposeMachineIsolationOutcome(stored, 'sessions', 'directly') });
        expect(text).toContain('machineDetailPage.isolation.outcome.directlyOnce');
    });

    it('offers "Run directly this time" only to a host that passes the one-Session override', async () => {
        const outcome = proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined;
        const onOverrideChange = vi.fn();
        const manage = await render({ snapshot: stored, outcome, onOverrideChange });
        expect(manage.text).toContain('machineDetailPage.isolation.outcome.fresh');
        expect(manage.link?.label).toBe('machineDetailPage.isolation.outcome.runDirectlyOnce');
        manage.link?.onPress();
        expect(onOverrideChange).toHaveBeenCalledWith('directly');
        const workflow = await render({ snapshot: stored, outcome: proposeMachineIsolationOutcome(stored, 'automationsWorkflows') ?? undefined });
        expect(workflow.text).toContain('machineDetailPage.isolation.outcome.kept');
        expect(workflow.link).toBeUndefined();
    });

    it('says an offline Machine keeps the draft, with no override to offer until it is back', async () => {
        const { text, link } = await render({ snapshot: stored, outcome: proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined,
            offline: true, onOverrideChange: vi.fn() });
        expect(text).toContain('machineDetailPage.isolation.outcome.offline');
        expect(text).not.toContain('machineDetailPage.isolation.outcome.fresh');
        expect(link).toBeUndefined();
    });

    it('says why a reachable Machine refuses a new Session instead of how it would run', async () => {
        const sandboxed = { snapshot: stored, outcome: proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined, onOverrideChange: vi.fn() };
        const { text, link } = await render({ ...sandboxed, startRefusal: 'Serves its scheduled run only' });
        expect(text).toBe('Serves its scheduled run only');
        expect(link).toBeUndefined();
        // Offline is the nearer cause, and the draft waits for it.
        expect((await render({ ...sandboxed, startRefusal: 'Serves its scheduled run only', offline: true })).text)
            .toContain('machineDetailPage.isolation.outcome.offline');
    });

    it('says the offline fact for Workflow placement', async () => {
        const outcome = proposeMachineIsolationOutcome(stored, 'automationsWorkflows') ?? undefined;
        const input = { snapshot: stored, outcome, offline: true, workKind: 'automationsWorkflows' as const };
        const { text, link } = await render(input);
        expect(text).toContain('machineDetailPage.offlineBannerTitle');
        expect(link).toBeUndefined();
    });

    it('leads a fresh sandbox with what happens to the folder; its verb phrase is the one per-Session choice', async () => {
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const outcome = proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined;
        const onChange = vi.fn();
        const source = { target: { serverId: 'home', machineId: 'devbox' }, directory: '/home/leeroy/code/happier' };
        const renderLine = (override?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1) =>
            renderScreen(React.createElement(SessionIsolationOutcomeLine, { serverId: null, outcome: describeSessionIsolationOutcome({ machineName: 'devbox', snapshot: stored, outcome }),
                onOverrideChange: vi.fn(), projectFiles: { source, override, onChange } }));
        const textOf = (screen: Awaited<ReturnType<typeof renderLine>>) =>
            screen.findAllByType(Text as never).map(node => String(node.props.children)).join(' ');
        const menuOf = (screen: Awaited<ReturnType<typeof renderLine>>) => screen.findAllByType(DropdownMenu)
            .find(menu => menu.props.testID === 'session-isolation-outcome.project-files')!;
        const copy = await renderLine();
        expect(textOf(copy)).toContain('machineDetailPage.projectFiles.intoFresh');
        // After its verb phrase the sentence keeps one line beside the link (lab phone: two lines in all), and a
        // shortened sentence is still read whole.
        const sentence = copy.findAllByType(Text as never)
            .find(node => String(node.props.children).includes('machineDetailPage.projectFiles.intoFresh'))!;
        expect(sentence.props.numberOfLines).toBe(1);
        expect(sentence.props.accessibilityLabel).toBe(String(sentence.props.children));
        expect(textOf(copy)).not.toContain('machineDetailPage.isolation.outcome.fresh');
        // An unset preset copies once; Run directly stays beside it.
        expect(menuOf(copy).props.selectedId).toBe('copy_once');
        expect(findTestInstanceByTypeWithProps(copy, TextLinkButton, { testID: 'session-isolation-outcome.link' })?.props.label)
            .toBe('machineDetailPage.isolation.outcome.runDirectlyOnce');
        menuOf(copy).props.onSelect('keep_both_in_sync');
        expect(onChange).toHaveBeenLastCalledWith({ kind: 'sync', mode: 'keep_both_in_sync' });
        const twoWay = await renderLine({ kind: 'sync', mode: 'keep_both_in_sync' });
        expect(textOf(twoWay)).toContain('machineDetailPage.projectFiles.withFresh');
        expect(menuOf(twoWay).props.selectedId).toBe('keep_both_in_sync');
        // Choosing the preset's own option goes back to the default rather than pinning a copy of it.
        menuOf(twoWay).props.onSelect('copy_once');
        expect(onChange).toHaveBeenLastCalledWith(undefined);
        // Git clone takes the folder's repository and current branch for this session.
        expect(menuOf(twoWay).props.items.find((item: { id: string }) => item.id === 'git_clone')?.disabled).toBeUndefined();
        menuOf(twoWay).props.onSelect('git_clone');
        expect(onChange).toHaveBeenLastCalledWith({ kind: 'git_clone' });
    });

    it('offers the same Project files choice for a kept sandbox and for an explicit cloud preset, in their own words', async () => {
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const onChange = vi.fn();
        const source = { target: { serverId: 'home', machineId: 'devbox' }, directory: '/home/leeroy/code/happier' };
        const line = (props: PlacementProps) => renderScreen(<SessionIsolationOutcomeLine
            serverId={null} projectFiles={{ source, override: undefined, onChange }} {...props}
            outcome={describeSessionIsolationOutcome({ machineName: 'devbox', snapshot: stored, ...props })} />);
        const menuOf = (screen: Awaited<ReturnType<typeof line>>) => screen.findAllByType(DropdownMenu)
            .find(menu => menu.props.testID === 'session-isolation-outcome.project-files');
        const textOf = (screen: Awaited<ReturnType<typeof line>>) =>
            screen.findAllByType(Text as never).map(node => String(node.props.children)).join(' ');

        const kept = await line({ outcome: proposeMachineIsolationOutcome(stored, 'automationsWorkflows') ?? undefined });
        expect(textOf(kept)).toContain('machineDetailPage.projectFiles.intoKept');
        expect(textOf(kept)).not.toContain('machineDetailPage.isolation.outcome.kept');
        menuOf(kept)!.props.onSelect('keep_both_in_sync');
        expect(onChange).toHaveBeenLastCalledWith({ kind: 'sync', mode: 'keep_both_in_sync' });
        const keptTwoWay = await line({ outcome: proposeMachineIsolationOutcome(stored, 'automationsWorkflows') ?? undefined,
            projectFiles: { source, override: { kind: 'sync', mode: 'keep_both_in_sync' }, onChange } });
        expect(textOf(keptTwoWay)).toContain('machineDetailPage.projectFiles.withKept');

        // A held cloud preset runs on a new machine from it, whatever the chosen Machine's own policy says.
        const cloud = await line({ outcome: proposeMachineIsolationOutcome(unset, 'sessions') ?? undefined,
            placementPreset: { presetId: 'boat-node-22' }, onOverrideChange: vi.fn() });
        expect(textOf(cloud)).toContain('machineDetailPage.projectFiles.intoNew');
        expect(textOf(cloud)).not.toContain('machineDetailPage.isolation.outcome.directly');
        expect(findTestInstanceByTypeWithProps(cloud, TextLinkButton, { testID: 'session-isolation-outcome.link' })).toBeFalsy();
        menuOf(cloud)!.props.onSelect('git_clone');
        expect(onChange).toHaveBeenLastCalledWith({ kind: 'git_clone' });
        // Until the preset is read (after a reload), the name the draft holds stands in for it.
        const said = vi.spyOn(await import('@/text'), 't').mockImplementation(((key: string, params?: { name?: string }) => params?.name ?? key) as never);
        onTestFinished(() => said.mockRestore());
        const reopened = await line({ placementPreset: { presetId: 'boat-node-22', name: 'Boat Node 22' } });
        expect(textOf(reopened)).toContain('Boat Node 22');
    });

    it('says the one-time override and puts the sandbox back', async () => {
        const onOverrideChange = vi.fn();
        const { text, link } = await render({ snapshot: stored, outcome: proposeMachineIsolationOutcome(stored, 'sessions', 'directly') ?? undefined,
            onOverrideChange });
        expect(text).toContain('machineDetailPage.isolation.outcome.directlyOnce');
        link?.onPress();
        expect(onOverrideChange).toHaveBeenCalledWith(undefined);
    });

    it('lets the person run the Agent in the workspace or on its controller from the in-place line', async () => {
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
        const chosen: string[] = [];
        const remoteWorkspace = {
            workspaceName: 'api-dev', controllerName: 'nl3', rootPath: '/home/coder/api', providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder', isSsh: false, providerGlyph: 'terminal' as const,
            placement: 'in_place' as const, agent: 'controller' as const, controllerAgent: 'available' as const, copyOptionId: null,
            onSelectAgent: (agent: 'workspace' | 'controller') => { chosen.push(agent); },
        };
        const outcome = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot: unset, remoteWorkspace });
        const screen = await renderScreen(<SessionIsolationOutcomeLine serverId={null} outcome={outcome} />);
        expect(screen.getTextContent()).toContain('newSession.remoteWorkspaceWhere.agentOnControllerOutcome');
        // The consequence is the one fact the line exists to say: on a narrow line it wraps under the choice, never cut.
        const { Text } = await import('@/components/ui/text/Text');
        const sentence = screen.findAllByType(Text as never).find((node: { props: { children?: unknown } }) =>
            String(node.props.children).includes('agentOnControllerOutcome'));
        expect(sentence?.props.numberOfLines).toBeUndefined();
        const bar = screen.findByType(SegmentedTabBar as never);
        expect(bar.props.activeTabId).toBe('controller');
        expect(bar.props.tabs.map((tab: { id: string }) => tab.id)).toEqual(['workspace', 'controller']);
        bar.props.onSelectTab('workspace');
        expect(chosen).toEqual(['workspace']);

        // An Agent that cannot run from the controller keeps the option visible, unavailable with its reason, and the
        // line says where it runs instead.
        const unsupported = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot: unset,
            remoteWorkspace: { ...remoteWorkspace, agent: 'workspace', controllerAgent: 'unavailable' } });
        const unsupportedScreen = await renderScreen(<SessionIsolationOutcomeLine serverId={null} outcome={unsupported} />);
        expect(unsupportedScreen.getTextContent()).toContain('newSession.remoteWorkspaceWhere.agentControllerUnavailableOutcome');
        const unsupportedBar = unsupportedScreen.findByType(SegmentedTabBar as never);
        expect(unsupportedBar.props.activeTabId).toBe('workspace');
        expect(unsupportedBar.props.tabs[1]).toMatchObject({ id: 'controller', disabled: true,
            unavailableReason: 'newSession.remoteWorkspaceWhere.agentControllerUnavailable' });

        const pending = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot: unset,
            remoteWorkspace: { ...remoteWorkspace, agent: 'workspace', controllerAgent: 'unknown' } });
        const pendingScreen = await renderScreen(<SessionIsolationOutcomeLine serverId={null} outcome={pending} />);
        const pendingBar = pendingScreen.findByType(SegmentedTabBar as never);
        expect(pendingBar.props.tabs[1]).toMatchObject({ id: 'controller', disabled: true });

        // A copy says its consequence and offers no Agent choice.
        const copy = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot: unset,
            remoteWorkspace: { ...remoteWorkspace, placement: 'copy', copyOptionId: 'copy_once' } });
        const copyScreen = await renderScreen(<SessionIsolationOutcomeLine serverId={null} outcome={copy} />);
        expect(copyScreen.findAllByType(SegmentedTabBar as never)).toHaveLength(0);
    });

    it('shows where a copied workspace runs, with the Agent refusal for a sandbox', async () => {
        const remoteWorkspace = {
            workspaceName: 'api-dev', controllerName: 'devbox', rootPath: '/home/dev/api', providerTitle: null,
            providerPluginId: null, isSsh: true, providerGlyph: 'hard-drives' as const,
            placement: 'copy' as const, agent: 'controller' as const, copyOptionId: 'copy_once' as const,
        };
        const proposal = proposeMachineIsolationOutcome(stored, 'sessions');
        const agent = { title: 'Local Agent', runsInSessionTarget: false };
        const inPlace = { ...remoteWorkspace, placement: 'in_place' as const, agent: 'workspace' as const };
        const copy = await render({ snapshot: stored, outcome: proposal, remoteWorkspace });
        expect.soft(copy.text).toContain('machineDetailPage.isolation.outcome.fresh');
        expect.soft(copy.text).toContain('newSession.remoteWorkspaceWhere.outcomeCopyOnce');
        expect.soft(describeAgentPlaceRefusal(agent, resolveSessionTargetPlace({
            startsElsewhere: false, isolation: proposal, remoteWorkspace,
        }))).toBe('machineAgents.cannotRunInSandbox');

        const shared = await render({ remoteWorkspace, sharedMachine: { owner: 'Sam', machine: 'devbox' } });
        expect.soft(shared.text).toContain('newSession.remoteWorkspaceWhere.outcomeCopyOnce');
        expect.soft(shared.text).not.toContain('machineRequester.runsOn');

        const original = await render({ snapshot: stored, outcome: proposal, remoteWorkspace: inPlace });
        expect(original.text).toContain('newSession.remoteWorkspaceWhere.agentInWorkspaceOutcome');
        expect(original.text).not.toContain('machineDetailPage.isolation.outcome.fresh');
        expect(original.text).not.toContain('newSession.remoteWorkspaceWhere.outcomeCopyOnce');
        expect(resolveSessionTargetPlace({ startsElsewhere: false, isolation: proposal, remoteWorkspace: inPlace }))
            .toEqual({ kind: 'workspace', name: 'api-dev' });
    });

    it('keeps the existing copy revision, recorded origin, and unknown source history available to the outcome line', () => {
        const remoteWorkspace = {
            workspaceName: 'api-dev', controllerName: 'devbox', rootPath: '/home/dev/api', providerTitle: null,
            providerPluginId: null, isSsh: true, providerGlyph: 'hard-drives' as const,
            placement: 'copy' as const, agent: 'controller' as const, copyOptionId: 'copy_once' as const,
        };
        const retainedCopy = {
            folder: '/home/dev/.happier/workspaces/older', revision: '1'.repeat(40),
            localChangeCount: 1, observedAtMs: 2000, seededAtMs: 1000, comparison: 'unknown' as const,
            origin: { serverId: 'home', workspaceId: 'source', machineId: 'source-computer', rootPath: '/home/dev/api' },
        };
        const describe = (copy: typeof retainedCopy | (Omit<typeof retainedCopy, 'origin' | 'revision' | 'seededAtMs'>
            & { origin: null; revision: null; seededAtMs: null })) => describeSessionIsolationOutcome({
            machineName: 'devbox', snapshot: unset, remoteWorkspace, retainedCopyLookup: { kind: 'copy', retainedCopy: copy },
        });
        expect(describe(retainedCopy)).toMatchObject({ kind: 'remote', existingCopy: { fact: retainedCopy } });
        const unknown = { ...retainedCopy, origin: null, revision: null, seededAtMs: null };
        expect(describe(unknown)).toMatchObject({ kind: 'remote', existingCopy: { fact: unknown } });
    });

    it('says that a start goes on in an existing copy, and keeps its place while that is not known', async () => {
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const remoteWorkspace = {
            workspaceName: 'api-dev', controllerName: 'devbox', rootPath: '/home/dev/api', providerTitle: null,
            providerPluginId: null, isSsh: true, providerGlyph: 'hard-drives' as const,
            placement: 'copy' as const, agent: 'controller' as const, copyOptionId: 'copy_once' as const,
        };
        const found = (localChangeCount: number | null) => ({ kind: 'copy' as const, retainedCopy: {
            folder: '/home/dev/.happier/workspaces/8f3a', revision: null, localChangeCount, observedAtMs: 1,
            seededAtMs: null, origin: null, comparison: 'unknown' as const } });
        const outcomes: Array<string | null> = [];
        const row = async (input: Partial<SessionIsolationOutcomeInput>) => {
            const screen = await renderScreen(<SessionIsolationOutcomeLine serverId={null} outcome={describeSessionIsolationOutcome({
                machineName: 'devbox', snapshot: unset, remoteWorkspace, ...input })} />);
            const said = (testID: string) => screen.findByTestId(testID)?.findAllByType(Text as never)
                .filter(node => !node.props['aria-hidden']).map(node => String(node.props.children)).join(' ') ?? null;
            outcomes.push(said('session-isolation-outcome'));
            return { text: screen.findByTestId('session-isolation-outcome.existing-copy')?.findAllByType(Text as never).map(node => String(node.props.children)).join(' ') ?? null,
                held: screen.findByTestId('session-isolation-outcome.place-for-copy') !== null };
        };
        const counted = await row({ retainedCopyLookup: found(3) });
        expect(counted.text).toContain('projects.localChanges.filesNotCommitted');
        expect(counted.text).toContain('newSession.remoteWorkspaceWhere.existingCopyMayDiffer');
        expect(counted.text).not.toContain('8f3a');
        // The line above doesn't promise a fresh copy the start won't make.
        expect(outcomes.at(-1)).toBe('newSession.remoteWorkspaceWhere.outcomeExistingCopy');
        expect((await row({ retainedCopyLookup: found(null) })).text).not.toContain('filesNotCommitted');
        for (const kind of ['none', 'not_known'] as const) {
            expect(await row({ retainedCopyLookup: { kind } })).toEqual({ text: null, held: true });
            expect(outcomes.at(-1)).toBe('newSession.remoteWorkspaceWhere.outcomeCopyOnce');
        }
        // Nobody asked, a sandbox with its own copies, and a way that makes a new copy or keeps one in sync say nothing.
        const silent = { text: null, held: false };
        expect(await row({})).toEqual(silent);
        expect(await row({ retainedCopyLookup: found(3), snapshot: stored,
            outcome: proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined })).toEqual(silent);
        for (const copyOptionId of ['git_clone', 'keep_synced'] as const) {
            expect(await row({ retainedCopyLookup: found(3), remoteWorkspace: { ...remoteWorkspace, copyOptionId } })).toEqual(silent);
        }
        expect(await row({ retainedCopyLookup: found(3), offline: true })).toEqual(silent);
    });

    it('renders Coder and SSH default remote workspace outcomes and all four controller-copy mode consequences', async () => {
        const coderBase = {
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NLDW3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal' as const,
            placement: 'in_place' as const,
            agent: 'workspace' as const,
            copyOptionId: null,
        };
        const coderInPlace = await render({ remoteWorkspace: coderBase });
        expect(coderInPlace.text).toContain('newSession.remoteWorkspaceWhere.agentInWorkspaceOutcome');
        expect(coderInPlace.text).not.toContain('machineDetailPage.isolation.outcome.directly');
        expect(coderInPlace.link).toBeUndefined();

        const sshInPlace = await render({
            remoteWorkspace: {
                ...coderBase,
                workspaceName: 'gpu-box',
                providerTitle: null,
                providerPluginId: 'happier.machine.ssh',
                isSsh: true,
                providerGlyph: 'hard-drives' as const,
            },
        });
        expect(sshInPlace.text).toContain('newSession.remoteWorkspaceWhere.agentInWorkspaceOutcome');

        const copyOnce = await render({
            remoteWorkspace: { ...coderBase, placement: 'copy', copyOptionId: 'copy_once' },
        });
        expect(copyOnce.text).toContain('newSession.remoteWorkspaceWhere.outcomeCopyOnce');
        expect(copyOnce.text).not.toContain('machineDetailPage.isolation.outcome.directly');

        const gitClone = await render({
            remoteWorkspace: {
                ...coderBase, placement: 'copy', copyOptionId: 'git_clone',
                gitRepository: 'acme/api', gitBranch: 'main',
            },
        });
        expect(gitClone.text).toContain('newSession.remoteWorkspaceWhere.outcomeGitClone');

        const oneWay = await render({
            remoteWorkspace: { ...coderBase, placement: 'copy', copyOptionId: 'keep_synced' },
        });
        expect(oneWay.text).toContain('newSession.remoteWorkspaceWhere.outcomeOneWaySync');

        const twoWay = await render({
            remoteWorkspace: { ...coderBase, placement: 'copy', copyOptionId: 'keep_both_in_sync' },
        });
        expect(twoWay.text).toContain('newSession.remoteWorkspaceWhere.outcomeTwoWaySync');

        const offline = await render({
            remoteWorkspace: coderBase,
            offline: true,
        });
        expect(offline.text).toContain('machineDetailPage.isolation.outcome.offline');
    });

    it('gates useMachinePreset fetches and aligns resource_absent status reporting when remoteWorkspace is set', async () => {
        const homeId = 'srv_remote_ws_no_preset_fetch';
        const homes = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://remote-ws-outcome.test', serverIdentityId: homeId, accountId: 'owner' }],
            route: () => Response.json({ kind: 'not_found' }),
        });
        onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
        const serverId = homes.homes.home!.id;
        const { SessionIsolationOutcomeLine } = await import('./SessionIsolationOutcomeLine');
        const remoteWorkspace = {
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NLDW3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal' as const,
            placement: 'in_place' as const,
            agent: 'workspace' as const,
            copyOptionId: null,
        };
        const outcome = proposeMachineIsolationOutcome(stored, 'sessions') ?? undefined;
        await renderScreen(
            <SessionIsolationOutcomeLine
                serverId={serverId}
                outcome={describeSessionIsolationOutcome({ machineName: 'NLDW3-5-36-33', snapshot: stored, outcome,
                    placementPreset: { presetId: 'node-22' }, remoteWorkspace })}
            />,
        );
        expect(homes.requests.filter(request => request.path.startsWith('/v1/machines/presets/'))).toEqual([]);

        const absentPresence = {
            online: null,
            offline: { state: 'resource_absent' as const, word: 'Removed from Coder' },
        };
        expect(describeSessionIsolationOutcome({
            machineName: null,
            snapshot: { status: 'unavailable' },
            offline: false,
            managedPresence: absentPresence,
            remoteWorkspace,
        })).toEqual({ speaks: true, kind: 'absent', text: 'Removed from Coder', inRemoteWorkspace: true });
    });
});
