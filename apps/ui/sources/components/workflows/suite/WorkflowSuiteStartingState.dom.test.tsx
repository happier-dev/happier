/** @vitest-environment jsdom */
import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowActionLeafV1, WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The real sheets, menus and draft; only the native and platform adapters are stood in for.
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

const { ModalProvider } = await import('@/modal/ModalProvider');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { SuiteStartingStateSection } = await import('./WorkflowSuiteStartingState');
const { createWorkflowEditorReadable } = await import('../editor/workflowEditorDraftStore');
const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
const { readSuiteStartingState } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
type Draft = ReturnType<typeof createWorkflowEditorDraft>;
type Sources = NonNullable<React.ComponentProps<typeof SuiteStartingStateSection>['sources']>;

type Binding = WorkflowActionLeafV1['input'][string];
const literal = (value: Extract<Binding, { kind: 'literal' }>['value']): Binding => ({ kind: 'literal', value });
const workspace = literal({ serverId: 'home', workspaceId: 'shop', machineId: 'mac', rootPath: '/work/shop' });
const test: WorkflowBlock = { kind: 'workflow', id: 'checkout', name: 'Checkout', workflowRef: '00000000-0000-4000-8000-000000000001', input: {}, onFailure: { then: 'continue' } };
const browser: WorkflowBlock = { kind: 'action', id: 'open', name: 'Open the shop', actionId: 'browser.view.open', input: {
    kind: literal('openView'), platform: literal('web'), viewId: literal('shop'), browserSessionId: literal('shop-run'), commandId: literal('open'),
    target: literal({ kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' }), engineOverride: literal('managed'),
} };
const MAPS: BrowserRequestServiceV1 = { id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'answers', recordingFile: '.happier/recordings/maps.har' };
const outside = (services: readonly BrowserRequestServiceV1[]): WorkflowBlock => ({ kind: 'action', id: 'outside', actionId: 'browser.requestRules.set',
    input: { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: services.map(service => ({ ...service })) } as Extract<Binding, { kind: 'literal' }>['value']) } });
const suite = (...blocks: WorkflowBlock[]): Draft => ({ ...createWorkflowEditorDraft({ draftId: 'nightly', name: 'Nightly', blocks }), purpose: 'suite' });
const setup = (...body: WorkflowBlock[]): WorkflowBlock => ({ kind: 'group', purpose: 'setup', id: 'setup', body });

const sources = (over: Partial<Sources> = {}): Sources => ({
    context: { workspace }, directory: '~/work/shop', machineName: 'MacBook Pro', accountLifetime: undefined,
    readScripts: async () => [{ name: 'db:reset', command: 'pnpm db:reset', source: 'package.json' }, { name: 'uploads:clear', command: null, source: null }],
    readServices: async () => [],
    readSignIns: async () => [{ profileId: 'accountant', name: 'Accountant' }, { profileId: 'viewer', name: 'Viewer' }],
    readDatabases: async () => [],
    readFile: async () => JSON.stringify({ log: { entries: [
        { request: { method: 'GET', url: 'https://maps.example/tile?key=REDACTED' }, response: { status: 200, content: { size: 2048 } } },
        { request: { method: 'GET', url: 'https://other.example/not-this' }, response: { status: 200, content: { size: 1 } } },
    ] } }),
    writeTestData: async () => true,
    ...over,
});

let root: Root;
let container: HTMLElement;
beforeEach(() => {
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}) });
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
});

