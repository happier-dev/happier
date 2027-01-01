import * as React from 'react';
import { vi, it, expect, beforeEach } from 'vitest';
import { act, createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { SessionServerStartDraftRecipeEditor } from '@/components/sessions/new/SessionServerStartDraftRecipeEditor';
import { storage } from '@/sync/domains/state/storageStore';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createSessionListQuerySourceHarness } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import * as candidateProjection from '@/components/discussions/discussionInviteCandidates';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ReviewStartBody } from './ReviewStartBody';
import { createReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import { ReviewStartInputSchema, reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ScmComparisonSourceSchema } from '@happier-dev/protocol/scm/comparison';
import { SelectionList, SelectionListTileFactButton } from '@/components/ui/selectionList';
import { getDefaultDynamicSectionCache } from '@/components/ui/selectionList/selectionListDynamicSectionCache';
import { t } from '@/text';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { resolveExecutionRunLauncherBackendChoices } from './resolveExecutionRunLauncherBackendChoices';
import { createSessionAccessFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { applyProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));

// The singleton seeds options (including control callbacks) across mounts; each test owns a fresh picker.
beforeEach(() => { getDefaultDynamicSectionCache().clear(); });

it('authors the selected Preset with the Review project placement', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        const profile = AIBackendProfileSchema.parse({ id: 'release-review', name: 'Release reviewer' });
        const crewStarter = AIBackendProfileSchema.parse({ id: 'release-crew', name: 'Release crew' });
        const publish = (saved: readonly (typeof profile)[], revision: number) => act(async () => applyProfileCatalogSnapshot(accountLifetime.scope, {
            status: 'ready', authority: 'active', source: 'destination', diagnostics: [], referenceGuardRevision: revision,
            records: saved.map(entry => ({ record: { v: 1 as const, id: entry.id, definition: { kind: 'legacy' as const, profile: entry },
                ...(entry === crewStarter ? { convertedSetup: { startsAs: { kind: 'crew' as const, crewId: 'release' } } } : {}),
                enabled: true, secretBindings: {}, promptStack: [], skillSeeds: [] }, revision })),
            controlRevision: revision, control: { revision, record: { v: 1, phase: 'active', sourceSettingsVersion: 0,
                migratedLogicalRevision: 1, inventory: saved.map(entry => ({ kind: 'account_row' as const, id: entry.id, revision })) } },
        }, true));
        await publish([profile, crewStarter], 1);
        const target = { machineId: 'review-machine', directory: '/projects/release' };
        let current: Record<string, unknown> = {};
        function Draft({ initial }: Readonly<{ initial: Record<string, unknown> }>) {
            const [input, onChange] = React.useState(initial);
            current = input;
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(),
                    where: { accountLifetime, target, machineName: 'Review Machine', testIDPrefix: 'review-start' } }}
                choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />;
        }
        const presetRow = 'start-as-row:preset:release-review';
        const showAll = 'second-opinion.reviewers-more';
        const screen = await renderScreen(<Draft initial={{ instructions: 'Inspect the release.', reviewers: [],
            steps: [{ kind: 'review', instructions: 'Inspect the release.', reviewers: [] }] }} />);
        await vi.waitFor(() => expect(screen.findByTestId(presetRow) ?? screen.findByTestId(showAll)).not.toBeNull());
        // Presets are their own kind in Who; one that starts a Crew cannot fill a single reviewer.
        await screen.pressByTestIdAsync('contextual-start-who-filter:preset');
        expect(screen.findByTestId('start-as-row:preset:release-crew')).toBeNull();
        await screen.pressByTestIdAsync(presetRow);
        expect(ReviewStartInputSchema.parse(current).reviewers).toEqual([{
            kind: 'agent', choice: { kind: 'preset', presetId: 'release-review', presetName: 'Release reviewer' },
            placement: { executionTarget: { serverId: accountLifetime.scope.serverId, machineId: target.machineId },
                directory: { kind: 'path', path: target.directory } },
        }]);
        // A one-off agent is set up on the same Machine and folder, not in a guessed one.
        await act(async () => storage.setState({ machineListByServerId: { [home]: [createMachineFixture({ id: 'other-machine', active: true, activeAt: Date.now() }),
            createMachineFixture({ id: target.machineId, active: true, activeAt: Date.now() })] } }));
        await vi.waitFor(() => expect(screen.findByTestId('contextual-start-add-agent')).not.toBeNull());
        await screen.pressByTestIdAsync('contextual-start-add-agent');
        await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
        expect(screen.findByType(SessionServerStartDraftRecipeEditor).props).toMatchObject({
            target: { machineId: target.machineId }, seed: { directory: target.directory } });
        await screen.pressByTestIdAsync('participant-recipe.cancel');
        const saved = ReviewStartInputSchema.parse(current);
        await screen.unmount();
        // The Preset is deleted before the draft reopens: the choice stays in sight and can be taken back.
        await publish([], 2);
        const reopened = await renderScreen(<Draft initial={saved} />);
        await vi.waitFor(() => expect(reopened.findByTestId(presetRow)).not.toBeNull());
        await reopened.pressByTestIdAsync(presetRow);
        expect(current.reviewers).toEqual([]);
        await reopened.unmount();
        await scope.unmount();
    } finally { resetProfileCatalogSnapshotsForTests(); await standardCleanup(); await boundary.dispose(); }
});

