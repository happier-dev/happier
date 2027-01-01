import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
// Collect the real picker before the interaction timeout starts on a cold host.
import { WorkflowAddBlockMenu } from './WorkflowAddBlockMenu';
import { WorkflowEditorCanvas } from '../flow/WorkflowEditorCanvas';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { buildWorkflowDefinitionCandidate } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { createWorkflowEditorReadable } from './workflowEditorDraftStore';
import { storage } from '@/sync/domains/state/storageStore';
import { SelectionList } from '@/components/ui/selectionList';
import { SelectionListSearchHeader } from '@/components/ui/selectionList/SelectionListSearchHeader';
import { t } from '@/text';
import { TriggerPopover } from '../triggers/TriggerPopover';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useTriggerThenOptions } from '../triggers/useTriggerThenOptions';
import type { WorkflowDefinitionListResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

afterEach(async () => {
    standardCleanup();
    (await import('../library/workflowLibraryReads')).resetWorkflowLibraryReadsForTests();
});

const unavailableDefinition = {
    kind: 'workflow-definition.v1', definitionId: 'missing-title', metadata: null, revision: null,
    contentStatus: 'unavailable', contentUnavailableReason: 'invalid_header', stepCount: null, triggers: [], nextRunAt: null,
} satisfies WorkflowDefinitionListResultV1['definitions'][number];

async function serveDefinitions(serverUrl: string, definitions: WorkflowDefinitionListResultV1['definitions'], onList?: () => void) {
    const previous = storage.getState();
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const singleton = await loadSyncSingletonForTests();
    await runtime.upsertAndActivateServer({ serverUrl, scope: 'tab' });
    const boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'account-a', fixtureResponse: async (actionId) => {
        if (actionId !== 'workflow.definition.list') throw new Error(`Unexpected Action ${actionId}`);
        onList?.();
        return { ok: true, result: { definitions } satisfies WorkflowDefinitionListResultV1 };
    } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    expect(storage.getState().profileScope).toEqual({ serverId: boundary.serverId, accountId: 'account-a' });
    boundary.prime();
    return async () => {
        await boundary.dispose();
        singleton.dispose();
        await act(async () => { storage.setState(previous); });
    };
}

async function serveActionCatalog() {
    // The real Account-scoped discovery Action reads its admitted choices from
    // this Home's HTTP settings; the library can be empty for Action insertion.
    onTestFinished(await serveDefinitions('http://workflow-add-actions.test', []));
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// Ranking consumes visible copy, so raw-key translation mocks hide description matches.
vi.unmock('@/text');
// Recycler geometry depends on the browser's scroll host. Render its rows
// through the canonical boundary harness while preserving SelectionList logic.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});
// The portal cannot position against a real window in the host renderer. Keep
// the real SelectionList, catalog, query filtering and option activation below it.
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 480, maxWidth: 420, placement: 'bottom' }));