async function open(draft: Draft, over: Partial<React.ComponentProps<typeof SuiteStartingStateSection>> = {}) {
    const store = createWorkflowEditorReadable(draft);
    await act(async () => root.render(
        <ModalProvider>
            <ListPresentationProvider value="page" pageInsets="contained">
                <SuiteStartingStateSection key={Math.random()} draftStore={store} onChange={next => store.set(next)} editable sources={sources()} testIDPrefix="start" {...over} />
            </ListPresentationProvider>
        </ModalProvider>,
    ));
    return store;
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const shown = (id: string) => vi.waitFor(async () => {
    await act(async () => {});
    const element = find(id);
    expect(element, id).not.toBeNull();
    return element!;
});
const gone = (id: string) => vi.waitFor(async () => { await act(async () => {}); expect(find(id), id).toBeNull(); });
const press = async (id: string) => { const element = await shown(id); await act(async () => { element.focus(); element.click(); }); };
const key = (name: string) => act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
const option = (id: string) => shown(`dropdown-option-${id}`);
const choose = async (id: string) => { const row = await option(id); await act(async () => row.click()); };
const type = async (id: string, text: string) => {
    const field = await shown(id) as HTMLInputElement;
    await act(async () => {
        field.focus();
        const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
/** Saves the suite as its file and opens that file again. */
async function reopen(draft: Draft): Promise<Draft> {
    const checked = validateWorkflowEditorDraft(draft);
    if (!checked.valid || !checked.normalizedDefinition) throw new Error(JSON.stringify(checked.issues));
    const parsed = await parseWorkflowDocumentYamlIngressV1(await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1, title: draft.name, definition: checked.normalizedDefinition }));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return buildWorkflowEditorDraftFromDefinition({ draftId: 'again', name: draft.name, definition: parsed.document.definition });
}

it('takes a project script as the test data and shows it again after the suite is reopened', async () => {
    const store = await open(suite(test));
    expect(find('start-line:data')).toBeNull();
    await press('start-add');
    await choose('data');
    await choose('script');
    expect((await shown('start-script')).textContent).toContain('Runs before each test');
    await press('start-script-pick:db:reset');
    await gone('start-script');
    expect(find('start-data')?.textContent).toContain('db:reset');

    const saved = await reopen(store.get());
    expect(readSuiteStartingState(saved).data).toEqual({ kind: 'script', when: 'each', script: 'db:reset' });
    await open(saved);
    expect((await shown('start-data')).textContent).toContain('db:reset');
    await press('start-data');
    await choose('app');
    await gone('start-line:data');
});

it('gives every run a database of its own, with only the schema unless the person asks for the real rows', async () => {
    const app: WorkflowBlock = { kind: 'action', id: 'shop-web', name: 'shop-web', actionId: 'localServices.launcher.start',
        input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } };
    const link = { environmentId: 'qa', targetLinkId: 'shop-db' };
    const opened: string[] = [];
    const store = await open(suite(setup(app), test), { sources: sources({ readDatabases: async () => [{ ...link, name: 'shop-db', platform: 'Neon' }] }), onOpenStep: id => { opened.push(id); } });
    const choice = () => readSuiteStartingState(store.get()).data;
    await press('start-add');
    await choose('data');
    await choose('branch');
    expect((await shown('start-branch-database')).textContent).toContain('shop-db');
    expect(find('start-branch-privacy')).toBeNull();
    await press('start-branch-use');
    await gone('start-branch-use');
    expect(choice()).toMatchObject({ kind: 'branch', link: { ...link, copy: 'schema' }, scripts: [] });
    // The step that starts the app stays in sight; its menu opens it and says why it stands still.
    await press('start-step-shop-web-menu');
    await option('open');
    expect(document.body.textContent).toContain('Starts the app on the fresh branch');
    expect(find('dropdown-option-remove')).toBeNull();
    expect(find('dropdown-option-afterAll')).toBeNull();
    await choose('open');
    expect(opened).toEqual(['shop-web']);

    await press('start-data');
    await choose('branch');
    await press('start-branch-fill:data');
    await shown('start-branch-privacy');
    await press('start-branch-use');
    await gone('start-branch-use');
    expect(readSuiteStartingState(await reopen(store.get())).data).toMatchObject({ kind: 'branch', link: { ...link, copy: 'data' } });
    await open(await reopen(store.get()));
    await shown('start-step-shop-web');
    await press('start-data');
    await choose('app');
    await press('start-step-shop-web-menu');
    await option('remove');
    await option('afterAll');
});

it('says what to do when the suite starts no app the new database could go to, and takes the person there', async () => {
    const draft = suite(setup(browser), test);
    const store = await open(draft, { sources: sources({ readServices: async () => [{ id: 'web', name: 'shop-web', command: 'pnpm dev',
        input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } }] }) });
    await press('start-add');
    await choose('data');
    await choose('branch');
    expect((await shown('start-branch-refused')).textContent).toContain('Add the service that starts your app first');
    expect(find('start-branch-use')).toBeNull();
    expect(store.get()).toBe(draft);
    await act(async () => { document.querySelector<HTMLElement>('[data-testid^="start-branch-refused"] [role="button"], [data-testid^="start-branch-refused"] button')!.click(); });
    await press('start-branch-app-pick:web');
    await gone('start-branch-app-pick:web');
    await press('start-add');
    await choose('data');
    await choose('branch');
    await shown('start-branch-empty');
    expect(find('start-branch-refused')).toBeNull();
});

