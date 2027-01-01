/** @vitest-environment jsdom */
import { WorkflowDefinitionGetResultV1Schema, WorkflowDefinitionListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowBlock, WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The real chip, list, sheet, history and writer; only the platform adapters and the saved tests' Home are stood in for.
installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
        const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
        return vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
    },
    text: () => vi.importActual('@/text'),
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});
const { executeWorkflowAction } = vi.hoisted(() => ({ executeWorkflowAction: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => executeWorkflowAction,
}));

const { ModalProvider } = await import('@/modal/ModalProvider');
const { WorkflowSuiteSizes } = await import('./WorkflowSuiteSizes');
const { WorkflowRunInputs } = await import('../run/WorkflowRunComposer');
const { createWorkflowEditorReadable, useWorkflowEditorSelector } = await import('../editor/workflowEditorDraftStore');
const { useWorkflowEditorHistory } = await import('../editor/useWorkflowEditorHistory');
const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
const { buildWorkflowRunStartInputs, projectWorkflowRunInputFields } = await import('@/sync/domains/workflows/workflowAuthoring');
const { showAddTestToSuite } = await import('./AddTestToSuiteSheet');
const { readWorkflowSuiteBrowserSizes, setWorkflowSuiteBrowserSizes } = await import('@/sync/domains/workflows/workflowSuiteDraft');
type Draft = ReturnType<typeof createWorkflowEditorDraft>;

const CHECKOUT = '00000000-0000-4000-8000-000000000001';
const SEARCH = '00000000-0000-4000-8000-000000000002';
const OLD = '00000000-0000-4000-8000-000000000003';
const SEEN: WorkflowInputDefinition = { name: 'browser_size', valueType: 'json', required: false, default: { kind: 'preset', presetId: 'laptop' } };
const INPUTS: Readonly<Record<string, readonly WorkflowInputDefinition[]>> = { [CHECKOUT]: [SEEN], [SEARCH]: [SEEN], [OLD]: [] };
const test = (id: string, name: string, workflowRef: string): WorkflowBlock => ({ kind: 'workflow', id, name, workflowRef, input: {}, onFailure: { then: 'continue' } });
const suite = (...blocks: WorkflowBlock[]): Draft => ({ ...createWorkflowEditorDraft({ draftId: 'nightly', name: 'Nightly', blocks }), purpose: 'suite' });