it('does not offer the Session whose work is reviewed among the first picks', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        const ids = ['authored', 'other-1', 'other-2', 'other-3', 'other-4', 'other-5', 'other-6'];
        boundary.setRows(home, ids);
        boundary.http.answer(home, '/v2/sessions/query', { body: { sessions: ids.map(id => {
            const session = createSessionFixture({ id, serverId: home, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
                metadata: { machineId: 'host', path: '/work', host: 'laptop', flavor: 'codex', summary: { text: `Display ${id}`, updatedAt: 1 } } });
            return { ...createPlainSessionWithDisplayRecordFixture({ id, metadata: session.metadata, metadataVersion: session.metadataVersion }),
                viewer: createSessionOwnerViewerFixture(session) };
        }), nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } });
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        const screen = await renderScreen(<ReviewStartBody input={{ reviewers: [] }} onChange={() => undefined} consumerSessionId="authored"
            source={{ enabled: true, sections: [], selectedIds: new Set(),
                where: { accountLifetime, target: null, machineName: null, testIDPrefix: 'review-start' } }}
            choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />);
        const offered = () => [...new Set(screen.root.findAll(node => String(node.props.testID ?? '').startsWith('second-opinion.reviewer:'))
            .map(node => String(node.props.testID).split(':')[1]))];
        await vi.waitFor(() => expect(offered().length).toBeGreaterThan(0));
        expect(offered()).toEqual(['other-1', 'other-2', 'other-3', 'other-4']);
        await screen.pressByTestIdAsync('second-opinion.reviewers-more');
        await vi.waitFor(() => expect(screen.findByTestId('second-opinion.reviewer:authored')).not.toBeNull());
        await screen.unmount();
        await scope.unmount();
    } finally { await standardCleanup(); await boundary.dispose(); }
});

it('shares participant discovery when another step opens while retaining that step selections', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    // Observe real corpus projection work; no implementation or result is replaced.
    const projections = vi.spyOn(candidateProjection, 'buildDiscussionInviteCandidates');
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        let current: Record<string, unknown> = {};
        function Draft() {
            const [input, onChange] = React.useState<Record<string, unknown>>({ steps: [
                { kind: 'review', instructions: 'First focus', reviewers: [] },
                { kind: 'verify', instructions: 'Second focus', reviewers: [
                    { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: false },
                ] },
            ] });
            current = input;
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(),
                    where: { accountLifetime, target: null, machineName: null, testIDPrefix: 'review-start' } }}
                choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />;
        }
        const screen = await renderScreen(<Draft />);
        expect(projections.mock.calls.length).toBeGreaterThan(0);
        const before = projections.mock.calls.length;
        await screen.pressByTestIdAsync('review-start-step:1:header');
        expect(projections.mock.calls.length - before).toBe(0);
        await vi.waitFor(() => expect(screen.findByTestId('review-start-required:account:alice')).not.toBeNull());
        await screen.pressByTestIdAsync('review-start-required:account:alice');
        expect(current.steps).toMatchObject([{ instructions: 'First focus', reviewers: [] },
            { instructions: 'Second focus', reviewers: [{ kind: 'person', required: true }] }]);
        await screen.unmount();
        await scope.unmount();
    } finally { projections.mockRestore(); await standardCleanup(); await boundary.dispose(); }
});