describe('workflow Add Action picker', () => {
    it('authors a Group and its first Always step from the canvas palette', async () => {
        const draftStore = createWorkflowEditorReadable(createWorkflowEditorDraft({ draftId: 'cleanup', blocks: [{
            kind: 'wait', id: 'check', document: { text: 'Check the release', references: [], attachments: [] },
        }] }));
        function Editor() {
            const draft = React.useSyncExternalStore(draftStore.subscribe, draftStore.get, draftStore.get);
            const definition = buildWorkflowDefinitionCandidate(draft);
            return <WorkflowEditorCanvas draftStore={draftStore} definition={definition} projection={projectWorkflowFlow(definition, {}, {}, { editableLists: true })}
                selectedBlockId={null} onSelectBlock={() => {}} onEditStep={() => {}} onChange={draftStore.set}
                triggers={null} result={null} runId={null} testIDPrefix="canvas" />;
        }
        const screen = await renderScreen(<Editor />);
        const addAt = async (slot: string, option: string) => {
            await screen.pressByTestIdAsync(slot);
            await screen.pressByTestIdAsync(`selection-list:add-root:option:${slot}-${option}`);
        };
        await addAt('canvas-slot-root-1', 'group');
        const group = draftStore.get().blocks[1];
        if (group?.kind !== 'group') throw new Error('Expected the new Group after Check the release');
        await addAt(`canvas-slot-${group.id}#always-0`, 'wait');
        expect(draftStore.get().blocks[1]).toMatchObject({ kind: 'group', always: [{ kind: 'wait' }] });
        await screen.unmount();
    });

    it('adds and moves steps into the intended lists on the stacked Canvas', async () => {
        const wait = (id: string) => ({ kind: 'wait' as const, id, document: { text: id, references: [], attachments: [] } });
        const draftStore = createWorkflowEditorReadable<WorkflowEditorDraft>({
            ...createWorkflowEditorDraft({ draftId: 'handlers', blocks: [wait('before'), wait('after')] }),
            onRunFailure: [wait('notify')],
            alwaysAtEnd: [wait('cleanup')],
        });
        const scope = { serverId: 'home-a', accountId: 'account-a' } as const;
        function Editor({ touchViewport = false }: { touchViewport?: boolean }) {
            const draft = React.useSyncExternalStore(draftStore.subscribe, draftStore.get, draftStore.get);
            const definition = buildWorkflowDefinitionCandidate(draft);
            return <WorkflowEditorCanvas draftStore={draftStore} definition={definition}
                projection={projectWorkflowFlow(definition, {}, {}, { editableLists: true })}
                selectedBlockId={null} onSelectBlock={() => {}} onEditStep={() => {}} onChange={draftStore.set}
                dragScope={scope} touchViewport={touchViewport} triggers={null} result={null} runId={null} testIDPrefix="canvas" />;
        }
        const dropSlot = 'canvas-slot-#alwaysAtEnd-1';
        const screen = await renderScreen(<Editor />, {
            createNodeMock: ({ props }) => {
                // The host renderer has no window geometry. Give the real drop wrapper a hit area.
                const child = props.children;
                return React.isValidElement<{ testID?: string }>(child) && child.props.testID === dropSlot
                    ? { getBoundingClientRect: () => ({ x: 40, y: 440, width: 22, height: 22 }) }
                    : null;
            },
        });
        const runtime = useEntityDragDropRuntime();
        const register = (blockId: string) => runtime.registerSource({
            id: blockId, scope, isCurrent: () => true,
            getItem: () => ({ kind: 'workflow-block', scope, draftId: 'handlers', blockId }),
        });
        const unregisterPointer = register('notify');
        onTestFinished(unregisterPointer);
        onTestFinished(() => screen.unmount());
        const map = screen.findHostByTestId('canvas')!;
        await act(async () => map.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 960 / 1.3, height: 900 } } }));
        expect(map.props.dataSet.layout).toBe('map');
        expect(screen.findHostByTestId('canvas-after-run')).not.toBeNull();

        const addWaitAt = async (slot: string) => {
            await screen.pressByTestIdAsync(slot);
            await screen.pressByTestIdAsync(`selection-list:add-root:option:${slot}-wait`);
        };
        const rootIds = () => draftStore.get().blocks.map(block => block.id);
        await addWaitAt('canvas-slot-root-1');
        const first = draftStore.get().blocks[1]!;
        expect(first.kind).toBe('wait');
        expect(rootIds()).toEqual(['before', first.id, 'after']);
        expect(draftStore.get().onRunFailure?.map(block => block.id)).toEqual(['notify']);

        await act(async () => {
            const carry = runtime.begin('notify', 'pointer');
            expect(carry).not.toBeNull();
            carry!.move({ x: 51, y: 451 });
            expect(runtime.getSnapshot().targetId?.startsWith(`${dropSlot}:`)).toBe(true);
            expect(await carry!.release()).toEqual({ status: 'applied' });
        });
        expect(draftStore.get().alwaysAtEnd?.map(block => block.id)).toEqual(['cleanup', 'notify']);
        expect(draftStore.get().onRunFailure ?? []).toEqual([]);

        await screen.update(<Editor touchViewport />);
        await addWaitAt('canvas-slot-root-2');
        const second = draftStore.get().blocks[2]!;
        expect(second.kind).toBe('wait');
        expect(rootIds()).toEqual(['before', first.id, second.id, 'after']);

        await screen.pressByTestIdAsync('canvas-node-notify-actions');
        const moveAction = 'canvas-node-notify-actions-move';
        await vi.waitFor(() => expect(screen.findHostByTestId(moveAction)).not.toBeNull());
        await screen.pressByTestIdAsync(moveAction);
        await vi.waitFor(() => expect(screen.findHostByTestId('canvas-move-cancel')).not.toBeNull());
        await screen.pressByTestIdAsync('canvas-slot-root-2');
        expect(rootIds()).toEqual(['before', first.id, 'notify', second.id, 'after']);
        expect(draftStore.get().alwaysAtEnd?.map(block => block.id)).toEqual(['cleanup']);
    });

    it.each([
        ['Notify', 'add-action:notifications.notify_me', { kind: 'action', actionId: 'notifications.notify_me' }],
        ['If', 'add-if', { kind: 'if' }],
        ['Repeat', 'add-loop', { kind: 'loop' }],
        ['Wait for you', 'add-wait', { kind: 'wait' }],
    ] as const)('ranks the %s title above description matches and inserts it on Enter', async (query, optionId, request) => {
        await serveActionCatalog();
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        const input = screen.findAll((node) => (node.type as unknown) === 'TextInput' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { input.props.onChangeText(query); });
        const { Item } = await import('@/components/ui/lists/Item');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAllByType(Item).find(node => node.props.testID === `selection-list:add-root:option:${optionId}`)).toBeDefined();
        });
        const rows = screen.findAllByType(Item).filter(node => node.props.testID?.startsWith('selection-list:add-root:option:'));
        expect(rows[0]?.props.testID).toBe(`selection-list:add-root:option:${optionId}`);
        expect(rows[0]?.props.focused).toBe(true);
        await act(async () => { screen.findByType(SelectionListSearchHeader).props.onKeyPress({ nativeEvent: { key: 'Enter' }, preventDefault() {} }); });
        expect(onAdd).toHaveBeenCalledWith(request);
    });
    // The Action presets (Run a command, Send a message, Another step ›) need an addressed Account's catalog,
    // which this host fixture does not serve since admitted discovery (3f6206db833); the session verb needs none.
    it('offers a one-step sentence verbs, not the editor\'s structure, and answers with the ordinary step request', async () => {
        const onAdd = vi.fn();
        const { Pressable } = await import('react-native');
        const screen = await renderScreen(<WorkflowAddBlockMenu purpose="verb" scopeLabel="Workflow" testID="add" onAdd={onAdd}
            renderTrigger={({ toggle }) => <Pressable testID="verb" onPress={toggle} />} />);
        await screen.pressByTestIdAsync('verb');
        expect(screen.findByTestId('selection-list:verb-root:option:add-if')).toBeNull();
        expect(screen.findByTestId('selection-list:verb-root:option:add-verb-another')).not.toBeNull();
        // DESIGN-ACCEPT-1 D11: without a readable catalog the Action verbs stay listed, unavailable, with the reason.
        const { Item } = await import('@/components/ui/lists/Item');
        for (const verb of ['command', 'message']) {
            const row = screen.findAllByType(Item).find(node => node.props.testID === `selection-list:verb-root:option:add-verb-${verb}`);
            expect(row?.props.disabled).toBe(true);
            expect(row?.props.subtitle).toEqual(expect.any(String));
        }
        await screen.pressByTestIdAsync('selection-list:verb-root:option:add-verb-command');
        expect(onAdd).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('selection-list:verb-root:option:add-verb-session');
        expect(onAdd).toHaveBeenCalledWith({ kind: 'step' });
    });
    it('opens the step palette on its first step, searching steps, Actions and workflows, with its keys named', async () => {
        // A fine pointer with no touch points is how the web platform reports a hardware keyboard.
        vi.stubGlobal('window', { ...(globalThis as { window?: object }).window, matchMedia: () => ({ matches: true }) });
        vi.stubGlobal('navigator', { ...(globalThis as { navigator?: object }).navigator, maxTouchPoints: 0 });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={vi.fn()} />);
        await screen.pressByTestIdAsync('add');
        expect(screen.findByType(SelectionListSearchHeader).props.placeholder).toBe(t('workflows.page.blocks.paletteSearch'));
        const { Item } = await import('@/components/ui/lists/Item');
        const active = screen.findAllByType(Item).filter(node => node.props.focused === true).map(node => node.props.testID);
        expect(active).toEqual(['selection-list:add-root:option:add-step']);
        const footer = screen.getTextContent();
        for (const hint of [t('commandPalette.hints.move'), t('workflows.page.blocks.insertHint'), t('commandPalette.hints.close')]) {
            expect(footer).toContain(hint);
        }
    });
    it('lists the eight kinds of the design in its order, then every further kind', async () => {
        await serveActionCatalog();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={vi.fn()} />);
        await screen.pressByTestIdAsync('add');
        const { Item } = await import('@/components/ui/lists/Item');
        const rows = () => screen.findAllByType(Item).filter(node => String(node.props.testID).startsWith('selection-list:add-root:option:add-'))
            .map(node => String(node.props.testID).slice('selection-list:add-root:option:add-'.length));
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(rows()).toEqual(['step', 'action', 'workflow', 'if', 'loop', 'parallel', 'group', 'wait',
                'code', 'check-first', 'webhook', 'command', 'finish']);
        });
    });
    it('keeps the Add viewport steady when opening a workflow submenu', async () => {
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={vi.fn()} />);
        await screen.pressByTestIdAsync('add');
        const viewportHeight = () => StyleSheet.flatten(screen.findByTestId('selection-list')!.props.style)?.height;
        expect(viewportHeight()).toBe(480);
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow');
        expect(viewportHeight()).toBe(480);
    });
    it('shows a workflow submenu purpose mark while preserving its insertion action', async () => {
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow');
        const review = screen.findByTestId('selection-list:add-workflow:option:add-workflow:builtin:review-and-converge')!;
        const { Icon } = await import('@/components/ui/icons/Icon');
        expect(review.findAllByType(Icon).map((node) => node.props.name)).toContain('shield-check');
        await screen.pressByTestIdAsync('selection-list:add-workflow:option:add-workflow:builtin:review-and-converge');
        expect(onAdd).toHaveBeenCalledWith({ kind: 'workflow', workflowRef: 'builtin:review-and-converge' });
        expect(screen.findAllByType(SelectionList)).toHaveLength(0);
    });
    it('finds Actions directly from the top-level search and visibly focuses its first match', async () => {
        await serveActionCatalog();
        const stringify = JSON.stringify;
        let catalogSerializations = 0;
        const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
            if (Array.isArray(value) && value.some(entry => entry?.id === 'notifications.notify_me' && typeof entry.title === 'string')) {
                catalogSerializations += 1;
            }
            return Reflect.apply(stringify, JSON, [value, ...args]);
        });
        onTestFinished(() => { stringifySpy.mockRestore(); });
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        const input = screen.findAll((node) => (node.type as unknown) === 'TextInput' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { input.props.onChangeText('Notify me'); });
        const { Item } = await import('@/components/ui/lists/Item');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAllByType(Item).find(node => node.props.testID === 'selection-list:add-root:option:add-action:notifications.notify_me')).toBeDefined();
        });
        const row = screen.findAllByType(Item).find(node => node.props.testID === 'selection-list:add-root:option:add-action:notifications.notify_me');
        expect(row).toBeDefined();
        expect(row?.props.focused).toBe(true);
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-action:notifications.notify_me');
        expect(onAdd).toHaveBeenCalledWith({ kind: 'action', actionId: 'notifications.notify_me' });
        expect(catalogSerializations).toBe(0);
    });
    it.each([
        ['add-root', 'add-command', undefined],
        ['verb-root', 'add-verb-command', 'verb'],
    ] as const)('lists a command once when the search in %s finds it', async (step, option, purpose) => {
        await serveActionCatalog();
        const { Pressable } = await import('react-native');
        const screen = await renderScreen(<WorkflowAddBlockMenu purpose={purpose} scopeLabel="Workflow" testID="add" onAdd={vi.fn()}
            renderTrigger={({ toggle }) => <Pressable testID="open" onPress={toggle} />} />);
        await screen.pressByTestIdAsync('open');
        const { Item } = await import('@/components/ui/lists/Item');
        const rows = () => screen.findAllByType(Item).map(node => String(node.props.testID)).filter(id => id.startsWith(`selection-list:${step}:option:`));
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAllByType(Item).find(node => node.props.testID === `selection-list:${step}:option:${option}` && !node.props.disabled)).toBeDefined();
        });
        const input = screen.findAll((node) => (node.type as unknown) === 'TextInput' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { input.props.onChangeText('Run a command'); });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(rows()[0]).toBe(`selection-list:${step}:option:${option}`);
        });
        expect(rows()).not.toContain(`selection-list:${step}:option:add-action:machines.command.run`);
    });
    it('offers a suite every workflow but itself', async () => {
        onTestFinished(await serveDefinitions('http://workflow-add-tests.test', ['checkout', 'nightly'].map(definitionId => ({ ...unavailableDefinition, definitionId }))));
        const { Pressable } = await import('react-native');
        const screen = await renderScreen(<WorkflowAddBlockMenu purpose="test" currentWorkflowRef="nightly" scopeLabel="Tests" testID="add" onAdd={vi.fn()}
            renderTrigger={({ toggle }) => <Pressable testID="open" onPress={toggle} />} />);
        await screen.pressByTestIdAsync('open');
        await vi.waitFor(() => expect(screen.findByTestId('selection-list:test-root:option:add-workflow:checkout')).not.toBeNull());
        expect(screen.findByTestId('selection-list:test-root:option:add-workflow:nightly')).toBeNull();
    });
    it('finds a built-in workflow by name from the top-level search and inserts it (DESIGN-9 N45)', async () => {
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        const input = screen.findAll((node) => (node.type as unknown) === 'TextInput' && typeof node.props.onChangeText === 'function')[0]!;
        await act(async () => { input.props.onChangeText(t('workflows.builtins.reviewAndConverge.title')); });
        const { Item } = await import('@/components/ui/lists/Item');
        await vi.waitFor(async () => {
            await act(async () => {});
            const rows = screen.findAllByType(Item).filter(node => node.props.testID?.startsWith('selection-list:add-root:option:'));
            expect(rows[0]?.props.testID).toBe('selection-list:add-root:option:add-workflow:builtin:review-and-converge');
        });
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow:builtin:review-and-converge');
        expect(onAdd).toHaveBeenCalledWith({ kind: 'workflow', workflowRef: 'builtin:review-and-converge' });
        expect(screen.findAllByType(SelectionList)).toHaveLength(0);
    });
    it.each([
        ['webhook', 'webhooks.call'],
        ['command', 'machines.command.run'],
    ] as const)('inserts the %s preset through the existing Action leaf', async (preset, actionId) => {
        await serveActionCatalog();
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId(`selection-list:add-root:option:add-${preset}`)).not.toBeNull();
        });
        await screen.pressByTestIdAsync(`selection-list:add-root:option:add-${preset}`);
        expect(onAdd).toHaveBeenCalledWith({ kind: 'action', actionId });
        expect(screen.findAllByType(SelectionList)).toHaveLength(0);
    });
    it('preserves unavailable reasons through trigger options and refuses picking that source', async () => {
        const dispose = await serveDefinitions('http://unavailable-trigger.test', [unavailableDefinition]);
        try {
            const hook = await renderHook(() => useTriggerThenOptions());
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(hook.getCurrent().workflowOptions.some(option => option.ref === 'missing-title')).toBe(true);
            });
            const options = hook.getCurrent().workflowOptions;
            const screen = await renderScreen(<TriggerPopover testID="trigger" anchorRef={React.createRef()}
                onRequestClose={() => {}} whenKinds={['turnEnds']} sessionId="session-1" onSubmit={vi.fn()}
                initial={{ when: { kind: 'turnEnds' }, then: { kind: 'runWorkflow', ref: null, inputs: {} }, enabled: true }}
                workflowOptions={options} />);
            const picker = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'trigger-workflow')!;
            expect(picker.props.items.find((item: { id: string }) => item.id === 'missing-title')).toMatchObject({
                disabled: true, subtitle: t('workflows.contentReasons.invalidHeader'),
            });
            await act(async () => { picker.props.onSelect('missing-title'); });
            expect(screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'trigger-workflow')!.props.selectedId).toBeNull();
        } finally { await dispose(); }
    });
    it('retries the workflow library without closing the picker or inserting anything', async () => {
        let attempts = 0;
        onTestFinished(await serveDefinitions('http://retry-add-workflow.test', [{
            kind: 'workflow-definition.v1', definitionId: 'readable', metadata: { title: 'Release rehearsal' },
            revision: { headerVersion: 1, bodyVersion: 1 }, contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
        }], () => { if (++attempts === 1) throw new Error('Temporary library outage'); }));
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow');

        const retry = await vi.waitFor(() => {
            const id = ['add-workflow-retry', 'selection-list:add-workflow:option:add-workflow-retry']
                .find(testID => screen.findByTestId(testID) !== null);
            expect(id).toBeDefined();
            return id!;
        });
        await screen.pressByTestIdAsync(retry);
        expect(onAdd).not.toHaveBeenCalled();
        expect(screen.findByType(SelectionListSearchHeader).props.placeholder).toBe(t('workflows.page.blocks.workflowSearch'));
        const choice = 'selection-list:add-workflow:option:add-workflow:readable';
        await vi.waitFor(() => expect(screen.findByTestId(choice)).not.toBeNull());
        await screen.pressByTestIdAsync(choice);
        expect(onAdd).toHaveBeenCalledExactlyOnceWith({ kind: 'workflow', workflowRef: 'readable' });
        expect(screen.findByTestId(choice)).toBeNull();
    });

    it('loads another workflow page without closing the picker and adds a workflow once', async () => {
        const { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } = await import('@happier-dev/protocol/actions/externalActionLimits');
        const pageTwoId = 'page-two-workflow';
        // The Action follows physical Artifact pages. Its public byte budget determines when the picker gets a continuation.
        const description = 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2);
        const definitions: WorkflowDefinitionListResultV1['definitions'] = [
            { kind: 'workflow-definition.v1', definitionId: 'page-one-workflow', metadata: { title: 'First rehearsal', description },
                revision: { headerVersion: 1, bodyVersion: 1 }, contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null },
            { kind: 'workflow-definition.v1', definitionId: pageTwoId, metadata: { title: 'Last rehearsal', description },
                revision: { headerVersion: 1, bodyVersion: 1 }, contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null },
        ];
        onTestFinished(await serveDefinitions('http://paginated-add-workflow.test', definitions));
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow');

        const more = await vi.waitFor(() => {
            const id = ['add-workflow-more', 'selection-list:add-workflow:option:add-workflow-more']
                .find(testID => screen.findByTestId(testID) !== null);
            expect(id).toBeDefined();
            return id!;
        });
        await screen.pressByTestIdAsync(more);
        expect(onAdd).not.toHaveBeenCalled();
        expect(screen.findByType(SelectionListSearchHeader).props.placeholder).toBe(t('workflows.page.blocks.workflowSearch'));
        await act(async () => screen.changeTextByTestId('selection-list:header:input', 'Last rehearsal'));
        const choice = 'selection-list:add-workflow:option:add-workflow:' + pageTwoId;
        await vi.waitFor(() => expect(screen.findByTestId(choice)).not.toBeNull());
        await screen.pressByTestIdAsync(choice);
        expect(onAdd).toHaveBeenCalledExactlyOnceWith({ kind: 'workflow', workflowRef: pageTwoId });
        expect(screen.findByTestId(choice)).toBeNull();
    });

    it('shows unavailable workflow sources with their reason and refuses inserting them', async () => {
        const listRequests = vi.fn();
        const dispose = await serveDefinitions('http://unavailable-add.test', [unavailableDefinition,
            { kind: 'workflow-definition.v1', definitionId: 'readable', metadata: { title: 'Readable recipe' }, revision: { headerVersion: 1, bodyVersion: 1 },
                contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null },
        ], listRequests);
        try {
            const { WorkflowAddBlockMenu } = await import('./WorkflowAddBlockMenu');
            const onAdd = vi.fn();
            const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
            expect(listRequests).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('add');
            // Keep the root open until its Action catalog has finished loading.
            await vi.waitFor(() => expect(screen.findByTestId('selection-list:add-root:option:add-command')).not.toBeNull());
            expect(listRequests).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('selection-list:add-root:option:add-workflow');
            await vi.waitFor(async () => {
                await act(async () => {});
                const root: React.ComponentProps<typeof SelectionList>['rootStep'] = screen.findByType(SelectionList).props.rootStep;
                const kinds = root.sections.find(section => section.kind === 'static' && section.id === 'kinds');
                if (kinds?.kind !== 'static') throw new Error('missing_step_kinds');
                const step = kinds.options.find(option => option.id === 'add-workflow')?.openStep;
                expect(step?.sections.some(section => section.kind === 'static' && section.id === 'library')).toBe(true);
            });
            expect(listRequests).toHaveBeenCalledTimes(1);
            const root: React.ComponentProps<typeof SelectionList>['rootStep'] = screen.findByType(SelectionList).props.rootStep;
            const kinds = root.sections.find(section => section.kind === 'static' && section.id === 'kinds');
            if (kinds?.kind !== 'static') throw new Error('missing_step_kinds');
            const workflowStep = kinds.options.find(option => option.id === 'add-workflow')!.openStep!;
            const section = workflowStep.sections.find(section => section.kind === 'static' && section.id === 'library');
            if (section?.kind !== 'static') throw new Error('missing_workflow_options');
            const unavailable = section.options.find(option => option.id === 'add-workflow:missing-title')!;
            expect(unavailable).toMatchObject({ disabled: true, subtitle: t('workflows.contentReasons.invalidHeader') });
            await act(async () => { unavailable.onSelect?.(); });
            expect(onAdd).not.toHaveBeenCalled();
            await act(async () => { section.options.find(option => option.id === 'add-workflow:readable')!.onSelect?.(); });
            expect(onAdd).toHaveBeenCalledWith({ kind: 'workflow', workflowRef: 'readable' });
        } finally { await dispose(); }
    });
    it.each([
        { query: 'Notify me', actionId: 'notifications.notify_me' },
        { query: 'Rename path', actionId: 'daemon.filesystem.rename' },
    ] as const)('inserts $query through the ordinary Workflow Action picker', async ({ query, actionId }) => {
        await serveActionCatalog();
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} onUseExample={vi.fn()} />);
        await screen.pressByTestIdAsync('add');
        expect(screen.findByTestId('selection-list:add-root:option:add-example') === null).toBe(true);
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-action');
        const optionId = `selection-list:add-action:option:add-action:${actionId}`;
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId(optionId)).toBeTruthy();
        });
        // The root's Action explanation may remain once; it is not every row's subtitle.
        expect(screen.getTextContent().split(t('workflows.page.blocks.menuActionSub')).length).toBeLessThanOrEqual(2);
        const inputs = screen.findAll((node) => (node.type as unknown) === 'TextInput' && typeof node.props.onChangeText === 'function');
        expect(inputs).toHaveLength(1);
        await act(async () => { inputs[0]!.props.onChangeText(query); });
        const options = screen.findAll((node) => typeof node.type === 'string'
            && typeof node.props.testID === 'string' && node.props.testID.startsWith('selection-list:add-action:option:'));
        expect(options.map((node) => node.props.testID)).toEqual([optionId]);
        await screen.pressByTestIdAsync(optionId);
        expect(onAdd).toHaveBeenCalledWith({ kind: 'action', actionId });
    });
    it('heads its Actions with the categories Settings › Actions uses', async () => {
        await serveActionCatalog();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={vi.fn()} />);
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-action');
        const { ACTION_SETTINGS_FAMILY_TITLE_KEYS, resolveActionSettingsPlacement } = await import('@/components/settings/actions/actionSettingsFamily');
        const heading = t(ACTION_SETTINGS_FAMILY_TITLE_KEYS[resolveActionSettingsPlacement('daemon.filesystem.rename').category]);
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.getTextContent()).toContain(heading);
        });
        // No heading groups the Home's own Actions under the app's name; a category's sentence may still say it.
        const { SelectionListSectionHeader } = await import('@/components/ui/selectionList/SelectionListSectionHeader');
        const headings = screen.findAllByType(SelectionListSectionHeader).map(node => node.props.title);
        expect(headings).toContain(heading);
        expect(headings).not.toContain(t('workflows.actionTitles.host'));
    });
    it('keeps a malformed Action discoverable, refuses inserting it without closing the menu, and marks it unavailable on selection', async () => {
        await serveActionCatalog();
        const onAdd = vi.fn();
        const screen = await renderScreen(<WorkflowAddBlockMenu scopeLabel="Workflow" testID="add" onAdd={onAdd} />);
        await screen.pressByTestIdAsync('add');
        await screen.pressByTestIdAsync('selection-list:add-root:option:add-action');
        const optionId = 'selection-list:add-action:option:add-action:notifications.notify_me';
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId(optionId)).toBeTruthy();
        });
        const schemaMod = await import('@happier-dev/protocol/actions/actionInputJsonSchema');
        const projectSpy = vi.spyOn(schemaMod, 'zodSchemaToJsonSchemaObject').mockImplementation(() => {
            throw new schemaMod.ActionJsonSchemaProjectionError('Broken workflow Action schema');
        });
        onTestFinished(() => { projectSpy.mockRestore(); });
        // Clicking the malformed Action hydrates only that Action's form, refuses insertion, keeps the menu open,
        // and updates the row in place to unavailable.
        await screen.pressByTestIdAsync(optionId);
        expect(projectSpy).toHaveBeenCalledTimes(1);
        expect(onAdd).not.toHaveBeenCalled();
        expect(screen.findAllByType(SelectionList)).toHaveLength(1);
        const { Item } = await import('@/components/ui/lists/Item');
        const row = screen.findAllByType(Item).find(node => node.props.testID === optionId);
        expect(row?.props.disabled).toBe(true);
        expect(row?.props.subtitle).toBe(t('workflows.page.blocks.actionUnavailable', { action: row?.props.title }));
    });
});