let root: Root;
let container: HTMLElement;
beforeEach(() => {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}) });
    executeWorkflowAction.mockReset();
    executeWorkflowAction.mockImplementation(async (actionId: string, input: { definitionId: string }) => {
        if (actionId !== 'workflow.definition.get') return { ok: false, errorCode: 'not_found', error: actionId };
        return { ok: true, result: { definitionId: input.definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Test' },
            definition: createWorkflowDefinitionFixture({ inputs: [...INPUTS[input.definitionId]!] }), access: 'owner' } };
    });
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
});

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const shown = (id: string) => vi.waitFor(async () => {
    await act(async () => {});
    const element = find(id);
    expect(element, id).not.toBeNull();
    return element!;
});
const press = async (id: string) => { const element = await shown(id); await act(async () => { element.focus(); element.click(); }); };
const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
const type = async (id: string, text: string) => {
    const field = await shown(id) as HTMLInputElement;
    await act(async () => {
        field.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

/** The suite's chip over the editor's own history. */
async function open(draft: Draft) {
    const store = createWorkflowEditorReadable(draft);
    const held: { history?: ReturnType<typeof useWorkflowEditorHistory<Draft>> } = {};
    function Page() {
        const history = useWorkflowEditorHistory<Draft>('suite', store.set);
        held.history = history;
        return <WorkflowSuiteSizes draftStore={store} editable accountLifetime={null} project={undefined} testIDPrefix="page"
            onChange={(next, label) => { history.record(store.get(), next, label ?? 'Edit'); store.set(next); }} />;
    }
    await act(async () => root.render(<ModalProvider><Page /></ModalProvider>));
    return { store, history: () => held.history!.controls, names: () => readWorkflowSuiteBrowserSizes(store.get()).map((size) => size.name) };
}
const CHIP = 'page-suite-sizes';
const PHONE = `${CHIP}:412x839`;
const TABLET = `${CHIP}:712x1138`;

it('runs the suite at the sizes ticked in its chip, and gives the tests back unchanged once none is', async () => {
    const draft = suite(test('checkout', 'Checkout', CHECKOUT), test('search', 'Search', SEARCH));
    const { store, names, history } = await open(draft);
    expect((await shown(CHIP)).textContent).toContain('Each test at its own size');
    await press(CHIP);
    await press(TABLET);
    await settled(() => expect(names()).toEqual(['Tablet']));
    await press(PHONE);
    await settled(() => expect(names()).toEqual(['Phone', 'Tablet']));
    expect(find(CHIP)?.textContent).toContain('Phone, Tablet');
    expect(find(PHONE)?.getAttribute('aria-selected') ?? find(PHONE)?.getAttribute('aria-checked')).toBe('true');
    expect(history().undoLabel).toBe('Change browser sizes');
    await press(PHONE);
    await press(TABLET);
    await settled(() => expect(names()).toEqual([]));
    expect(store.get().blocks).toEqual(draft.blocks);
});

it('undoes a choice of sizes like every other edit of the page', async () => {
    const draft = suite(test('checkout', 'Checkout', CHECKOUT));
    const { store, names, history } = await open(draft);
    await press(CHIP);
    await press(PHONE);
    await settled(() => expect(names()).toEqual(['Phone']));
    await act(async () => history().undo());
    expect(store.get()).toEqual(draft);
    expect(find(CHIP)?.textContent).toContain('Each test at its own size');
});

it('names the test that can only run at its own size, and leaves the suite as it was', async () => {
    const draft = suite(test('checkout', 'Checkout', CHECKOUT), test('old', 'Old refund', OLD));
    const { store } = await open(draft);
    await press(CHIP);
    await press(PHONE);
    expect((await shown(`${CHIP}-refused`)).textContent).toContain('“Old refund” can only run at its own size');
    expect(store.get()).toEqual(draft);
});

it('takes a size by its two sides, and keeps it in the list', async () => {
    const { names } = await open(suite(test('checkout', 'Checkout', CHECKOUT)));
    await press(CHIP);
    await press(`${CHIP}:another`);
    await type(`${CHIP}-another-width`, '900');
    await type(`${CHIP}-another-height`, '70.5');
    expect((await shown(`${CHIP}-another-height.error`)).textContent).toContain('whole number');
    await type(`${CHIP}-another-height`, '700');
    await press(`${CHIP}-another-use`);
    await settled(() => expect(names()).toEqual(['900 × 700']));
    await press(CHIP);
    await shown(`${CHIP}:900x700`);
});

it('says why a test without a size can not join a suite that runs at chosen sizes', async () => {
    const SUITE = '00000000-0000-4000-8000-000000000009';
    const draft = setWorkflowSuiteBrowserSizes(suite(test('checkout', 'Checkout', CHECKOUT)), [{ name: 'Phone', width: 412, height: 839 }], INPUTS).draft;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    executeWorkflowAction.mockImplementation(async (actionId: string) => {
        if (actionId === 'workflow.definition.list') return { ok: true, result: WorkflowDefinitionListResultV1Schema.parse({ definitions: [{ kind: 'workflow-definition.v1',
            definitionId: SUITE, revision, metadata: { title: 'Nightly' }, purpose: 'suite', ownerAccountId: 'account-a', access: 'owner', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null }] }) };
        if (actionId === 'workflow.definition.get') return { ok: true, result: WorkflowDefinitionGetResultV1Schema.parse({ definitionId: SUITE, revision,
            metadata: { title: 'Nightly' }, access: 'owner', definition: createWorkflowDefinitionFixture({ purpose: 'suite', blocks: [...draft.blocks] }) }) };
        return { ok: false, errorCode: 'unexpected', error: actionId };
    });
    const lifetime = { scope: { serverId: 'server-1', accountId: 'account-a' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } satisfies ServerAccountScopeLifetime;
    await act(async () => root.render(<ModalProvider><div /></ModalProvider>));
    await act(async () => showAddTestToSuite({ lifetime, onOpen: () => {}, test: { workflowRef: OLD, name: 'Old refund', inputs: [] } }));
    await press(`workflow-add-to-suite:${SUITE}`);
    await settled(() => expect(document.body.textContent).toContain('This test can only run at its own size'));
    expect(document.body.textContent).toContain('Old refund');
    expect(executeWorkflowAction.mock.calls.map(([actionId]) => actionId)).not.toContain('workflow.definition.update');
});

it('starts one test at the size chosen for it, and at its own when nobody chose', async () => {
    const definition = createWorkflowDefinitionFixture({ inputs: [SEEN] });
    const values = createWorkflowEditorReadable<Readonly<Record<string, never>>>({});
    const onChangeValue = vi.fn((name: string, value: unknown) => {
        const { [name]: _old, ...rest } = values.get();
        values.set(value === undefined ? rest : { ...rest, [name]: value as never });
    });
    const fields = () => projectWorkflowRunInputFields({ inputs: definition.inputs, values: values.get() });
    function Form() {
        const current = useWorkflowEditorSelector(values, (value) => value);
        return <WorkflowRunInputs fields={fields()} values={current} rawTextValues={{}} onChangeText={() => {}} onChangeValue={onChangeValue} pending={false}
            machineId={null} serverId={null} prefix="run" />;
    }
    await act(async () => root.render(<ModalProvider><Form /></ModalProvider>));
    await vi.waitFor(async () => { await act(async () => {}); expect(container.textContent).toContain('Laptop'); });
    expect(container.textContent).toContain('Browser size');
    expect(container.textContent).not.toMatch(/browser_size|presetId|\{/u);
    expect(onChangeValue).not.toHaveBeenCalled();
    expect(buildWorkflowRunStartInputs(fields())).toEqual({ browser_size: SEEN.default });
    const trigger = [...container.querySelectorAll<HTMLElement>('[role="button"]')].find((element) => element.textContent?.includes('Laptop'))!;
    const row = async (name: string) => vi.waitFor(async () => {
        await act(async () => {});
        const found = [...document.querySelectorAll<HTMLElement>('[role="radio"],[role="option"],[role="menuitemradio"]')].find((element) => element.textContent?.startsWith(name));
        expect(found, name).toBeDefined();
        return found!;
    });
    await act(async () => trigger.click());
    const phone = await row('Phone');
    await act(async () => phone.click());
    expect(buildWorkflowRunStartInputs(fields())).toEqual({ browser_size: { kind: 'preset', presetId: 'phone' } });
});