it('folds a later step to each reviewer kind mark, not only engines (lab start-rounds)', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        function Draft() {
            const [input, onChange] = React.useState<Record<string, unknown>>({ steps: [
                { kind: 'review', instructions: '', reviewers: [] },
                { kind: 'verify', instructions: '', reviewers: [
                    { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: false },
                ] },
            ] });
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(),
                    where: { accountLifetime, target: null, machineName: null, testIDPrefix: 'review-start' } }}
                choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />;
        }
        const screen = await renderScreen(<Draft />);
        await vi.waitFor(() => expect(screen.findByTestId('review-start-step-mark:account:alice')).not.toBeNull());
        await screen.unmount();
        await scope.unmount();
    } finally { await standardCleanup(); await boundary.dispose(); }
});

it('keeps another step quiet while its sibling Focus changes', async () => {
    const counter = createCommittedFiberRenderCounter();
    let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
    function Draft() {
        const [input, onChange] = React.useState<Record<string, unknown>>({ steps: [
            { kind: 'review', instructions: '', reviewers: [] },
            { kind: 'verify', instructions: 'Keep this focus', reviewers: [] },
        ] });
        const source = React.useMemo(() => ({ enabled: true, sections: [], selectedIds: new Set<string>(), where: null }), []);
        return <ReviewStartBody input={input} onChange={onChange} source={source}
            choices={runnerChoices} transcriptAvailable={false} walkthrough={false} disabled={false} />;
    }
    const screen = await renderScreen(<React.Profiler id="start" onRender={() => {
        if (readRoot) counter.onCommitRoot(readRoot());
    }}><Draft /></React.Profiler>);
    const stepComponent = screen.tree.root.findAll(node => node.props.index === 0 && node.props.step && node.props.renderWho)[0]!.type;
    readRoot = readTestRendererRoot(screen.tree.root);
    counter.start();
    await React.act(async () => screen.changeTextByTestId('review-start-step:0:focus', 'Changed focus'));
    expect(counter.read().rendersFor(stepComponent)).toBe(1);
    expect(screen.findHostByTestId('review-start-step:0:focus')?.props.value).toBe('Changed focus');
    await screen.unmount();
});

it('authors a required person without changing the other reviewers or step Focus', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        let current: Record<string, unknown> = {};
        function Draft() {
            const [input, onChange] = React.useState<Record<string, unknown>>({
                reviewers: [{ kind: 'engine', engineId: 'claude' },
                    { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: false }],
                steps: [{ kind: 'review', instructions: 'Check the changed code', reviewers: [
                    { kind: 'engine', engineId: 'claude' },
                    { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: false },
                ] }],
            });
            current = input;
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(),
                    where: { accountLifetime, target: null, machineName: null, testIDPrefix: 'review-start' } }}
                choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />;
        }
        const screen = await renderScreen(<Draft />);
        await vi.waitFor(() => expect(screen.findByTestId('review-start-required:account:alice')).not.toBeNull());
        await screen.pressByTestIdAsync('review-start-required:account:alice');
        expect(current.steps).toMatchObject([{ instructions: 'Check the changed code', reviewers: [
            { kind: 'engine', engineId: 'claude' }, { kind: 'person', required: true },
        ] }]);
        await vi.waitFor(() => expect(screen.findHostByTestId('review-start-required:account:alice')?.props['aria-checked']).toBe(true));
        await screen.pressByTestIdAsync('review-start-required:account:alice');
        await vi.waitFor(() => expect(screen.findHostByTestId('review-start-required:account:alice')?.props['aria-checked']).toBe(false));
        expect(current.reviewers).toMatchObject([{ kind: 'engine', engineId: 'claude' }, { kind: 'person', required: false }]);
        await screen.unmount();
        await scope.unmount();
    } finally { await standardCleanup(); await boundary.dispose(); }
});

const codexTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const claudeTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const runnerChoices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex', 'claude'], executionRunsBackends: {},
    reviewEngines: [
        { engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: true, capabilities: { structuredNarration: false } },
        { engineId: 'claude', value: 'agent:happier.agent.claude/claude', label: 'Claude', enabled: true, capabilities: { structuredNarration: false } },
        { engineId: 'roborev', label: 'roborev', enabled: true,
            capabilities: { structuredNarration: true }, runnerSelection: 'perMember', runnerAgents: [
                { agentTarget: codexTarget, providerProtocols: ['openai-responses'] },
                { agentTarget: claudeTarget, providerProtocols: ['anthropic'] },
            ] },
    ] });

