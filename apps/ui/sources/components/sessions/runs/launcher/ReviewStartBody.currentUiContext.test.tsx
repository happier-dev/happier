import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { readCurrentUiContextActionReader } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { Item } from '@/components/ui/lists/Item';
import { Switch } from '@/components/ui/forms/Switch';
import { ReviewStartOptions } from '@/components/reviews/start/ReviewStartOptions';
import { ReviewStartBranchBase } from '@/components/reviews/start/ReviewStartBranchBase';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { ReviewStartBody } from './ReviewStartBody';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { useExecutionRunLauncherDraft } from './useExecutionRunLauncherDraft';
import { ReviewEngineListItemSchema } from '@happier-dev/protocol/reviews/reviewEngines';
import { resolveReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

// The branch directory is supplied by the Machine RPC boundary.
vi.mock('@/sync/ops/scm/machineScm', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/scm/machineScm')>(),
    machineScmBranchList: async () => ({ success: true, branches: [
        { name: 'feature', type: 'local', isCurrent: true },
        { name: 'main', type: 'local', isCurrent: false },
        { name: 'release', type: 'local', isCurrent: false },
    ] }),
}));

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await home?.dispose();
    home = undefined;
    vi.unstubAllGlobals();
});

it('edits the mounted Review controls through semantic commands and the existing launcher draft', async () => {
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://review-draft-command.test', accountId: 'account-a' }],
        route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    let draftInput: Record<string, unknown> = {};
    const codexKey = 'agent:happier.agent.codex/codex';
    const engines = [
        { engineId: 'claude', label: 'Claude', enabled: true, structuredNarration: true },
        { engineId: 'codex', label: 'Codex', enabled: true, structuredNarration: true },
    ];
    function Draft({ disabled = false }: Readonly<{ disabled?: boolean }>) {
        const lifetime = useActiveServerAccountScopeLifetime();
        const draft = useExecutionRunLauncherDraft({ lifetime, sessionId: null, draftKey: 'review', actionId: 'review.start',
            createDefaultInput: () => ({ changeType: 'all', reviewers: [{ kind: 'engine', engineId: 'claude' }], then: 'report', outputs: [] }) });
        draftInput = draft.actionInput;
        const walkthrough = Array.isArray(draft.actionInput.outputs) && draft.actionInput.outputs.includes('walkthrough');
        const plan = resolveReviewWalkthroughPlan({ engines, reviewers: [{ kind: 'engine', engineId: 'claude' }],
            walkthrough, narratorEngineId: typeof draft.actionInput.narrator === 'object' && draft.actionInput.narrator !== null
                && 'engineId' in draft.actionInput.narrator && typeof draft.actionInput.narrator.engineId === 'string'
                ? draft.actionInput.narrator.engineId : null });
        const choices = [{
            backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            targetKey: 'agent:happier.agent.claude/claude', backendId: 'claude', agentId: 'claude', title: 'Claude', disabled: false,
            reviewInventoryItem: ReviewEngineListItemSchema.parse({ engineId: 'claude', label: 'Claude', enabled: true,
                capabilities: { structuredNarration: true, sessionTranscript: true } }),
        }, {
            backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            targetKey: codexKey, backendId: 'codex', agentId: 'codex', title: 'Codex', disabled: false,
        }] satisfies readonly ExecutionRunLauncherBackendChoice[];
        return <ReviewStartBody input={draft.actionInput} onChange={draft.setUserActionInput}
            source={{ enabled: true, busy: disabled, where: null, selectedIds: new Set(), sections: [{
                category: 'engine', section: { kind: 'static', id: 'engines', options: [
                    { id: 'agent:happier.agent.claude/claude', label: 'Claude', onSelect: () => {} },
                    { id: codexKey, label: 'Codex', onSelect: () => {} },
                ] },
            }] }} choices={choices}
            subject={{ options: ['committed', 'uncommitted'], branch: { head: 'feature', defaultBase: 'main',
                renderBase: (value, onChange) => <ReviewStartBranchBase head="feature" value={value}
                    onChange={onChange} sessionId={null} serverId={server.id} workspace={{ machineId: 'machine-a', cwd: '/repo' }}
                    disabled={disabled} /> } }}
            transcriptAvailable fixable walkthrough={walkthrough}
            narrator={{ plan, onSelect: engineId => draft.setUserActionInput(previous => ({ ...previous, narrator: { engineId } })) }}
            disabled={disabled} />;
    }
    function ForegroundMenu() {
        useCurrentUiContextLocalCommands([{
            key: 'launcher-test.menu', title: 'Foreground menu', description: 'launcher-test.menu', invoke: () => {},
        }], { foregroundOverlay: true });
        return null;
    }
    function Surface({ overlay = false, disabled = false }: Readonly<{ overlay?: boolean; disabled?: boolean }>) {
        return <><Draft disabled={disabled} />{overlay ? <ForegroundMenu /> : null}</>;
    }
    const screen = await renderMountedCurrentUiContext(<Surface />);
    const executor = createDefaultActionExecutor();
    const commands = () => readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands;
    const invoke = async (control: string, input?: PluginUiJsonValueV1) => {
        const command = commands().find(row => row.description?.startsWith(control));
        expect(command, control).toBeDefined();
        let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
        await act(async () => { result = await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
            commandId: command!.id, ...(input === undefined ? {} : { input }),
        }, { surface: 'agent' }); });
        return result;
    };

    expect(await invoke('review.start.comparison.subject', { value: 'captured' })).toMatchObject({ ok: false });
    expect(await invoke('review.start.comparison.subject', { value: 'branch' })).toMatchObject({ ok: true });
    expect(draftInput).toMatchObject({ changeType: 'committed', base: { kind: 'branch', baseBranch: 'main' } });
    await vi.waitFor(() => {
        const base = screen.tree.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'review-start-branch-base-select');
        expect(base?.props.items).toContainEqual(expect.objectContaining({ id: 'release' }));
    });
    expect(await invoke('review.start.comparison.base_branch', { value: 'feature' })).toMatchObject({ ok: false });
    expect(await invoke('review.start.comparison.base_branch', { value: 'release' })).toMatchObject({ ok: true });
    expect(draftInput.base).toEqual({ kind: 'branch', baseBranch: 'release' });

    const stepHeader = () => screen.findByTestId('review-start-step:0:header');
    expect(await invoke('review.start.step.0.expanded', { value: false })).toMatchObject({ ok: true });
    expect(stepHeader()?.props.accessibilityState).toEqual({ expanded: false });
    expect(await invoke('review.start.step.0.expanded', { value: true })).toMatchObject({ ok: true });
    expect(stepHeader()?.props.accessibilityState).toEqual({ expanded: true });
    const focus = () => screen.findByTestId('review-start-step:0:focus')!;
    act(() => { focus().props.onChangeText('F'); });
    expect(focus().props.value).toBe('F');
    act(() => { focus().props.onChangeText(focus().props.value + 'ocus QA 04'); });
    expect(await invoke('review.start.step.0.expanded', { value: false })).toMatchObject({ ok: true });
    expect(await invoke('review.start.step.0.expanded', { value: true })).toMatchObject({ ok: true });
    expect(focus().props.value).toBe('Focus QA 04');
    expect(await invoke('review.start.step.0.focus', { value: 'Check account isolation' })).toMatchObject({ ok: true });
    expect(screen.findByTestId('review-start-step:0:focus')?.props.value).toBe('Check account isolation');
    expect(await invoke('review.start.step.0.reviewer.0.transcript', { value: true })).toMatchObject({ ok: true });
    expect(screen.tree.findAllByType(Item).find(row => row.props.testID === 'review-start-step:0:transcript:0')!
        .findByType(Switch).props.value).toBe(true);
    await screen.update(<Surface overlay />);
    await vi.waitFor(() => expect(commands().some(row => row.description === 'launcher-test.menu')).toBe(true));
    await screen.update(<Surface />);
    expect(await invoke('review.start.steps.add')).toMatchObject({ ok: true });
    expect(await invoke('review.start.step.1.kind', { value: 'review' })).toMatchObject({ ok: true });
    expect(screen.tree.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'review-start-step:1:menu:list')!
        .props.items.find((item: { id: string }) => item.id === 'review').checked).toBe(true);
    expect(await invoke('review.start.step.1.who.activate', { id: codexKey })).toMatchObject({ ok: true });
    expect(screen.getTextContent()).toContain('Codex');
    expect(await invoke('review.start.step.0.who.activate', { id: codexKey })).toMatchObject({ ok: true });
    expect(commands().some(row => row.description?.startsWith('review.start.step.0.reviewer.1.transcript'))).toBe(false);
    expect(await invoke('review.start.step.0.who.activate', { id: codexKey })).toMatchObject({ ok: true });
    // The Who list is part of the sheet, which owns its own dismissal: the list offers no Close of its own.
    expect(commands().some(row => row.description?.startsWith('review.start.step.0.who.close'))).toBe(false);
    expect(await invoke('review.start.then', { value: 'fix' })).toMatchObject({ ok: true });
    expect(screen.tree.findAllByType(Item).find(row => row.props.testID === 'review-start-then:fix')!.props.accessibilityChecked).toBe(true);
    expect(await invoke('review.start.walkthrough', { value: true })).toMatchObject({ ok: true });
    expect(screen.tree.findAllByType(Item).find(row => row.props.testID === 'review-start-walkthrough')!
        .findByType(Switch).props.value).toBe(true);
    expect(await invoke('review.start.narrator', { engineId: 'codex' })).toMatchObject({ ok: true });
    expect(draftInput.narrator).toEqual({ engineId: 'codex' });
    expect(await invoke('review.start.narrator', { engineId: 'missing' })).toMatchObject({ ok: false });
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(draftInput.outputs).toEqual([]);
    expect(draftInput).toMatchObject({ then: 'fix', steps: [
        { kind: 'review', instructions: 'Check account isolation', reviewers: [{ includeSessionTranscript: true }] },
        { kind: 'review', instructions: '', reviewers: [{ kind: 'engine', engineId: 'codex' }] },
    ] });
    expect(await invoke('review.start.step.0.focus', { value: 42 })).toMatchObject({ ok: false });
    const stale = commands().find(row => row.description?.startsWith('review.start.step.1.kind'))!;
    expect(await invoke('review.start.step.1.remove')).toMatchObject({ ok: true });
    expect(screen.findByTestId('review-start-step:1:focus')).toBeNull();
    expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
        commandId: stale.id, input: { value: 'verify' },
    }, { surface: 'agent' })).toMatchObject({ ok: false });
    await screen.update(<Surface disabled />);
    expect(commands().some(row => row.description?.startsWith('review.start.'))).toBe(false);
    await screen.update(<Surface />);
    const roster = commands().find(row => row.description?.startsWith('review.start.step.0.who.activate'))!;
    expect(roster).toBeDefined();
    await screen.update(<></>);
    expect(await executor.execute(ACTION_ID_FAMILIES_V1.current_ui_context[1], {
        commandId: roster.id, input: { id: codexKey },
    }, { surface: 'agent' })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
});

it('offers an agent fixing and reviewing again only where the sheet offers it', async () => {
    home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://review-then-command.test', accountId: 'account-a' }],
        route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    const options = (improvable: boolean) => <ReviewStartOptions then="report" onThenChange={() => {}} improvable={improvable}
        walkthrough={false} onWalkthroughChange={null} />;
    const then = () => readCurrentUiContextActionReader({ surface: 'agent' })!.readCurrentUiContext()!.commands
        .find(row => row.description?.startsWith('review.start.then'))?.description;
    const screen = await renderMountedCurrentUiContext(options(true));
    expect(then()).toContain('"improve"');
    await screen.update(options(false));
    expect(then()).toContain('"fix"');
    expect(then()).not.toContain('improve');
});