it('offers no sign-in when told so, yet shows and takes out one the suite carries', async () => {
    const opened = { ...browser, input: { ...browser.input, profileId: literal('accountant') } } as WorkflowBlock;
    const store = await open(suite(setup(opened), test), { signIn: false });
    await vi.waitFor(async () => { await act(async () => {}); expect(find('start-sign-in')?.textContent).toContain('Accountant'); });
    await press('start-sign-in');
    await option('profile_accountant');
    expect(find('dropdown-option-profile_viewer')).toBeNull();
    await choose('none');
    await gone('start-line:sign-in');
    expect(readSuiteStartingState(store.get()).signedInAs).toBeNull();
    await press('start-add');
    await option('step-script');
    expect(find('dropdown-option-sign-in')).toBeNull();
});

it('chooses, reopens, changes and clears sign-in for a suite with only called tests', async () => {
    const draft = suite(test);
    const store = await open(draft);
    expect(find('start-sign-in')?.textContent).toContain('nobody signed in');
    await press('start-sign-in');
    await choose('profile_accountant');
    const expectProfile = async (profile: string) => {
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(find('start-sign-in')?.textContent).toContain(profile);
        });
    };
    await expectProfile('Accountant');
    const saved = await reopen(store.get());
    expect(saved.blocks).toEqual(draft.blocks);
    const reopened = await open(saved);
    await expectProfile('Accountant');
    await press('start-sign-in');
    await choose('profile_viewer');
    await expectProfile('Viewer');
    expect(readSuiteStartingState(await reopen(reopened.get())).signedInAs).toBe('viewer');
    await press('start-sign-in');
    await choose('none');
    await expectProfile('nobody signed in');
    expect(readSuiteStartingState(await reopen(reopened.get())).signedInAs).toBeNull();
});

it('opens with a saved profile and says which one after a reopen', async () => {
    const store = await open(suite(setup(browser), test));
    expect(find('start-line:sign-in')?.textContent).toContain('Nobody');
    await press('start-sign-in');
    await choose('profile_accountant');
    const saved = await reopen(store.get());
    expect(readSuiteStartingState(saved).signedInAs).toBe('accountant');
    await open(saved);
    await vi.waitFor(async () => { await act(async () => {}); expect(find('start-sign-in')?.textContent).toContain('Accountant'); });
});

it('keeps what a run does with a service, and its saved answers when it is live for a while', async () => {
    const store = await open(suite(setup(outside([MAPS]), browser), test));
    await press('start-services');
    await press('start-services-sheet-service:maps-answers');
    const list = await shown('start-services-sheet-service:maps-saved-list');
    expect(list.textContent).toContain('/tile?…');
    expect(list.textContent).not.toContain('REDACTED');
    expect(list.textContent).not.toContain('not-this');
    await press('start-services-sheet-service:maps-saved-done');
    await gone('start-services-sheet-service:maps-saved-list');

    await press('start-services-sheet-service:maps-mode');
    await choose('passThrough');
    const live = await reopen(store.get());
    expect(readSuiteStartingState(live).services).toEqual([{ ...MAPS, mode: 'passThrough' }]);
    await press('start-services-sheet-service:maps-mode');
    await choose('answers');
    expect(readSuiteStartingState(store.get()).services).toEqual([MAPS]);
    await press('start-services-sheet-done');
    await gone('start-services-sheet');
});

