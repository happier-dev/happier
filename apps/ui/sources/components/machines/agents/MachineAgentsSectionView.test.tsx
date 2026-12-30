import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderSettingsView } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { MachineAgentsSectionView } from './MachineAgentsSectionView';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import { MachineAgentInventoryItemSchema, buildMachineAgentInventoryKey } from '@happier-dev/protocol/capabilities';
import { FirstAgentSetupBlock } from './FirstAgentSetupBlock';
import { MachineAgentRow } from './MachineAgentRow';
import { Text } from '@/components/ui/text/Text';

installUiListsCommonModuleMocks();

describe('machine agent inventory recovery', () => {
    const definitions = ['first', 'second'].map(definitionId => projectMachineAgent({
        agentId: 'custom-acp', definitionId, title: definitionId, checking: false, stale: false, connectedServices: [], job: null,
        facts: MachineAgentInventoryItemSchema.parse({ agentId: 'custom-acp', definitionId, title: definitionId,
            installed: false, version: null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] }),
    }));

    it('opens only the selected configured definition row', async () => {
        const changed = vi.fn();
        const secondKey = buildMachineAgentInventoryKey(definitions[1]!);
        const screen = await renderSettingsView(<MachineAgentsSectionView testID="machine-agents"
            agents={definitions} status="ready" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => <Text>Setup</Text>}
            expandedAgentIds={new Set([secondKey])} onExpandedChange={changed} onAction={() => {}} onCheckAgain={() => {}} />);
        const rows = screen.findAllByType(MachineAgentRow);
        expect(rows.map(row => row.props.expanded)).toEqual([false, true]);
        rows[1]!.props.onExpandedChange(false);
        expect(changed).toHaveBeenCalledWith(secondKey, false);
    });

    it.each([[false, undefined, false], [false, 'machine', false], [false, 'member', true], [true, undefined, true]] as const)(
      'offers install by requester scope and preserves Manage (%s, %s)', async (canManage, executionScope, allowed) => {
        const base = definitions[0]!;
        const agent = { ...base, state: 'notInstalled' as const,
            install: executionScope ? { ...base.install, executionScope } : base.install };
        const screen = await renderSettingsView(<MachineAgentsSectionView testID="machine-agents"
            agents={[agent]} status="ready" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}}
            canManage={canManage} />);
        expect(screen.findByTestId(`machine-agents.${buildMachineAgentInventoryKey(agent)}.action.install`) !== null).toBe(allowed);
    });

    it('keeps the chosen first-agent definition after the inventory order changes', async () => {
        const props = { testID: 'first-agent', machineName: 'Workstation', phone: false, agents: definitions,
            renderMark: () => null, renderForm: (agent: typeof definitions[number]) => <Text testID="chosen-definition">{agent.definitionId}</Text>,
            onAllAgents: () => {}, onDismiss: () => {} };
        function FirstAgent({ agents }: { agents: typeof definitions }) {
            const [chosen, setChosen] = React.useState<typeof definitions[number] | null>(null);
            return <FirstAgentSetupBlock {...props} agents={agents} chosen={chosen} onChoose={setChosen} onBack={() => setChosen(null)} />;
        }
        const screen = await renderSettingsView(<FirstAgent agents={definitions} />);
        // Choose the second actual setup control, independent of its DOM/test identifier.
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { act } = await import('react-test-renderer');
        await act(async () => { screen.findAllByType(RoundButton)[1]!.props.onPress(); });
        expect(screen.findByTestId('chosen-definition')?.props.children).toBe('second');
        await screen.update(<FirstAgent agents={[...definitions].reverse()} />);
        expect(screen.findByTestId('chosen-definition')?.props.children).toBe('second');
    });

    it('opens the compact first-agent form and returns to the choices in the Home specimen', async () => {
        const { AgentSetupSpecimen } = await import('@/components/dev/agentSetup/AgentSetupSpecimen');
        const screen = await renderSettingsView(<AgentSetupSpecimen frame="H1p" />);
        const tile = 'agent-setup-specimen.first';
        try {
            await screen.pressByTestIdAsync(`${tile}.choice.gemini.setUp`);
            expect(screen.findByTestId(`${tile}.form`)).not.toBeNull();
            await screen.pressByTestIdAsync(`${tile}.back`);
            expect(screen.findByTestId(`${tile}.choice.gemini.setUp`)).not.toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    // Lab M2: an open row's head carries no action; its form has Show terminal and Cancel.
    it('leaves the open sign-in terminal to the form while the row is open, and offers it on the closed row', async () => {
        const codex = projectMachineAgent({ agentId: 'codex', title: 'Codex', checking: false, stale: false, connectedServices: [], job: null,
            facts: MachineAgentInventoryItemSchema.parse({ agentId: 'codex', title: 'Codex',
                installed: true, version: '1.0', latestVersion: '1.0', update: { supported: false, command: null },
                signIn: { status: 'signedOut', required: true, loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] }) });
        const key = buildMachineAgentInventoryKey(codex);
        const waiting = { phase: 'waiting' as const, terminalKey: 'terminal', authUrl: null, startedAtMs: 1, failure: null };
        for (const [open, offered] of [[false, true], [true, false]] as const) {
            const screen = await renderSettingsView(<MachineAgentsSectionView testID="machine-agents"
                agents={[codex]} status="ready" lastCheckedAt={1} machineName="Workstation"
                renderMark={() => null} sessionFor={() => waiting} renderForm={() => <Text>Setup</Text>}
                expandedAgentIds={new Set(open ? [key] : [])} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} />);
            expect(screen.findByTestId(`machine-agents.${key}.action.showTerminal`) !== null).toBe(offered);
        }
    });

    it('says an installed agent is being checked, not "Installed", while its first inventory read is loading (J25)', async () => {
        const { t } = await import('@/text');
        // The Machine published Codex as installed; this device has not read its sign-in yet.
        const codex = projectMachineAgent({ agentId: 'codex', title: 'Codex', installed: true, facts: null,
            checking: false, stale: false, connectedServices: [], job: null });
        const view = (status: 'loading' | 'ready') => <MachineAgentsSectionView testID="machine-agents"
            agents={[codex]} status={status} lastCheckedAt={null} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} />;
        const loading = await renderSettingsView(view('loading'));
        const statusId = `machine-agents.${buildMachineAgentInventoryKey(codex)}.status`;
        expect(loading.findByTestId(statusId)).not.toBeNull();
        expect(loading.getTextContent()).not.toContain(t('machineAgents.signInUnknown'));
        expect(loading.getTextContent()).toContain(t('machineAgents.checking'));
        // A settled read that still cannot tell its sign-in keeps the one known fact.
        const settled = await renderSettingsView(view('ready'));
        expect(settled.getTextContent()).toContain(t('machineAgents.signInUnknown'));
    });

    it('says once that the machine is offline: its agent rows keep only what they last reported', async () => {
        const { t } = await import('@/text');
        const offline = ['signedIn', 'signedOut', 'unknown'].map((status, index) => projectMachineAgent({
            agentId: `agent-${index}`, title: `Agent ${index}`, checking: false, stale: true, staleReason: 'offline',
            connectedServices: [], job: null,
            facts: MachineAgentInventoryItemSchema.parse({ agentId: `agent-${index}`, title: `Agent ${index}`,
                installed: true, version: '1.0', latestVersion: '1.0', update: { supported: false, command: null },
                signIn: { status, required: true, loginSupport: 'login_terminal' }, platform: { supported: true },
                install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] }),
        }));
        const screen = await renderSettingsView(<MachineAgentsSectionView testID="machine-agents"
            agents={offline} status="offline" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} />);
        const text = screen.getTextContent();
        expect(text).toContain(t('machineAgents.offlineNote', { machine: 'Workstation' }));
        expect(text).not.toContain(t('machineAgents.offlineSignedIn'));
        expect(text).not.toContain(t('machineAgents.offlineSignedOut'));
        expect(text).toContain(t('machineAgents.lastSeenSignedIn'));
        expect(text).toContain(t('machineAgents.lastSeenSignedOut'));
        // Installed, its sign-in never read (Grok, Kilo): its one known fact stands on the line, never an empty one (D6-8).
        expect(screen.findByTestId(`machine-agents.${buildMachineAgentInventoryKey(offline[2]!)}.status`)).not.toBeNull();
        expect(text).toContain(t('machineAgents.signInUnknown'));
    });

    it('hosts the section under a page that already says Agents without repeating the title', async () => {
        const { t } = await import('@/text');
        const render = (titled: boolean) => renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={definitions} status="ready" lastCheckedAt={1} machineName="Workstation" titled={titled}
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        const inline = (await render(true)).getTextContent();
        expect(inline).toContain(t('machineAgents.sectionTitle'));
        expect(inline).toContain(t('machineAgents.sectionDescription'));
        const hosted = (await render(false)).getTextContent();
        expect(hosted).not.toContain(t('machineAgents.sectionTitle'));
        expect(hosted).not.toContain(t('machineAgents.sectionDescription'));
    });

    it.each(['error', 'ready'] as const)('offers one retry for an empty %s inventory', async (status) => {
        const retry = vi.fn();
        const screen = await renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={[]} status={status} lastCheckedAt={null} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={retry} /></ListPresentationProvider>);
        const headerRetry = screen.findByTestId('machine-agents.checkAgain');
        expect(headerRetry !== null).toBe(status === 'ready');
        if (status === 'error') {
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const error = screen.findByType(SurfaceStateCard);
            error.props.action.onPress();
        } else {
            await screen.pressByTestIdAsync('machine-agents.checkAgain');
        }
        expect(retry).toHaveBeenCalledOnce();
    });

    it.each([
        ['checking', 'loading', true, 'machine-agents.loading'],
        ['unknown', 'error', false, 'machine-agents.error'],
        ['unknown', 'ready', false, 'machine-agents.error'],
        // A machine whose presence reads online but whose check never ran stays idle: that is a state to say, not a blank section.
        ['unknown', 'idle', false, 'machine-agents.error'],
    ] as const)('does not claim no agent is installed from descriptor-only rows that are %s (status %s)', async (_state, status, checking, expected) => {
        const descriptors = ['first', 'second'].map(definitionId => projectMachineAgent({
            agentId: 'custom-acp', definitionId, title: definitionId, checking, stale: false, connectedServices: [], job: null, facts: null }));
        const screen = await renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={descriptors} status={status} lastCheckedAt={null} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        expect(screen.findByTestId('machine-agents.empty')).toBeNull();
        expect(screen.findByTestId(expected)).not.toBeNull();
        // Unresolved rows are not yet "to add": an installed agent would jump groups once its check lands (UIR5).
        for (const agent of descriptors) expect(screen.findByTestId(`machine-agents.${buildMachineAgentInventoryKey(agent)}`)).toBeNull();
        // One cause, one affordance: the line (or its Check again) owns the state, not a second spinner in the header.
        expect(screen.findByTestId('machine-agents.checkAgain')).toBeNull();
    });

    it('says a cold offline inventory is unavailable, with its one Check again, instead of a stale line over nothing', async () => {
        const retry = vi.fn();
        const screen = await renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={[]} status="offline" lastCheckedAt={null} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={retry} /></ListPresentationProvider>);
        // Nothing was ever reported, so no "this is what it last reported" line sits over an empty body (live, UI-ACCEPT-1107).
        const offline = screen.tree.findAll(node => node.props.testID === 'machine-agents.offline' && node.props.kind !== undefined)[0];
        expect(offline?.props.kind).toBe('unavailable');
        expect(screen.findByTestId('machine-agents.empty')).toBeNull();
        expect(screen.findByTestId('machine-agents.loading')).toBeNull();
        // An offline inventory is recoverable from the section: the one Check again, on the line that says it.
        expect(screen.findByTestId('machine-agents.checkAgain')).toBeNull();
        offline?.props.action.onPress();
        expect(retry).toHaveBeenCalledOnce();
    });

    it('says no agent is installed only once the check finished and every agent resolved to not installed', async () => {
        const screen = await renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={definitions} status="ready" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        expect(screen.findByTestId('machine-agents.empty')).not.toBeNull();
    });

    it('lets installed rows that are being checked say so themselves: no second loader in the section head (R3-17, D5-8)', async () => {
        const checking = definitions.map(agent => ({ ...agent, installed: true, state: 'checking' as const }));
        const render = (agents: typeof definitions) => renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView
            testID="machine-agents" agents={agents} status="loading" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        const screen = await render(checking);
        expect(screen.findAllByType(MachineAgentRow)).toHaveLength(2);
        expect(screen.findByTestId('machine-agents.checkAgain')).toBeNull();
        // A refresh over settled rows has no row that says it, so the head's Check again carries the one spinner.
        const settled = await render(checking.map(agent => ({ ...agent, state: 'ready' as const })));
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        expect(settled.findAllByType(RoundButton).find(button => button.props.testID === 'machine-agents.checkAgain')?.props.loading).toBe(true);
    });

    it('keeps the last installed row alongside the offline line', async () => {
        const held = { ...definitions[0]!, installed: true, state: 'ready' as const, stale: true };
        const screen = await renderSettingsView(<ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={[held]} status="offline" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        expect(screen.findByTestId('machine-agents.offline')).not.toBeNull();
        expect(screen.findByTestId('machine-agents.empty')).toBeNull();
        expect(screen.findByTestId('machine-agents.checkAgain')).not.toBeNull();
        expect(screen.findAllByType(MachineAgentRow).map(row => row.props.agent)).toEqual([held]);
    });

    it('counts an installed agent in open setup and keeps its row visible when the machine goes offline', async () => {
        const justInstalled = { ...definitions[0]!, installed: true, state: 'needsSignIn' as const, version: '0.162.1',
            job: { jobId: 'j', intent: 'install' as const, startedAtMs: 0, logLine: null, steps: [], outcome: { kind: 'succeeded' as const, version: '0.162.1' } } };
        const count = vi.fn();
        const view = (agent: typeof definitions[number], open: boolean, status: 'ready' | 'offline' = 'ready') => (
            <ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={[definitions[1]!, agent]} status={status} lastCheckedAt={1} machineName="Workstation" onInstalledCountChange={count}
            renderMark={() => null} sessionFor={() => null} renderForm={() => null}
            expandedAgentIds={new Set(open ? [buildMachineAgentInventoryKey(agent)] : [])} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} /></ListPresentationProvider>);
        const screen = await renderSettingsView(view(definitions[0]!, true));
        const rows = () => screen.findAllByType(MachineAgentRow).map(row => row.props.agent);
        // The row keeps the place its setup form opened in, also while its sign-in can't be read.
        for (const state of ['needsSignIn', 'unknown'] as const) {
            await screen.update(view({ ...justInstalled, state }, true));
            expect(screen.findByTestId('machine-agents.empty')).toBeNull();
            expect(rows()).toEqual([definitions[1], { ...justInstalled, state }]);
            expect.soft(count).toHaveBeenLastCalledWith(1);
        }
        const retained = { ...justInstalled, stale: true, staleReason: 'offline' as const };
        await screen.update(view(retained, true, 'offline'));
        expect.soft(rows()).toEqual([retained]);
        expect.soft(count).toHaveBeenLastCalledWith(1);
        // Nor does an open setup disappear while the computer is asked again before the install.
        const again = { ...definitions[0]!, state: 'checking' as const };
        await screen.update(view(again, true));
        expect(rows()).toEqual([definitions[1], again]);
        // Closed, it is an installed agent, and opening it again later leaves it there although its install job is still known.
        for (const open of [false, true]) {
            await screen.update(view({ ...justInstalled, state: 'unknown' }, open));
            expect(rows()).toEqual([{ ...justInstalled, state: 'unknown' }]);
        }
    });
    it('keeps what could be added behind the section head action once an agent is installed, and finds agents by name', async () => {
        const installed = { ...definitions[0]!, installed: true, state: 'ready' as const, version: '1.0.0' };
        const view = (query?: string) => <ListPresentationProvider value="page"><MachineAgentsSectionView testID="machine-agents"
            agents={[installed, definitions[1]!]} status="ready" lastCheckedAt={1} machineName="Workstation"
            renderMark={() => null} sessionFor={() => null} renderForm={() => null} canManage
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}}
            {...(query === undefined ? {} : { query })} /></ListPresentationProvider>;
        const screen = await renderSettingsView(view());
        expect(screen.findAllByType(MachineAgentRow).map(row => row.props.agent)).toEqual([installed]);
        await screen.pressByTestIdAsync('machine-agents.add');
        expect(screen.findAllByType(MachineAgentRow).map(row => row.props.agent)).toEqual([installed, definitions[1]]);
        await screen.update(view('SEC'));
        expect(screen.findAllByType(MachineAgentRow).map(row => row.props.agent)).toEqual([definitions[1]]);
        await screen.update(view('nothing'));
        expect(screen.findAllByType(MachineAgentRow)).toEqual([]);
    });
});