it('names each panel member and its own runner and model in the Who summary', async () => {
    const reviewers = [
        { kind: 'engine', engineId: 'roborev', runnerAgentTarget: codexTarget },
        { kind: 'engine', engineId: 'roborev', runnerAgentTarget: claudeTarget,
            modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'review-model' } },
    ];
    const props: React.ComponentProps<typeof ReviewStartBody> = { input: { reviewers },
        onChange: () => undefined, source: { enabled: true, where: null, selectedIds: new Set(['roborev']),
        sections: [{ category: 'engine', section: { kind: 'static', id: 'engines', options: [
            { id: runnerChoices[2]!.targetKey, label: 'roborev', onSelect: () => undefined },
        ] } }] }, choices: runnerChoices, transcriptAvailable: false, walkthrough: false, disabled: false };
    const screen = await renderScreen(<ReviewStartBody {...props} />);
    const options = () => screen.findAllByType(SelectionList).find(node => node.props.testID === 'contextual-start-who')!
        .props.rootStep.sections.flatMap((section: { options?: readonly unknown[] }) => section.options ?? []);
    const expected = expect.arrayContaining([
        expect.objectContaining({ label: 'roborev 1', subtitle: `Codex · ${t('agentInput.model.useCliSettings')}` }),
        expect.objectContaining({ label: 'roborev 2', subtitle: 'Claude · review-model' }),
    ]);
    expect(options()).toEqual(expected);
    // The ready engine's native runner still has its catalog name without a standalone reviewer row.
    await screen.update(<ReviewStartBody {...props} choices={[runnerChoices[2]!]} />);
    expect(options()).toEqual(expected);
    const inheritedModel = { selection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null,
        modelId: 'session-model' }, label: 'Session model' };
    await screen.update(<ReviewStartBody {...props} inheritedModel={inheritedModel} />);
    expect(options()).toEqual(expect.arrayContaining([
        expect.objectContaining({ label: 'roborev 1', subtitle: 'Codex · Session model' }),
        expect.objectContaining({ label: 'roborev 2', subtitle: 'Claude · review-model' }),
    ]));
    await screen.update(<ReviewStartBody {...props} inheritedModel={{ ...inheritedModel,
        selection: { ...inheritedModel.selection, agentTargetKey: 'agent:happier.agent.claude/claude' } }} />);
    expect(options()).toEqual(expected);
    await screen.update(<ReviewStartBody {...props} inheritedModel={inheritedModel} input={{ reviewers: [
        { kind: 'engine', engineId: 'roborev', runnerAgentTarget: codexTarget, childSelection: 'agentDefault' },
        reviewers[1],
    ] }} />);
    expect(options()).toEqual(expected);
    await screen.unmount();
});