it('adds a script, a service and a test at the moment chosen in the menu, before each test unless the person says otherwise', async () => {
    const input = { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') };
    const store = await open(suite(test), { sources: sources({ readServices: async () => [{ id: 'web', name: 'shop-web', command: 'pnpm dev', input }] }) });
    const order = () => readSuiteStartingState(store.get()).moments.map(({ moment, block }) => [moment, block.kind === 'workflow' ? 'test' : block.name]);
    await press('start-add');
    expect((await shown('start-add-when:beforeEach')).getAttribute('aria-checked')).toBe('true');
    await choose('step-script');
    const sheet = await shown('start-step-script');
    expect(sheet.textContent).toContain('~/work/shop');
    expect(sheet.textContent).toContain('Runs before each test');
    await press('start-step-script-pick:db:reset');
    await gone('start-step-script');

    await press('start-add');
    await press('start-add-when:beforeAll');
    await choose('step-service');
    expect((await shown('start-step-service')).textContent).toContain('Runs before all tests');
    await press('start-step-service-pick:web');
    await gone('start-step-service');
    await press('start-add');
    await press('start-add-when:afterAll');
    await choose('step-script');
    await press('start-step-script-pick:uploads:clear');
    await gone('start-step-script');
    // A script first before each test is what the suite's data comes from; it has its own line.
    expect(readSuiteStartingState(store.get()).data).toMatchObject({ kind: 'script', when: 'each', script: 'db:reset' });
    expect(order()).toEqual([['beforeAll', 'shop-web'], ['afterAll', 'uploads:clear']]);
});

it('names in one line only the services a run answers for, and says of a step what the name alone does not', async () => {
    const rates: BrowserRequestServiceV1 = { id: 'rates', name: 'Rates', origins: ['https://rates.example'], mode: 'passThrough' };
    const script: WorkflowBlock = { kind: 'action', id: 'clear', name: 'uploads:clear', actionId: 'projects.script.run', input: { workspace, selection: literal({ kind: 'named', name: 'uploads:clear' }) } };
    await open({ ...suite(setup(outside([MAPS, rates]), browser), test), alwaysAtEnd: [script] });
    expect(find('start-services')?.textContent).toBe('Maps faked');
    expect(find('start-step-clear')?.textContent).toBe('uploads:clear');
    await open(suite(setup(outside([rates]), browser), test));
    expect(find('start-services')?.textContent).toBe('Rates live');
});

it('refuses an address it could not match and adds a service with a good one', async () => {
    const store = await open(suite(setup(browser), test));
    await press('start-add');
    await choose('services');
    await press('start-services-add');
    await type('start-services-new-name', 'Mail');
    await type('start-services-new-address', 'https://not a host');
    await press('start-services-new-add');
    expect(readSuiteStartingState(store.get()).services).toEqual([]);
    await type('start-services-new-address', 'mail.example');
    await press('start-services-new-add');
    await gone('start-services-new');
    expect(readSuiteStartingState(await reopen(store.get())).services).toMatchObject([{ name: 'Mail', origins: ['https://mail.example'], mode: 'passThrough' }]);
});

it('moves a step among the others and takes it out; the keys reach the last choice', async () => {
    const other: WorkflowBlock = { ...browser, id: 'second', name: 'Second' };
    const store = await open(suite(setup(browser, other), test));
    const order = () => readSuiteStartingState(store.get()).moments.map(step => `${step.moment}:${step.block.id}`);
    await press('start-step-open-menu');
    await choose('down');
    expect(order()).toEqual(['beforeAll:second', 'beforeAll:open']);
    await press('start-step-open-menu');
    await choose('up');
    expect(order()).toEqual(['beforeAll:open', 'beforeAll:second']);
    await press('start-step-second-menu');
    const first = await option('up');
    await act(async () => first.focus());
    await key('End');
    expect(document.activeElement).toBe(find('dropdown-option-remove'));
    await choose('remove');
    expect(order()).toEqual(['beforeAll:open']);
});

it('closes an open menu with Escape and changes nothing', async () => {
    const draft = suite(setup(browser), test);
    const store = await open(draft);
    await press('start-add');
    await option('step-script');
    await key('Escape');
    await vi.waitFor(async () => { await act(async () => {}); expect(find('dropdown-option-step-script')).toBeNull(); });
    expect(store.get()).toBe(draft);
});

it('sends the sentence to the agent, and keeps it when the session could not open', async () => {
    const asked: string[] = [];
    let opens = false;
    await open(suite(test), { sources: sources({ writeTestData: async request => { asked.push(request); return opens; } }) });
    await press('start-add');
    await choose('data');
    await choose('agent');
    await type('start-agent-request', ' two accounts, one overdue ');
    await press('start-agent-start');
    await vi.waitFor(() => expect(asked).toEqual(['two accounts, one overdue']));
    expect((await shown('start-agent-request') as HTMLTextAreaElement).value).toContain('two accounts');
    opens = true;
    await press('start-agent-start');
    await gone('start-agent-request');
});

it('shows a person who cannot edit what is set, with nothing to press', async () => {
    await open(suite(setup(browser), test), { editable: false });
    expect(find('start-add')).toBeNull();
    expect(find('start-step-open')?.textContent).toContain('Open the shop');
    expect(find('start-step-open-menu')).toBeNull();
});

it('shows the steps only one of three tests has under that test, and takes them out there', async () => {
    const code = (id: string, name: string): WorkflowBlock => ({ kind: 'code', id, name, code: 'return null;', input: [] });
    const own: WorkflowBlock = { kind: 'group', id: 'own', body: [{ ...setup(code('fill', 'Fill the basket'), code('coupon', 'Add a coupon')), id: 'own-setup' }, test], always: [code('tidy', 'Empty the basket')] };
    const other = (id: string, name: string): WorkflowBlock => ({ ...test, id, name });
    const store = await open(await reopen(suite(other('sign-in', 'Sign in'), own, other('refund', 'Refund'))));
    const lines = () => [...document.querySelectorAll('[data-testid^="start-line:"]')].map(line => line.textContent);
    expect(lines()).toEqual(['Signed in asNobody', expect.stringMatching(/^Before Checkout.*Fill the basket.*Add a coupon/), expect.stringMatching(/^After Checkout.*Empty the basket/)]);
    await press('start-step-fill-menu');
    await option('down');
    expect(find('dropdown-option-beforeAll')).toBeNull();
    await choose('remove');
    await gone('start-step-fill');
    await press('start-step-coupon-menu');
    await choose('remove');
    await press('start-step-tidy-menu');
    await choose('remove');
    await gone('start-line:afterEach:checkout');
    expect(store.get().blocks.map(({ id }) => id)).toEqual(['sign-in', 'checkout', 'refund']);
});

it('keeps the setup readable when a saved test runs before all', async () => {
    const { addSuiteMomentStep } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
    const next = addSuiteMomentStep(suite(setup(browser), test), 'beforeAll', { ...test, id: 'sign-in-first', name: 'Sign in' });
    expect(readSuiteStartingState(next).moments.map(step => `${step.moment}:${step.block.id}`)).toEqual(['beforeAll:open', 'beforeAll:sign-in-first']);
});

it('takes a dropped step to the moment of the step it lands beside, and leaves one dropped at its own place alone', async () => {
    const { useSuiteStepReorder } = await import('./useSuiteStepReorder');
    const code = (id: string): WorkflowBlock => ({ kind: 'code', id, name: id, code: 'return null;', input: [] });
    const store = createWorkflowEditorReadable<Draft>({ ...suite(setup(code('warm'), code('seed')), test), alwaysAtEnd: [code('tidy')] });
    let binding: ReturnType<typeof useSuiteStepReorder> | undefined;
    const scope = { serverId: 'home', accountId: 'me' };
    const target = { draftStore: store, onChange: (next: Draft) => store.set(next), sources: null, testID: 'start' };
    const state = readSuiteStartingState(store.get());
    function Steps() { binding = useSuiteStepReorder(target, state, scope); return null; }
    await act(async () => root.render(<Steps />));
    expect(binding!.resolve('warm', { anchorId: 'seed', placement: 'before' })).toMatchObject({ status: 'refused' });
    const drop = binding!.resolve('tidy', { anchorId: 'seed', placement: 'before' });
    expect(drop.status).toBe('allowed');
    if (drop.status === 'allowed') expect(await binding!.execute(drop.effect)).toEqual({ status: 'applied' });
    expect(readSuiteStartingState(store.get()).moments.map(step => `${step.moment}:${step.block.id}`)).toEqual(['beforeAll:warm', 'beforeAll:tidy', 'beforeAll:seed']);
});