it('selects a newly checked engine on its Machine login', async () => {
    let input: Record<string, unknown> = { reviewers: [] };
    const screen = await renderScreen(<ReviewStartBody input={input} onChange={update => {
        input = typeof update === 'function' ? update(input) : update;
    }} source={{ enabled: true, where: null, selectedIds: new Set(),
        sections: [{ category: 'engine', section: { kind: 'static', id: 'engines', options: [
            { id: runnerChoices[2]!.targetKey, testID: 'select-panel', label: 'roborev', onSelect: () => undefined },
        ] } }] }} choices={runnerChoices} transcriptAvailable={false} walkthrough={false} disabled={false} />);
    await screen.pressByTestIdAsync('select-panel');
    expect(input.reviewers).toEqual([{ kind: 'engine', engineId: 'roborev', modelSelection: null, connectedServices: null }]);
    await screen.unmount();
});
it('removes one configured engine occurrence while retaining the other occurrence and person', async () => {
    const first = { kind: 'engine', engineId: 'claude', modelId: 'first-model' };
    const second = { kind: 'engine', engineId: 'claude', modelId: 'second-model' };
    const person = { kind: 'person', principal: { kind: 'account', accountId: 'alice' }, required: true };
    let input: Record<string, unknown> = { reviewers: [first, second, person] };
    const onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => {
        input = typeof update === 'function' ? update(input) : update;
    };
    const screen = await renderScreen(<ReviewStartBody input={input}
        onChange={onChange} source={{ enabled: true, where: null, selectedIds: new Set(['claude']),
            sections: [{ category: 'engine', section: { kind: 'static', id: 'engines', options: [
                { id: 'claude', label: 'Claude', onSelect: () => undefined },
            ] } }] }} choices={[{ targetKey: 'claude', backendId: 'claude', reviewEngineId: 'claude', agentId: 'claude',
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                title: 'Claude', disabled: false }]}
        transcriptAvailable={false} walkthrough={false} disabled={false} />);
    await screen.pressByTestIdAsync(`review-start-reviewer:${reviewReviewerIdForSelectionV1(1)}`);
    expect(input.reviewers).toEqual([first, person]);
    await screen.unmount();
});
it('authors a second step without replacing the first roster', async () => {
    let input: Record<string, unknown> = { reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => {
        input = typeof update === 'function' ? update(input) : update;
    };
    const screen = await renderScreen(<ReviewStartBody input={input}
        onChange={onChange} source={{ enabled: true, sections: [], selectedIds: new Set(), where: null }}
        choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />);
    await screen.pressByTestIdAsync('review-start-add-step');
    expect(input.steps).toEqual([
        { kind: 'review', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: '' },
        { kind: 'verify', reviewers: [], instructions: '' },
    ]);
    await screen.unmount();
});
it('shows the walkthrough decision supplied by the comparison owner', async () => {
    let input: Record<string, unknown> = { reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => {
        input = typeof update === 'function' ? update(input) : update;
    };
    const screen = await renderScreen(<ReviewStartBody {...{ walkthrough: true }}
        input={input}
        onChange={onChange} source={{ enabled: true, sections: [], selectedIds: new Set(), where: null }}
        choices={[]} transcriptAvailable={false} disabled={false} />);
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(input.outputs).toEqual([]);
    await screen.unmount();
});
/** What to review is one field: its press opens the areas, and a choice closes them. */
async function chooseSubject(screen: Awaited<ReturnType<typeof renderScreen>>, area: 'committed' | 'uncommitted' | 'branch') {
    await screen.pressByTestIdAsync('review-start-subject-field.trigger');
    const menu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-subject-field.menu')!;
    await vi.waitFor(() => expect(menu().props.open).toBe(true));
    await act(async () => menu().props.onSelect(area));
}
it('asks what to review first and records the chosen change area in the draft', async () => {
    let input: Record<string, unknown> = { changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => {
        input = typeof update === 'function' ? update(input) : update;
    };
    const screen = await renderScreen(<ReviewStartBody input={input}
        onChange={onChange} source={{ enabled: true, sections: [], selectedIds: new Set(), where: null }}
        subject={{ options: ['committed', 'uncommitted'] }}
        choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />);
    const order = screen.root.findAll(node => typeof node.props.testID === 'string'
        && ['review-start-subject', 'review-start-steps'].includes(node.props.testID) && typeof node.type === 'string')
        .map(node => node.props.testID);
    expect(order[0]).toBe('review-start-subject');
    await chooseSubject(screen, 'committed');
    expect(input.source).toEqual({ kind: 'workingTree', area: 'included' });
    await screen.unmount();
});
it('reviews the staged index when selected, then replaces its source when the person chooses pending or a branch', async () => {
    let input: Record<string, unknown> = { changeType: 'uncommitted', instructions: 'Review the staged QA fixture',
        sessionId: 'qa-p03-session', reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const props = () => ({ input,
        onChange: ((update) => { input = typeof update === 'function' ? update(input) : update; }) satisfies React.Dispatch<React.SetStateAction<Record<string, unknown>>>,
        source: { enabled: true, sections: [], selectedIds: new Set<string>(), where: null },
        subject: { options: ['committed', 'uncommitted'] as const,
            branch: { head: 'main', defaultBase: 'origin/main', renderBase: () => null } },
        choices: [], transcriptAvailable: false, walkthrough: false, disabled: false });
    const screen = await renderScreen(<ReviewStartBody {...props()} />);
    for (const next of ['uncommitted', 'branch'] as const) {
        await chooseSubject(screen, 'committed');
        const admitted = ReviewStartInputSchema.parse(input);
        expect(ScmComparisonSourceSchema.parse(admitted.source)).toEqual({ kind: 'workingTree', area: 'included' });
        expect(admitted.changeType).toBe('uncommitted');
        await screen.update(<ReviewStartBody {...props()} />);
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.subjectStaged'));
        await chooseSubject(screen, next);
        expect(input.source).toBeUndefined();
        expect(input.changeType).toBe(next === 'branch' ? 'committed' : next);
        await screen.update(<ReviewStartBody {...props()} />);
    }
    await screen.unmount();
});
// U8 R2 SB2: a branch is one of the things to review, compared with a base the person picks from the branch list.
it('reviews a branch against the base chosen beside it, and a change area drops that base', async () => {
    let input: Record<string, unknown> = { changeType: 'uncommitted', reviewers: [{ kind: 'engine', engineId: 'claude' }] };
    const onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => {
        input = typeof update === 'function' ? update(input) : update;
    };
    let chooseBase: ((branch: string) => void) | null = null;
    const props = () => ({ input, onChange, source: { enabled: true, sections: [], selectedIds: new Set<string>(), where: null },
        subject: { options: ['committed', 'uncommitted'] as const, branch: { head: 'fix/reconnect-backoff', defaultBase: 'main',
            renderBase: (base: string | null, change: (branch: string) => void) => { chooseBase = change; return null; } } },
        choices: [], transcriptAvailable: false, walkthrough: false, disabled: false });
    const screen = await renderScreen(<ReviewStartBody {...props()} />);
    await chooseSubject(screen, 'branch');
    expect(input).toMatchObject({ changeType: 'committed', base: { kind: 'branch', baseBranch: 'main' } });
    await screen.update(<ReviewStartBody {...props()} />);
    expect(chooseBase).not.toBeNull();
    chooseBase!('release/0.3');
    expect(input.base).toEqual({ kind: 'branch', baseBranch: 'release/0.3' });
    await chooseSubject(screen, 'uncommitted');
    expect(input).toMatchObject({ changeType: 'uncommitted', base: { kind: 'none' } });
    await screen.unmount();
});

it('says on a folded step that its reviewer’s own sign-in is missing until a connected account is chosen', async () => {
    const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['coderabbit'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'coderabbit', value: 'agent:happier.review.coderabbit/coderabbit', label: 'CodeRabbit', enabled: true,
            available: true, readiness: 'needsSignIn', capabilities: { structuredNarration: false } }] });
    const body = (reviewer: Record<string, unknown>) => <ReviewStartBody onChange={() => undefined}
        input={{ steps: [{ kind: 'review', instructions: '', reviewers: [] }, { kind: 'verify', instructions: '', reviewers: [reviewer] }] }}
        source={{ enabled: true, where: null, selectedIds: new Set(), sections: [] }}
        choices={choices} transcriptAvailable={false} walkthrough={false} disabled={false} />;
    const reviewer = { kind: 'engine', engineId: 'coderabbit' };
    const screen = await renderScreen(body(reviewer));
    expect(screen.getTextContent()).toContain(t('machineAgents.needsSignIn'));
    await screen.update(body({ ...reviewer, connectedServices: { v: 2, bindingsByServiceId: {
        'happier.review.coderabbit/coderabbit-account': { source: 'connected', selection: 'profile', profileId: 'work' } } } }));
    expect(screen.getTextContent()).not.toContain(t('machineAgents.needsSignIn'));
    await screen.unmount();
});

it('gives each tester its own browser sizes and names the app that runs for all of them', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        const tester = (target: typeof codexTarget | typeof claudeTarget) => ({ kind: 'model' as const, launch: { agentTarget: target,
            executionTarget: { serverId: home, machineId: 'machine' }, directory: { kind: 'path' as const, path: '/work/ledger' } } });
        let current: Record<string, unknown> = {};
        function Draft() {
            const [input, onChange] = React.useState<Record<string, unknown>>({ steps: [
                { ...createReviewTryItStep(), reviewers: [tester(codexTarget), tester(claudeTarget)] },
            ] });
            current = input;
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(), where: { accountLifetime,
                    target: { machineId: 'machine', directory: '/work/ledger' }, machineName: null, testIDPrefix: 'review-start' } }}
                tryIt={{ services: [{ url: 'http://localhost:5173/', name: 'ledger-web' }], onServicesChange: () => undefined }}
                choices={[]} transcriptAvailable walkthrough={false} disabled={false} />;
        }
        const screen = await renderScreen(<Draft />);
        // The names stand in their own ink, so the text comes in parts.
        expect(screen.getTextContent()).toMatch(/Try\s+ledger-web\s+on\s+localhost:5173\s*, with no sign\u2011in/);
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.tryIt.who'));
        const lines = () => screen.findAllByType(SelectionListTileFactButton).map(node => String(node.props.label));
        await vi.waitFor(() => expect(lines()).toHaveLength(2));
        // One short line: nothing stands between the model and the size, which a tile would cut off.
        const model = t('agentInput.model.useCliSettings');
        expect(lines()).toEqual([`${model} · Browser`, `${model} · Browser`]);
        await act(async () => { screen.findAllByType(SelectionListTileFactButton)[0]!.props.onPress(); });
        const sizes = () => screen.findAllByType(DropdownMenu).find(node => node.props.itemTrigger?.itemProps?.testID === 'review-start-tester:0:sizes')!;
        await vi.waitFor(() => expect(sizes()).toBeDefined());
        await act(async () => { sizes().props.onSelect('phone'); });
        await act(async () => { sizes().props.onSelect('laptop'); });
        expect(current.steps).toMatchObject([{ reviewers: [{ targetIds: ['phone'] }, { targetIds: ['laptop'] }],
            tryIt: { targets: [{ targetId: 'phone' }, { targetId: 'laptop' }] } }]);
        expect(lines()).toEqual([`${model} · Phone`, `${model} · Browser`]);
        // The setup that was open all the while gives this tester another folder: both testers keep their sizes.
        const setup = screen.findByType(SessionServerStartDraftRecipeEditor).props;
        await act(async () => { setup.onResolve({ ...tester(codexTarget).launch, directory: { kind: 'path', path: '/work/other' } }); });
        expect(current.steps).toMatchObject([{ reviewers: [
            { targetIds: ['phone'], launch: { directory: { path: '/work/other' } } }, { targetIds: ['laptop'] }] }]);
        expect(lines()).toEqual([`${model} · Phone`, `${model} · Browser`]);
        await screen.unmount();
        await scope.unmount();
    } finally { await standardCleanup(); await boundary.dispose(); }
});

it('gives a reviewer of an ordinary step another setup without changing the others', async () => {
    const boundary = await createSessionListQuerySourceHarness();
    try {
        const home = boundary.serverIds[1]!;
        const scope = await renderHook(() => useServerCredentialAccountScopeBindings([home]));
        await vi.waitFor(() => expect(scope.getCurrent().get(home)?.isCurrent()).toBe(true));
        const accountLifetime = scope.getCurrent().get(home)!;
        boundary.setRows(home, []);
        boundary.http.answer(home, '/v1/user/profiles', { body: { users: [] } });
        const launch = { agentTarget: codexTarget, executionTarget: { serverId: home, machineId: 'machine' },
            directory: { kind: 'path' as const, path: '/work/ledger' } };
        let current: Record<string, unknown> = {};
        function Draft() {
            const [input, onChange] = React.useState<Record<string, unknown>>({ steps: [{ kind: 'review', instructions: '', reviewers: [
                { kind: 'engine', engineId: 'claude' }, { kind: 'model', launch }] }] });
            current = input;
            return <ReviewStartBody input={input} onChange={onChange}
                source={{ enabled: true, sections: [], selectedIds: new Set(), where: { accountLifetime,
                    target: { machineId: 'machine', directory: '/work/ledger' }, machineName: null, testIDPrefix: 'review-start' } }}
                choices={[]} transcriptAvailable={false} walkthrough={false} disabled={false} />;
        }
        const screen = await renderScreen(<Draft />);
        await vi.waitFor(() => expect(screen.findAllByType(SelectionListTileFactButton)).toHaveLength(1));
        await act(async () => { screen.findAllByType(SelectionListTileFactButton)[0]!.props.onPress(); });
        await vi.waitFor(() => expect(screen.findAllByType(SessionServerStartDraftRecipeEditor)).toHaveLength(1));
        const setup = screen.findByType(SessionServerStartDraftRecipeEditor).props;
        await act(async () => { setup.onResolve({ ...launch, directory: { kind: 'path', path: '/work/other' } }); });
        expect(current.steps).toMatchObject([{ reviewers: [{ kind: 'engine', engineId: 'claude' },
            { kind: 'model', launch: { directory: { path: '/work/other' } } }] }]);
        await screen.unmount();
        await scope.unmount();
    } finally { await standardCleanup(); await boundary.dispose(); }
});
