/** @vitest-environment jsdom */
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowActionLeafV1, WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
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
const { createWorkflowEditorReadable, useWorkflowEditorSelector } = await import('../editor/workflowEditorDraftStore');
const { createWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowEditorDraft');
const { readSuiteStartingState, setSuiteOutsideServices, trySetSuiteOutsideServices } = await import('@/sync/domains/workflows/workflowSuiteStartingState');
const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
type Draft = ReturnType<typeof createWorkflowEditorDraft>;
type Sources = NonNullable<React.ComponentProps<typeof SuiteStartingStateSection>['sources']>;
type Runs = NonNullable<React.ComponentProps<typeof SuiteStartingStateSection>['answerRuns']>;

type Binding = WorkflowActionLeafV1['input'][string];
const literal = (value: Extract<Binding, { kind: 'literal' }>['value']): Binding => ({ kind: 'literal', value });
const workspace = literal({ serverId: 'home', workspaceId: 'shop', machineId: 'mac', rootPath: '/work/shop' });
const test: WorkflowBlock = { kind: 'workflow', id: 'checkout', name: 'Checkout', workflowRef: '00000000-0000-4000-8000-000000000001', input: {}, onFailure: { then: 'continue' } };
const browser: WorkflowBlock = { kind: 'action', id: 'open', name: 'Open the shop', actionId: 'browser.view.open', input: {
    kind: literal('openView'), platform: literal('web'), viewId: literal('shop'), browserSessionId: literal('shop-run'), commandId: literal('open'),
    target: literal({ kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' }), engineOverride: literal('managed'),
} };
const MAPS: BrowserRequestServiceV1 = { id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'answers', recordingFile: '.happier/recordings/maps.har' };
const POSTGRES = { kind: 'manifest', name: 'postgres' } as const;
const INBOX = `project-service:${'a'.repeat(64)}`;
const outside = (services: readonly BrowserRequestServiceV1[]): WorkflowBlock => ({ kind: 'action', id: 'outside', actionId: 'browser.requestRules.set',
    input: { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: services.map(service => ({ ...service })) } as Extract<Binding, { kind: 'literal' }>['value']) } });
const suite = (...blocks: WorkflowBlock[]): Draft => ({ ...createWorkflowEditorDraft({ draftId: 'nightly', name: 'Nightly', blocks }), purpose: 'suite' });
const setup = (...body: WorkflowBlock[]): WorkflowBlock => ({ kind: 'group', purpose: 'setup', id: 'setup', body });

const readText = (text: string) => ({ text, hash: computeSha256HexDigest(new TextEncoder().encode(text)) });
const sources = (over: Partial<Sources> = {}): Sources => ({
    context: { workspace }, directory: '~/work/shop', machineId: 'mac', machineName: 'MacBook Pro', accountLifetime: undefined,
    readScripts: async () => [{ name: 'db:reset', command: 'pnpm db:reset', source: 'package.json' }, { name: 'uploads:clear', command: null, source: null }],
    readServices: async () => [],
    readProjectVariables: async () => ({ secrets: ['PAY_KEY', 'RATES_KEY'], config: ['SMTP_URL'] }),
    readSavedSecrets: async () => [{ name: 'Pay sandbox', secret: { ref: 'pay-sandbox' } }, { name: 'Rates trial', secret: { ref: 'rates-trial' } }],
    readProjectServices: async () => [{ id: INBOX, name: 'mailpit', command: 'docker compose up mailpit' }],
    readDatabaseServices: async () => [{ id: 'db', name: 'postgres', command: 'docker compose up postgres', service: POSTGRES }],
    readServiceReadyUrl: async () => null,
    readSignIns: async () => [{ profileId: 'accountant', name: 'Accountant' }, { profileId: 'viewer', name: 'Viewer' }],
    importSignIns: async ({ profile }) => ({ kind: 'selected', profileId: profile.profileId }),
    readDatabases: async () => [],
    readDatabaseParents: async () => ({ linkedParentId: 'main', branches: [], nextCursor: null }),
    readFile: async () => readText(JSON.stringify({ log: { entries: [
        { request: { method: 'GET', url: 'https://maps.example/tile?key=REDACTED' }, response: { status: 200, content: { size: 2048 } } },
        { request: { method: 'GET', url: 'https://other.example/not-this' }, response: { status: 200, content: { size: 1 } } },
    ] } })),
    writeRecordingFile: async () => { throw new Error('Unexpected recording write'); },
    chooseFile: async () => null,
    readCheckoutRoot: async () => '/checkout',
    readRecordingHash: async () => 'absent',
    readRecordingCommit: async () => true,
    openRecordingCommit: async () => true,
    readRunDatabaseVariables: async () => ({ db: ['DATABASE_URL'] }),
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
const ticked = (id: string, checked: boolean) => vi.waitFor(async () => { await act(async () => {}); expect(find(id)?.getAttribute('aria-checked'), id).toBe(String(checked)); });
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

it('reads the date and count of recorded answers for the service in the reopened suite', async () => {
    const { readRecordedAnswerDetails } = await import('./suiteRecordedAnswers');
    const reopened = await reopen(suite(setup(outside([MAPS]), browser), test));
    const service = readSuiteStartingState(reopened).services[0]!;
    const date = '2026-12-12T09:14:00.000Z';
    const entry = (startedDateTime: string, url: string) => ({
        startedDateTime, request: { method: 'GET', url },
        response: { status: 200, content: { size: 12 } },
    });
    const file = JSON.stringify({ log: { entries: [
        entry('2026-12-11T09:00:00.000Z', 'https://other.example/other'),
        entry(date, 'https://maps.example/tile?key=REDACTED'),
        entry('2026-12-12T09:15:00.000Z', 'https://maps.example/geocode'),
    ] } });
    const recording = readRecordedAnswerDetails(file, service);
    expect(recording?.firstRequestAt).toBe(date);
    expect(recording?.answers.map(answer => answer.path)).toEqual(['/tile', '/geocode']);
});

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

const SHOP: WorkflowBlock = { kind: 'action', id: 'shop-web', name: 'shop-web', actionId: 'localServices.launcher.start',
    input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } };
const chooseLocal = async () => { await press('start-data'); await choose('local'); };

it('gives every run a new local database from the project, prepared by its scripts in order, and shows it again', async () => {
    const store = await open(suite(setup(SHOP), test));
    await press('start-add');
    await choose('data');
    await choose('local');
    // The only database and the only variable that leads to it stand in their fields.
    expect((await shown('start-local-database')).textContent).toContain('postgres');
    await said('start-local-variable.trigger', 'DATABASE_URL');
    expect(find('start-local-then')).toBeNull();
    await press('start-local-set-up.trigger');
    await choose('script_db_reset');
    await press('start-local-then.trigger');
    await choose('script_uploads_clear');
    await press('start-local-use');
    await gone('start-local-use');
    const local = { kind: 'local', service: POSTGRES, variable: 'DATABASE_URL', scripts: ['db:reset', 'uploads:clear'] };
    expect(readSuiteStartingState(store.get()).data).toEqual(local);

    const saved = await reopen(store.get());
    expect(readSuiteStartingState(saved).data).toEqual(local);
    await open(saved, { onOpenStep: () => {} });
    expect((await shown('start-data')).getAttribute('aria-label')).toMatch(/A fresh local database.*postgres, then db:reset, uploads:clear/u);
    await press('start-data');
    expect((await option('local')).textContent).toContain('postgres from the project, seeded, for each run');
    await key('Escape');
    await gone('dropdown-option-local');
    await press('start-step-shop-web-menu');
    await option('open');
    expect(document.body.textContent).toContain('Starts the app on the fresh database');
});

it('asks which database and which of its variables the app uses, and opens again with the saved ones', async () => {
    const service = (name: string) => ({ id: `service:${name}`, name, command: null, service: { kind: 'manifest', name } } as const);
    const over = { sources: sources({ readDatabaseServices: async () => [service('postgres'), service('reports'), service('search')],
        readRunDatabaseVariables: async () => ({ 'service:postgres': ['DATABASE_URL'], 'service:reports': ['REPORTS_URL', 'REPORTS_READ_URL'] }) }) };
    const pick = async (name: string) => { await press('start-local-database.trigger'); await choose(name); };
    const store = await open(suite(setup(SHOP), test), over);
    await press('start-add');
    await choose('data');
    await choose('local');
    await said('start-local-database.trigger', 'Choose a database');
    expect(find('start-local-variable')).toBeNull();

    await pick('search');
    expect((await shown('start-local-variable-none')).textContent).toContain('None of the project’s variables points to this database');
    expect(find('start-local-use')?.getAttribute('aria-disabled')).toBe('true');
    await pick('postgres');
    await said('start-local-variable.trigger', 'DATABASE_URL');
    expect(find('start-local-use')?.getAttribute('aria-disabled')).not.toBe('true');
    await pick('reports');
    await said('start-local-variable.trigger', 'Choose a variable');
    expect(find('start-local-use')?.getAttribute('aria-disabled')).toBe('true');
    await press('start-local-variable.trigger');
    await choose('REPORTS_READ_URL');
    await press('start-local-use');
    await gone('start-local-use');

    const again = await open(await reopen(store.get()), over);
    await chooseLocal();
    await said('start-local-database.trigger', 'reports');
    await said('start-local-variable.trigger', 'REPORTS_READ_URL');
    await pick('postgres');
    await said('start-local-variable.trigger', 'DATABASE_URL');
    await press('start-local-use');
    await gone('start-local-use');
    expect(readSuiteStartingState(again.get()).data).toMatchObject({ kind: 'local', service: POSTGRES, variable: 'DATABASE_URL' });
});

it('keeps a failed read of the variables apart from a database without one, and reads them again', async () => {
    let fails = true;
    await open(suite(setup(SHOP), test), { sources: sources({ readRunDatabaseVariables: async () => {
        if (fails) throw new Error('unread');
        return { db: ['DATABASE_URL'] };
    } }) });
    await press('start-add');
    await choose('data');
    await choose('local');
    await shown('start-local-variable-failed');
    expect(find('start-local-variable-none')).toBeNull();
    expect(find('start-local-use')?.getAttribute('aria-disabled')).toBe('true');
    fails = false;
    await act(async () => { document.querySelector<HTMLElement>('[data-testid^="start-local-variable-failed"] [role="button"], [data-testid^="start-local-variable-failed"] button')!.click(); });
    await said('start-local-variable.trigger', 'DATABASE_URL');
});

it('changes from a cloud branch to a local database and back, each time with only the steps of the chosen one', async () => {
    const link = { environmentId: 'qa', targetLinkId: 'shop-db' };
    const store = await open(suite(setup(SHOP), test), { sources: sources({ readDatabases: async () => [{ ...link, name: 'shop-db', platform: 'Neon' }] }) });
    const actions = async () => JSON.stringify(await reopen(store.get()));
    await press('start-add');
    await choose('data');
    await choose('branch');
    await press('start-branch-use');
    await gone('start-branch-use');
    await chooseLocal();
    await said('start-local-variable.trigger', 'DATABASE_URL');
    await press('start-local-use');
    await gone('start-local-use');
    expect(readSuiteStartingState(store.get()).data).toEqual({ kind: 'local', service: POSTGRES, variable: 'DATABASE_URL', scripts: [] });
    await press('start-data');
    expect((await option('local')).textContent).toContain('postgres from the project, for each run');
    await key('Escape');
    await gone('dropdown-option-local');
    expect(await actions()).not.toContain('branches-create');

    await press('start-data');
    await choose('branch');
    await press('start-branch-use');
    await gone('start-branch-use');
    expect(readSuiteStartingState(store.get()).data).toMatchObject({ kind: 'branch', link });
    expect(await actions()).not.toContain('runDatabase');
});

it('says what the project needs before it can offer a local database', async () => {
    await open(suite(setup(SHOP), test), { sources: sources({ readDatabaseServices: async () => [] }) });
    await press('start-add');
    await choose('data');
    await choose('local');
    expect((await shown('start-local-empty')).textContent).toContain('No Compose service in this project yet');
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
    const recording = createWorkflowEditorReadable({ record: null, active: null, unsaved: null, savedBy: null, seen: [] });
    const target = { draftStore: store, onChange: (next: Draft) => store.set(next), sources: null, recording, testID: 'start' };
    const state = readSuiteStartingState(store.get());
    function Steps() { binding = useSuiteStepReorder(target, state, scope); return null; }
    await act(async () => root.render(<Steps />));
    expect(binding!.resolve('warm', { anchorId: 'seed', placement: 'before' })).toMatchObject({ status: 'refused' });
    const drop = binding!.resolve('tidy', { anchorId: 'seed', placement: 'before' });
    expect(drop.status).toBe('allowed');
    if (drop.status === 'allowed') expect(await binding!.execute(drop.effect)).toEqual({ status: 'applied' });
    expect(readSuiteStartingState(store.get()).moments.map(step => `${step.moment}:${step.block.id}`)).toEqual(['beforeAll:warm', 'beforeAll:tidy', 'beforeAll:seed']);
});

const field = (id: string) => shown(id) as Promise<HTMLInputElement>;
const said = (id: string, text: string) => vi.waitFor(async () => { await act(async () => {}); expect(find(id)?.textContent, id).toContain(text); });

it('takes a typed command at the chosen moment for every test, and types it again in its line', async () => {
    const second: WorkflowBlock = { ...test, id: 'refund', name: 'Refund' };
    const store = await open(suite(test, second));
    const typeCommand = async (moment: string) => {
        await press('start-add');
        await press(`start-add-when:${moment}`);
        await choose('step-command');
        return field('start-command');
    };
    const commands = () => JSON.stringify(store.get()).match(/"command":\{"kind":"literal","value":"[^"]*"/gu)?.map(found => found.split('"').at(-2));
    // Left with Escape, nothing was added and the section is one sentence again.
    await typeCommand('beforeEach');
    await type('start-command', 'pnpm never');
    await key('Escape');
    await gone('start-command');
    expect(commands()).toBeUndefined();

    await typeCommand('beforeEach');
    await type('start-command', 'pnpm db:reset --quick');
    await key('Enter');
    await gone('start-command');
    expect(commands()).toEqual(['pnpm db:reset --quick', 'pnpm db:reset --quick']);
    expect(document.activeElement).toBe(find('start-add'));

    const again = await open(await reopen(store.get()));
    const [step] = readSuiteStartingState(again.get()).moments;
    expect(step?.moment).toBe('beforeEach');
    const line = `start-step-${step!.block.id}`;
    expect((await shown(line)).textContent).toBe('pnpm db:reset --quick');
    await press(`${line}-open`);
    expect((await field(`${line}-command`)).value).toBe('pnpm db:reset --quick');
    await type(`${line}-command`, 'pnpm db:reset');
    await key('Enter');
    await gone(`${line}-command`);
    expect(document.activeElement).toBe(find(`${line}-open`));
    expect(readSuiteStartingState(await reopen(again.get())).moments.map(({ block }) => block.kind === 'action' && block.input.command)).toEqual([literal('pnpm db:reset')]);
});

it('uses the moment selected with the mouse inside the Add menu', async () => {
    const store = await open(suite(test));
    await press('start-add');
    const radio = await shown('start-add-when:afterAll');
    const target = radio.querySelector('div') ?? radio;
    await act(async () => {
        for (const type of ['mousedown', 'mouseup', 'click']) {
            target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
        }
    });
    expect(radio.getAttribute('aria-checked')).toBe('true');
    await choose('step-command');
    await type('start-command', 'printf done');
    await key('Enter');
    expect(readSuiteStartingState(store.get()).moments.map(({ moment }) => moment)).toEqual(['afterAll']);
});

it('branches from another branch than the linked one, page by page, names it after a reopen and says when it is gone', async () => {
    const app: WorkflowBlock = { kind: 'action', id: 'shop-web', name: 'shop-web', actionId: 'localServices.launcher.start',
        input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } };
    const link = { environmentId: 'qa', targetLinkId: 'shop-db' };
    let deleted = false;
    const asked: (string | undefined)[] = [];
    const over = { sources: sources({ readDatabases: async () => [{ ...link, name: 'shop-db', platform: 'Neon' }], readDatabaseParents: async ({ cursor }) => {
        asked.push(cursor);
        return cursor ? { linkedParentId: 'br-1', branches: deleted ? [] : [{ branchId: 'br-9', name: 'staging' }], nextCursor: null }
            : { linkedParentId: 'br-1', branches: [{ branchId: 'br-1', name: 'main' }], nextCursor: 'two' };
    } }) };
    const store = await open(suite(setup(app), test), over);
    await press('start-add');
    await choose('data');
    await choose('branch');
    await said('start-branch-parent.trigger', 'main');
    expect(find('start-branch-body')?.textContent).toContain('Real rows, as they are on main');
    // The linked branch is named on the first page; the rest is only read for a person who looks at the list.
    expect(asked).toEqual([undefined]);
    await press('start-branch-parent.trigger');
    await choose('br-9');
    await said('start-branch-parent.trigger', 'staging');
    await press('start-branch-use');
    await gone('start-branch-use');
    const saved = await reopen(store.get());
    expect(readSuiteStartingState(saved).data).toMatchObject({ link: { ...link, parentBranchId: 'br-9' } });

    await open(saved, over);
    await press('start-data');
    await choose('branch');
    await said('start-branch-parent.trigger', 'staging');
    await press('start-branch-use');
    await gone('start-branch-use');
    deleted = true;
    const last = await open(saved, over);
    await press('start-data');
    await choose('branch');
    await said('start-branch-parent.trigger', 'This branch is gone');
    expect(find('start-branch-use')?.getAttribute('aria-disabled')).toBe('true');
    await press('start-branch-parent.trigger');
    await choose('br-1');
    await press('start-branch-use');
    await gone('start-branch-use');
    expect(readSuiteStartingState(last.get()).data).not.toHaveProperty('link.parentBranchId');
});

it('says from when saved answers are and whether they are committed, and takes the person to the commit', async () => {
    const committed: string[] = [];
    const file = JSON.stringify({ log: { entries: [{ startedDateTime: '2026-12-12T09:14:00', request: { method: 'GET', url: 'https://maps.example/tile' }, response: { status: 200, content: { size: 12 } } }] } });
    const draft = suite(setup(outside([MAPS]), browser), test);
    const at = { sources: sources({ readFile: async () => readText(file), readRecordingCommit: async () => false, openRecordingCommit: async path => { committed.push(path); return true; } }) };
    await open(draft, at);
    await press('start-services');
    await said('start-services-sheet-service:maps', '1 saved answer, from');
    expect(find('start-services-sheet-service:maps')?.textContent).toContain('December');
    await press('start-services-sheet-service:maps-answers');
    await said('start-services-sheet-service:maps-saved', '09:14');
    await said('start-services-sheet-service:maps-saved-kept', 'Not committed');
    await press('start-services-sheet-service:maps-saved-commit');
    await gone('start-services-sheet-service:maps-saved-kept');
    await gone('start-services-sheet');
    expect(committed).toEqual(['.happier/recordings/maps.har']);

    // Committed already, and a folder without source control: nothing to commit, so nothing is said of it.
    for (const kept of [true, null]) {
        await open(draft, { sources: sources({ readFile: async () => readText(file), readRecordingCommit: async () => kept }) });
        await press('start-services');
        await press('start-services-sheet-service:maps-answers');
        expect((await shown('start-services-sheet-service:maps-saved-kept')).textContent).not.toContain('Not committed');
        expect(find('start-services-sheet-service:maps-saved-commit')).toBeNull();
        await press('start-services-sheet-service:maps-saved-done');
        await press('start-services-sheet-done');
        await gone('start-services-sheet');
    }
});

it('says where a service answers that already runs, and how long a saved test is', async () => {
    const app = (id: string, target: string): WorkflowBlock => ({ kind: 'action', id, name: id, actionId: 'localServices.launcher.start', input: { machineId: literal('mac'), workspace, targetId: literal(target) } });
    const login: WorkflowBlock = { ...test, id: 'login', name: 'Sign in', workflowRef: '00000000-0000-4000-8000-000000000002' } as WorkflowBlock;
    const draft = { ...suite(setup(app('web', 'one'), app('mail', 'two')), test), alwaysAtEnd: [login] };
    await open(draft, { sources: sources({ readServiceReadyUrl: async id => id === 'one' ? 'http://localhost:5173/' : null }), testStepCounts: new Map([['00000000-0000-4000-8000-000000000002', 4]]) });
    await said('start-step-web', 'Ready at localhost:5173');
    expect(find('start-step-mail')?.textContent).toBe('mail');
    expect(find('start-step-login')?.textContent).toContain('4 steps');
});

it('brings sign-ins into the only saved profile, opens the page of the app for it, and the reopened suite signs in with it', async () => {
    const asked: Parameters<Sources['importSignIns']>[0][] = [];
    let settle = () => {};
    const only = { profileId: 'accountant', name: 'Accountant' };
    const store = await open(suite(setup(browser), test), { sources: sources({ readSignIns: async () => [only],
        importSignIns: input => { asked.push(input); return new Promise(resolve => { settle = () => resolve({ kind: 'selected', profileId: input.profile.profileId }); }); } }) });
    await press('start-sign-in');
    await choose('import_accountant');
    await said('start-sign-in-busy', 'Importing');
    expect(asked).toEqual([{ profile: only, platform: 'web', target: { kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' } }]);
    expect(readSuiteStartingState(store.get()).signedInAs).toBeNull();
    await act(async () => settle());
    await gone('start-sign-in-busy');
    expect(find('start-sign-in')?.textContent).toContain('Accountant');
    expect(readSuiteStartingState(await reopen(store.get())).signedInAs).toBe('accountant');
});

it('asks which profile the sign-ins go into, says that one is in use elsewhere, and leaves the suite as it was', async () => {
    const draft = suite(setup(browser), test);
    const asked: string[] = [];
    const store = await open(draft, { sources: sources({ importSignIns: async ({ profile }) => {
        asked.push(profile.profileId);
        const busy = { ok: false, errorCode: 'profile_policy_denied', error: 'This browser profile is already open in another Session.' } as const;
        return asked.length === 1 ? { kind: 'unavailable', failure: busy } : { kind: 'selected', profileId: profile.profileId };
    } }) });
    await press('start-sign-in');
    await choose('import');
    await choose('import_viewer');
    await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('already open in another Session'); });
    expect(store.get()).toBe(draft);
    const retry = [...document.querySelectorAll<HTMLElement>('[role="button"], button')].find(element => element.textContent === 'Retry');
    await act(async () => retry!.click());
    await said('start-sign-in', 'Viewer');
    expect(asked).toEqual(['viewer', 'viewer']);
});

it('leaves the suite without a sign-in when the import is closed before anything came in', async () => {
    const draft = suite(setup(browser), test);
    let settle = () => {};
    const store = await open(draft, { sources: sources({ readSignIns: async () => [{ profileId: 'accountant', name: 'Accountant' }],
        importSignIns: () => new Promise(resolve => { settle = () => resolve({ kind: 'closed' }); }) }) });
    await press('start-sign-in');
    await choose('import_accountant');
    await shown('start-sign-in-busy');
    await act(async () => settle());
    await gone('start-sign-in-busy');
    expect(find('start-sign-in')?.textContent).toContain('Nobody');
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(store.get()).toBe(draft);
});

it('says why sign-ins cannot be brought in yet, and uses the address of a service that runs', async () => {
    const app: WorkflowBlock = { kind: 'action', id: 'web', name: 'web', actionId: 'localServices.launcher.start', input: { machineId: literal('mac'), workspace, targetId: literal('one') } };
    const asked: unknown[] = [];
    const over = (url: string | null) => ({ sources: sources({ readServiceReadyUrl: async () => url, readSignIns: async () => [{ profileId: 'accountant', name: 'Accountant' }],
        importSignIns: async input => { asked.push(input.target); return { kind: 'selected', profileId: input.profile.profileId }; } }) });
    await open(suite(setup(app), test), over(null));
    await press('start-sign-in');
    expect((await option('import_accountant')).textContent).toContain('Needs your app running');
    await choose('import_accountant');
    expect(asked).toEqual([]);
    await open(suite(setup(app), test), over('http://localhost:5173/'));
    await said('start-step-web', 'Ready at');
    await press('start-sign-in');
    await choose('import_accountant');
    await said('start-sign-in', 'Accountant');
    expect(asked).toMatchObject([{ kind: 'externalUrl', url: 'http://localhost:5173/' }]);
});

/** A saved suite whose Runs answer only when the test says so; the start and stop of a Run are the Home's. */
async function recording(service: BrowserRequestServiceV1, over: Partial<Sources> = {}, latest: Runs['latest'] = null, seen: Runs['outsideServices'] = [], ...steps: WorkflowBlock[]) {
    const store = createWorkflowEditorReadable(suite(setup(...steps, outside([service]), browser), test));
    const run = createWorkflowEditorReadable<Runs['latest']>(latest);
    const start = vi.fn(async ({ serviceId }: Parameters<Runs['start']>[0]) => { run.set({ id: 'run', state: 'running', recording: undefined, serviceId, startedHere: true }); });
    const stop = vi.fn(async (_runId: string) => {});
    const live = sources(over);
    function Suite() {
        const now = useWorkflowEditorSelector(run, value => value);
        const answerRuns = React.useMemo((): Runs => ({ latest: now, outsideServices: seen, start, cancelStart: null, stop }), [now]);
        return <SuiteStartingStateSection draftStore={store} onChange={next => store.set(next)} editable sources={live} testIDPrefix="start" answerRuns={answerRuns} />;
    }
    await act(async () => root.render(<ModalProvider><ListPresentationProvider value="page" pageInsets="contained"><Suite key={Math.random()} /></ListPresentationProvider></ModalProvider>));
    const says = (change: Partial<NonNullable<Runs['latest']>>) => act(async () => run.set({ ...run.get()!, ...change }));
    return { store, start, stop, says, services: () => readSuiteStartingState(store.get()).services };
}
const { recordingFile: _none, ...WAITING } = MAPS;
const ROW = 'start-services-sheet-service:maps';

it('records the answers of a service on a live run, shows how many came, and uses the file once the run has passed', async () => {
    const taken = '.happier/recordings/maps.har';
    const { start, stop, says, services } = await recording(WAITING, { readRecordingHash: async path => path === taken ? 'a'.repeat(64) : 'absent' });
    await press('start-services');
    expect((await shown(ROW)).textContent).toContain('No saved answers yet');
    expect(find(`${ROW}-file`)).toBeNull();
    await press(`${ROW}-record`);
    expect((await shown(`${ROW}-recording`)).textContent).toBe('Recording on a live run of Nightly');
    // Somebody else's file keeps its name; the suite itself stays as it is while the run goes on.
    expect(readSuiteStartingState({ ...start.mock.calls[0]![0].definition, draftId: 'run', name: '' }).services)
        .toEqual([{ id: 'maps', name: 'Maps', origins: MAPS.origins, mode: 'passThrough', record: { file: '.happier/recordings/maps-2.har', expectedHash: 'absent' } }]);
    expect(services()).toEqual([WAITING]);

    await says({ recording: { status: 'recording' } });
    expect((await shown(`${ROW}-recording`)).textContent).toBe('Recording on a live run of Nightly');
    await says({ recording: { status: 'recording', count: 4 } });
    expect(find(`${ROW}-recording`)?.textContent).toBe('Recording on a live run of Nightly · 4 answers so far');
    expect(find('start-services')?.textContent).toBe('Maps faked, recording…');
    await press(`${ROW}-stop`);
    expect(stop).toHaveBeenCalledWith('run');

    await says({ state: 'succeeded' });
    await shown(`${ROW}-recording`);
    expect(find(`${ROW}-unsaved`)).toBeNull();
    await gone(`${ROW}-record`);
    await says({ recording: { status: 'saved', count: 4, serviceId: 'maps', file: '.happier/recordings/maps-2.har' } });
    await gone(`${ROW}-recording`);
    expect(services()).toEqual([{ ...WAITING, recordingFile: '.happier/recordings/maps-2.har' }]);
    await shown(`${ROW}-answers`);
    expect(find(ROW)?.textContent).toContain('1 saved answer');
});

it('records into a plain-folder suite, then shows the imported list after reopening the saved draft', async () => {
    const readRecordingHash = vi.fn(async () => 'absent');
    const { start, says, store, services } = await recording(WAITING, { readCheckoutRoot: async () => null, readRecordingHash });
    await press('start-services');
    await press(`${ROW}-record`);
    await shown(`${ROW}-recording`);
    expect(start.mock.calls[0]?.[0].inlineService).toEqual(WAITING);
    expect(readSuiteStartingState({ ...start.mock.calls[0]![0].definition, draftId: 'run', name: '' }).services[0]?.record)
        .toEqual({ destination: 'suite' });
    expect(readRecordingHash).not.toHaveBeenCalled();
    await says({ state: 'succeeded', recording: undefined, inline: { service: WAITING, result: {
        kind: 'suite-answer-recording.v1', serviceId: 'maps', answers: [
            { method: 'GET', path: '/tile', query: 'api_key=REDACTED', headers: {}, status: 200 },
        ],
        omittedCount: 2,
    } } });
    await gone(`${ROW}-recording`);
    await shown(`${ROW}-answers`);
    expect(find(`${ROW}-unsaved`)?.textContent).toBe('Answers left out: 2');
    expect(readSuiteStartingState(await reopen(store.get())).services).toEqual(services());
    expect(services()[0]?.answers).toHaveLength(1);
});

it.each(['account', 'repository'] as const)('picks two recorded answers in the Suite editor and reopens the %s definition', async destination => {
    const file = '.happier/recordings/maps.har';
    const paths = ['/tile-a', '/tile-b', '/tile-c'];
    const answers = paths.map(path => ({ method: 'GET', path, headers: {}, status: 200, body: { encoding: 'utf8' as const, data: path } }));
    const preflight = (path: string) => ({
        request: { method: 'OPTIONS', url: 'https://maps.example' + path, headers: [{ name: 'Access-Control-Request-Method', value: 'GET' }] },
        response: { status: 204, headers: [], content: {} },
    });
    const other = { request: { method: 'GET', url: 'https://other.example/keep' }, response: { status: 200, headers: [], content: { text: 'keep' } } };
    const [first, skipped, last] = paths.map(path => ({
        request: { method: 'GET', url: 'https://maps.example' + path },
        response: { status: 200, headers: [], content: { text: path, size: path.length } },
    }));
    const log = { version: '1.2', entries: [preflight('/tile-a'), first, other, preflight('/tile-b'), skipped, last] };
    let har = JSON.stringify({ log }, null, 2).replaceAll('\n', '\r\n');
    const originalHash = computeSha256HexDigest(new TextEncoder().encode(har));
    const writeRecordingFile = vi.fn(async (_path: string, text: string, expectedHash: string) => {
        expect(expectedHash).toBe(originalHash);
        har = text;
        return { success: true as const, hash: computeSha256HexDigest(new TextEncoder().encode(har)) };
    });
    const { says, store } = await recording(WAITING, {
        readCheckoutRoot: async () => destination === 'repository' ? '/checkout' : null,
        readFile: async () => ({ text: har, hash: originalHash }),
        writeRecordingFile,
    });
    await press('start-services');
    await press(`${ROW}-record`);
    await says(destination === 'repository'
        ? { state: 'succeeded', recording: { status: 'saved', file, serviceId: 'maps', count: 3 } }
        : { state: 'succeeded', inline: { service: WAITING, result: { kind: 'suite-answer-recording.v1', serviceId: 'maps', answers } } });
    await gone(`${ROW}-recording`);
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    const middle = await shown(`${sheet}-answer-1`);
    expect(middle.getAttribute('aria-checked')).toBe('true');
    await press(`${sheet}-answer-1`);
    expect((await shown(`${sheet}-answer-1`)).getAttribute('aria-checked')).toBe('false');
    await press(`${sheet}-done`);
    await gone(sheet);
    expect(writeRecordingFile).toHaveBeenCalledTimes(destination === 'repository' ? 1 : 0);
    if (destination === 'repository') {
        expect(writeRecordingFile.mock.calls[0]?.[0]).toBe(file);
        expect(JSON.parse(har)).toEqual({ log: { ...log, entries: [preflight('/tile-a'), first, other, last] } });
        await said(ROW, '2 saved answers');
    }

    await act(async () => root.render(null));
    const again = await reopen(store.get());
    const saved = readSuiteStartingState(again).services[0]!;
    expect(saved.answers?.map(answer => answer.path) ?? []).toEqual(destination === 'account' ? ['/tile-a', '/tile-c'] : []);
    expect(saved.recordingFile).toBe(destination === 'repository' ? file : undefined);
    expect(JSON.stringify(again)).not.toMatch(/Authorization|Cookie|Set-Cookie|fixture-token/i);

    const { BrowserRequestRulesV1Schema } = await import('@happier-dev/protocol/browser/requestRules/v1');
    const { createPreparedBrowserRequests, materializeBrowserRequestRules } =
        await import('../../../../../cli/src/daemon/browser/sidecar/preparedRequests');
    const setup = again.blocks.find(block => block.kind === 'group' && block.purpose === 'setup');
    const requestRules = setup?.kind === 'group' ? setup.body.find(block => block.kind === 'action' && block.actionId === 'browser.requestRules.set') : undefined;
    const literalRules = requestRules?.kind === 'action' ? requestRules.input.rules : undefined;
    if (literalRules?.kind !== 'literal') throw new Error('The saved definition must supply the request rules');
    const rules = BrowserRequestRulesV1Schema.parse(literalRules.value);
    const materialized = await materializeBrowserRequestRules(rules, async path => {
        expect(path).toBe(file);
        return new TextEncoder().encode(JSON.stringify(JSON.parse(har), null, 2).replaceAll('\n', '\r\n'));
    });
    const replay = createPreparedBrowserRequests(materialized);
    const request = (path: string) => replay.answerRequest({ method: 'GET', address: 'https://maps.example' + path });
    expect(request('/tile-a')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-a' } } });
    expect(request('/tile-b')).toEqual({ kind: 'block' });
    expect(request('/tile-c')).toMatchObject({ kind: 'answer', answer: { body: { data: '/tile-c' } } });
});

it.each(['changed', 'unchanged', 'empty', 'read-only'] as const)('finishes reviewing a %s repository recording', async scenario => {
    const file = MAPS.recordingFile!;
    const original = JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: 'https://maps.example/tile' },
        response: { status: 200, headers: [], content: { text: 'tile' } } }] } });
    const fingerprint = (text: string) => computeSha256HexDigest(new TextEncoder().encode(text));
    let disk = original;
    const writeRecordingFile = vi.fn(async (path: string, text: string, expectedHash: string) => {
        expect(path).toBe(file);
        if (expectedHash !== fingerprint(disk)) {
            return { success: false as const, kind: 'conflict' as const, error: 'hash_mismatch', errorCode: 'hash_mismatch' };
        }
        disk = text;
        return { success: true as const, hash: fingerprint(disk) };
    });
    const at = sources({ readFile: async () => ({ text: disk, hash: fingerprint(disk) }), writeRecordingFile });
    const draft = suite(setup(outside([MAPS]), browser), test);
    const store = await open(draft, { sources: at, editable: scenario !== 'read-only' });
    await press('start-services');
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    await shown(`${sheet}-list`);
    if (scenario === 'read-only') {
        await said(`${sheet}-list`, '/tile');
        expect(document.querySelector('[role="checkbox"]')).toBeNull();
    }
    if (scenario === 'changed' || scenario === 'empty') {
        await press(`${sheet}-answer-0`);
        expect((await shown(`${sheet}-answer-0`)).getAttribute('aria-checked')).toBe('false');
    }
    const external = original + '\n';
    if (scenario === 'changed') disk = external;
    await press(`${sheet}-done`);
    expect(store.get()).toBe(draft);
    if (scenario === 'changed') {
        await said(`${sheet}-write-failed`, 'The answers changed meanwhile. Choose again which to leave out.');
        await ticked(`${sheet}-answer-0`, true);
        expect(writeRecordingFile.mock.calls[0]?.[2]).toBe(fingerprint(original));
        expect(disk).toBe(external);
        return;
    }
    await gone(sheet);
    if (scenario === 'empty') {
        expect(JSON.parse(disk)).toEqual({ log: { entries: [] } });
        await press(`${ROW}-answers`);
        await shown(`${sheet}-empty`);
    } else {
        expect(writeRecordingFile).not.toHaveBeenCalled();
        expect(disk).toBe(original);
    }
});

it('shows the newer recording after a refused save, and removes an answer from that one', async () => {
    const entry = (path: string) => ({ request: { method: 'GET', url: `https://maps.example${path}` }, response: { status: 200, headers: [], content: { text: path } } });
    const har = (...paths: string[]) => JSON.stringify({ log: { entries: paths.map(entry) } });
    let disk = har('/first', '/second');
    const writeRecordingFile = vi.fn(async (_path: string, text: string, expectedHash: string) => {
        if (expectedHash !== readText(disk).hash) return { success: false as const, kind: 'conflict' as const, error: 'hash_mismatch', errorCode: 'hash_mismatch' };
        disk = text;
        return { success: true as const, hash: readText(disk).hash };
    });
    await open(suite(setup(outside([MAPS]), browser), test), { sources: sources({ readFile: async () => readText(disk), writeRecordingFile }) });
    await press('start-services');
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    await press(`${sheet}-answer-1`);
    disk = har('/added', '/first', '/second');
    await press(`${sheet}-done`);

    await said(`${sheet}-list`, '/added');
    await said(`${sheet}-write-failed`, 'The answers changed meanwhile. Choose again which to leave out.');
    for (const row of [0, 1, 2]) await ticked(`${sheet}-answer-${row}`, true);
    expect(disk).toBe(har('/added', '/first', '/second'));

    await press(`${sheet}-answer-2`);
    await gone(`${sheet}-write-failed`);
    await shown(`${sheet}-changes-file`);
    await press(`${sheet}-done`);
    await gone(sheet);
    expect(JSON.parse(disk)).toEqual(JSON.parse(har('/added', '/first')));
});

it.each(['file', 'account', 'viewer'] as const)('says before Done that it changes the project only when it does: %s answers', async kept => {
    const service = kept === 'account' ? { ...WAITING, answers: [{ method: 'GET', path: '/tile', headers: {}, status: 200 }] } : MAPS;
    await open(suite(setup(outside([service]), browser), test), { editable: kept !== 'viewer' });
    await press('start-services');
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    const line = `${sheet}-changes-file`;
    await shown(`${sheet}-list`);
    expect(find(line)).toBeNull();
    if (kept === 'viewer') {
        await act(async () => document.querySelector<HTMLElement>(`[data-testid="${sheet}-list"]`)?.click());
        expect(find(`${sheet}-answer-0`)).toBeNull();
        expect(find(line)).toBeNull();
        return;
    }
    await press(`${sheet}-answer-0`);
    await ticked(`${sheet}-answer-0`, false);
    if (kept === 'account') {
        expect(find(line)).toBeNull();
        return;
    }
    await shown(line);
    await press(`${sheet}-answer-0`);
    await gone(line);
});

it.each(['same bytes', 'different bytes', 'pending'] as const)('handles a recording reread with %s and an unticked answer', async scenario => {
    const file = MAPS.recordingFile!;
    const entry = (path: string, body: string) => ({
        request: { method: 'GET', url: `https://maps.example${path}` },
        response: { status: 200, headers: [], content: { text: body } },
    });
    const first = entry('/tile', 'first');
    const second = entry('/tile', 'second');
    const contents = (...entries: ReturnType<typeof entry>[]) => {
        const text = JSON.stringify({ log: { entries } });
        return { text, hash: computeSha256HexDigest(new TextEncoder().encode(text)) };
    };
    const original = contents(first, second);
    const reread = createDeferred<typeof original>();
    let rereading = false;
    const writeRecordingFile = vi.fn(async () => ({ success: true as const, hash: contents(first).hash }));
    const { says } = await recording(MAPS, {
        readFile: async () => rereading ? reread.promise : original,
        writeRecordingFile,
    }, { id: 'recorded', state: 'succeeded', serviceId: MAPS.id, startedHere: false, recording: { status: 'saved', file, serviceId: MAPS.id, count: 2 } });

    await press('start-services');
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    await press(`${sheet}-answer-1`);
    expect((await shown(`${sheet}-answer-0`)).getAttribute('aria-checked')).toBe('true');
    expect((await shown(`${sheet}-answer-1`)).getAttribute('aria-checked')).toBe('false');
    rereading = true;
    await says({ id: 'ordinary', state: 'running', recording: undefined });
    await shown(`${sheet}-loading`);
    if (scenario === 'pending') {
        expect((await shown(`${sheet}-done`)).getAttribute('aria-disabled')).toBe('true');
        await press(`${sheet}-done`);
        await shown(sheet);
        expect(writeRecordingFile).not.toHaveBeenCalled();
        await act(async () => reread.resolve(original));
        expect((await shown(`${sheet}-done`)).getAttribute('aria-disabled')).not.toBe('true');
        return;
    }

    const replacement = contents(entry('/new-tile', 'new'));
    await act(async () => reread.resolve(scenario === 'same bytes' ? original : replacement));
    if (scenario === 'different bytes') {
        await said(`${sheet}-write-failed`, 'The answers changed meanwhile. Choose again which to leave out.');
        await said(`${sheet}-list`, '/new-tile');
        expect((await shown(`${sheet}-answer-0`)).getAttribute('aria-checked')).toBe('true');
        await press(`${sheet}-done`);
        await gone(sheet);
        expect(writeRecordingFile).not.toHaveBeenCalled();
        return;
    }
    expect((await shown(`${sheet}-answer-0`)).getAttribute('aria-checked')).toBe('true');
    expect((await shown(`${sheet}-answer-1`)).getAttribute('aria-checked')).toBe('false');
    await press(`${sheet}-done`);
    await gone(sheet);
    expect(writeRecordingFile).toHaveBeenCalledExactlyOnceWith(file, contents(first).text, original.hash);
});

it('keeps an unticked inline answer when the service name changes', async () => {
    const answers = ['/first', '/second'].map(path => ({ method: 'GET', path, headers: {}, status: 200 }));
    const service = { ...WAITING, answers };
    const { store, services } = await recording(service);
    await press('start-services');
    await press(`${ROW}-answers`);
    const sheet = `${ROW}-saved`;
    await press(`${sheet}-answer-1`);
    await act(async () => store.set(setSuiteOutsideServices(store.get(), [{ ...service, name: 'New name' }])));
    expect((await shown(`${sheet}-answer-1`)).getAttribute('aria-checked')).toBe('false');
    await press(`${sheet}-done`);
    await gone(sheet);
    expect(services()[0]).toMatchObject({ name: 'New name', answers: [answers[0]] });
});

it('holds Record for every service until the first inline recording has been imported', async () => {
    // Both let through what they have no answer for, so neither stands in the other's way.
    const maps: BrowserRequestServiceV1 = { ...WAITING, unanswered: 'pass' };
    const { says, start, store, services } = await recording(maps, { readCheckoutRoot: async () => null });
    const mail = { ...maps, id: 'mail', name: 'Mail', origins: ['https://mail.example'] };
    await act(async () => store.set(setSuiteOutsideServices(store.get(), [maps, mail])));
    await press('start-services');
    await press(`${ROW}-record`);
    await says({ state: 'succeeded', recording: { status: 'recording', count: 1 }, inline: { service: maps } });
    await shown(`${ROW}-recording`);
    await gone(`${ROW}-record`);
    expect(find(`${ROW}-unsaved`)).toBeNull();
    const mailButton = 'start-services-sheet-service:mail-record';
    expect((await shown(mailButton)).getAttribute('aria-disabled')).toBe('true');
    await press(mailButton);
    expect(start).toHaveBeenCalledTimes(1);

    // Home has dropped the compact status. The exact invocation read is still pending.
    await says({ recording: undefined });
    expect((await shown(`${ROW}-recording`)).textContent).toBe('Recording on a live run of Nightly');
    expect((await shown(mailButton)).getAttribute('aria-disabled')).toBe('true');
    const answers = [{ method: 'GET', path: '/first', query: '', headers: {}, status: 200 }];
    await says({ inline: { service: maps, result: { kind: 'suite-answer-recording.v1', serviceId: 'maps', answers } } });
    await gone(`${ROW}-recording`);
    expect(services()[0]?.answers).toEqual(answers);
    await press(mailButton);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]?.[0].serviceId).toBe('mail');
});

it('can record again after reopening when the previous passed Run never published an end', async () => {
    const pending = { id: 'first', state: 'succeeded', recording: { status: 'recording', count: 1 }, serviceId: 'maps' } as const;
    const first = await recording(WAITING, {}, { ...pending, startedHere: true });
    await press('start-services');
    await shown(`${ROW}-recording`);
    await gone(`${ROW}-record`);
    expect(first.start).not.toHaveBeenCalled();
    await act(async () => root.render(null));

    const reopened = await recording(WAITING, {}, { ...pending, startedHere: false });
    await press('start-services');
    await gone(`${ROW}-recording`);
    expect(find(`${ROW}-unsaved`)).toBeNull();
    await press(`${ROW}-record`);
    expect(reopened.start).toHaveBeenCalledTimes(1);
});

it.each(['changed while recording', 'undone after import'] as const)('leaves inline answers %s', async which => {
    const { says, store, services } = await recording(WAITING, { readCheckoutRoot: async () => null });
    await press('start-services');
    await press(`${ROW}-record`);
    await shown(`${ROW}-recording`);
    await says({ recording: { status: 'recording', count: 1 }, inline: { service: WAITING } });
    await says({ state: 'succeeded' });
    expect(find(`${ROW}-unsaved`)).toBeNull();
    await shown(`${ROW}-recording`);
    const changed = { ...WAITING, name: 'Updated Maps' };
    if (which === 'changed while recording') {
        await act(async () => store.set(setSuiteOutsideServices(store.get(), [changed])));
    }
    const result = () => ({ kind: 'suite-answer-recording.v1' as const, serviceId: 'maps', answers: [
        { method: 'GET', path: '/tile', headers: {}, status: 200 },
    ] });
    await says({ recording: undefined, inline: { service: WAITING, result: result() } });
    if (which === 'changed while recording') {
        await said(`${ROW}-unsaved`, 'You changed this service while it was recording, so the new answers weren’t used');
        expect(services()).toEqual([changed]);
    } else {
        expect(services()[0]?.answers).toHaveLength(1);
        await act(async () => store.set(setSuiteOutsideServices(store.get(), [WAITING])));
        await says({ inline: { service: WAITING, result: result() } });
        expect(services()).toEqual([WAITING]);
    }
});

const UNSAVED = [
    ['failed', 'browser_har_run_did_not_pass', 'The new recording wasn’t saved, because the run didn’t pass'],
    ['cancelled', 'browser_har_run_did_not_pass', 'The new recording wasn’t saved, because the run was stopped'],
    ['succeeded', 'browser_har_no_answers', 'The run passed, but the app never asked Maps, so there was nothing new to save'],
    ['interrupted', 'browser_har_recording_lost', 'The new recording was lost, so nothing was saved'],
    ['succeeded', 'disk_full', 'The run passed, but its new answers couldn’t be saved'],
    ['succeeded', 'browser_har_answers_withheld', 'The run passed, but its new answers couldn’t be saved · Answers left out: 2'],
    ['succeeded', 'workflow_suite_answers_too_large', 'The new answers are too large to keep in the suite'],
] as const;
const FILE_CHANGED = ['succeeded', 'hash_mismatch', 'The run passed, but the file changed in the meantime, so the new recording wasn’t saved. Your file stays as it is'] as const;

it.each([...UNSAVED, FILE_CHANGED])('says why a run that %s (%s) left no answers, and offers to record again', async (state, errorCode, reason) => {
    const { says, services } = await recording(WAITING);
    await press('start-services');
    await press(`${ROW}-record`);
    await says({ state, recording: { status: 'unsaved', count: 2, errorCode } });
    expect((await shown(`${ROW}-unsaved`)).textContent).toBe(reason);
    expect(services()).toEqual([WAITING]);
    await shown(`${ROW}-record`);
    expect(find(`${ROW}-stop`)).toBeNull();
});

it.each([...UNSAVED.map(([state, errorCode, reason]) => [state, errorCode, `${reason} · Earlier answers stay`] as const), FILE_CHANGED])(
    'says beside the saved answers that the new recording of a run that %s (%s) left them as they are', async (state, errorCode, reason) => {
        const { says, services } = await recording(MAPS);
        await press('start-services');
        await press(`${ROW}-answers`);
        await press(`${ROW}-saved-record`);
        await says({ state, recording: { status: 'unsaved', count: 2, errorCode } });
        expect((await shown(`${ROW}-unsaved`)).textContent).toBe(reason);
        expect(find(ROW)?.textContent).toContain('1 saved answer');
        expect(services()).toEqual([MAPS]);
    });

it.each(['passThrough', 'block'] as const)('says why nothing was saved for a service that was set to %s while it recorded', async mode => {
    const { says, services } = await recording(WAITING);
    await press('start-services');
    await press(`${ROW}-record`);
    await shown(`${ROW}-recording`);
    await press(`${ROW}-mode`);
    await choose(mode);
    await gone('dropdown-option-file');
    await says({ state: 'cancelled', recording: { status: 'unsaved', count: 2, errorCode: 'browser_har_run_did_not_pass' } });
    expect((await shown(`${ROW}-unsaved`)).textContent).toBe('The new recording wasn’t saved, because the run was stopped');
    expect(find(ROW)?.textContent).toContain(mode === 'block' ? 'Requests fail at once during a run' : 'Real requests, as in the app');
    expect(services()).toEqual([{ ...WAITING, mode }]);
});

it.each(['suite', 'checkout'] as const)('says that the new answers in the %s were not used once the service is Live', async kept => {
    const { says, services } = await recording(WAITING, { readCheckoutRoot: async () => kept === 'suite' ? null : '/checkout', readRecordingHash: async () => 'absent' });
    await press('start-services');
    await press(`${ROW}-record`);
    await shown(`${ROW}-recording`);
    await press(`${ROW}-mode`);
    await choose('passThrough');
    await gone('dropdown-option-file');
    await says(kept === 'suite'
        ? { state: 'succeeded', recording: undefined, inline: { service: WAITING, result: { kind: 'suite-answer-recording.v1', serviceId: 'maps', answers: [{ method: 'GET', path: '/tile', headers: {}, status: 200 }] } } }
        : { state: 'succeeded', recording: { status: 'saved', count: 1, serviceId: 'maps', file: '.happier/recordings/maps.har' } });
    await said(`${ROW}-unsaved`, 'You changed this service while it was recording, so the new answers weren’t used');
    expect(services()).toEqual([{ ...WAITING, mode: 'passThrough' }]);
});

it('says before a recording which other service would stop the run, and records once that one is Live', async () => {
    const { start, store } = await recording(WAITING);
    const mail: BrowserRequestServiceV1 = { ...WAITING, id: 'mail', name: 'Mail', origins: ['https://mail.example'] };
    const mailRow = 'start-services-sheet-service:mail';
    await act(async () => store.set(setSuiteOutsideServices(store.get(), [WAITING, mail])));
    await press('start-services');
    expect((await shown(`${ROW}-record`)).getAttribute('aria-disabled')).toBe('true');
    expect((await shown(`${ROW}-blocked`)).textContent).toBe('To record, set Mail to Live first. It has no saved answers yet');
    expect(find(`${mailRow}-blocked`)?.textContent).toBe('To record, set Maps to Live first. It has no saved answers yet');
    await press(`${ROW}-record`);
    expect(start).not.toHaveBeenCalled();

    await press(`${mailRow}-mode`);
    await choose('passThrough');
    await gone('dropdown-option-file');
    await gone(`${ROW}-blocked`);
    await press(`${ROW}-record`);
    await shown(`${ROW}-recording`);
    expect(start).toHaveBeenCalledTimes(1);
});

it('holds back Record again for the same reason, and not for a service that has answers or lets requests through', async () => {
    const { start, store } = await recording(MAPS);
    const other = (id: string, name: string, over: Partial<BrowserRequestServiceV1> = {}): BrowserRequestServiceV1 => ({ ...WAITING, id, name, origins: [`https://${id}.example`], ...over });
    const fine = [other('pay', 'Pay', { answers: [{ method: 'GET', path: '/pay', headers: {}, status: 200 }] }), other('file', 'File', { recordingFile: 'tests/file.har' }), other('open', 'Open', { unanswered: 'pass' })];
    await act(async () => store.set(setSuiteOutsideServices(store.get(), [MAPS, ...fine, other('mail', 'Mail'), other('rates', 'Rates')])));
    await press('start-services');
    await press(`${ROW}-answers`);
    expect((await shown(`${ROW}-saved-record`)).getAttribute('aria-disabled')).toBe('true');
    expect((await shown(`${ROW}-saved-blocked`)).textContent).toBe('To record, set Mail and Rates to Live first. They have no saved answers yet');

    await act(async () => store.set(setSuiteOutsideServices(store.get(), [MAPS, ...fine])));
    await gone(`${ROW}-saved-blocked`);
    await press(`${ROW}-saved-record`);
    await shown(`${ROW}-recording`);
    expect(start).toHaveBeenCalledTimes(1);
});

it('answers from a file of the project the person chooses, as it does after a recording', async () => {
    const file = 'tests/fixtures/maps.har';
    let picked: string | null = null;
    const store = await open(suite(setup(outside([{ id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'passThrough' }]), browser), test),
        { sources: sources({ chooseFile: async () => picked }) });
    const services = () => readSuiteStartingState(store.get()).services;
    await press('start-services');
    await press(`${ROW}-mode`);
    await choose('file');
    await gone('dropdown-option-file');
    // Closing the picker leaves the service as it was.
    expect(services()).toEqual([expect.objectContaining({ mode: 'passThrough' })]);

    picked = file;
    await press(`${ROW}-mode`);
    await choose('file');
    await shown(`${ROW}-answers`);
    expect(find(ROW)?.textContent).toContain('1 saved answer');
    expect(services()).toEqual([{ id: 'maps', name: 'Maps', origins: ['https://maps.example'], mode: 'answers', recordingFile: file }]);
    expect(readSuiteStartingState(await reopen(store.get())).services).toEqual(services());
});

it('stops saying why a recording was not saved once the person has chosen a file instead', async () => {
    const { says, services } = await recording(WAITING, { chooseFile: async () => 'tests/fixtures/maps.har' });
    await press('start-services');
    await press(`${ROW}-record`);
    await says({ state: 'failed', recording: { status: 'unsaved', count: 2, errorCode: 'browser_har_run_did_not_pass' } });
    await shown(`${ROW}-unsaved`);
    await press(`${ROW}-mode`);
    await choose('file');
    await shown(`${ROW}-answers`);
    expect(services()).toEqual([{ ...WAITING, recordingFile: 'tests/fixtures/maps.har' }]);
    expect(find(`${ROW}-unsaved`)).toBeNull();
});

it('asks where the suite runs before a file of the project can be chosen', async () => {
    await open(suite(setup(outside([MAPS]), browser), test), { sources: null });
    await press('start-services');
    await press(`${ROW}-mode`);
    expect((await option('file')).textContent).toContain('Choose where the suite runs first');
});

it('records again only over the file it saw, and reads the new answers from it', async () => {
    let hash = 'b'.repeat(64);
    let size = 1;
    const readCheckoutRoot = vi.fn(async () => null);
    const { start, says, services } = await recording(MAPS, { readCheckoutRoot, readRecordingHash: async () => hash,
        readFile: async () => readText(JSON.stringify({ log: { entries: Array.from({ length: size }, () => ({ request: { method: 'GET', url: 'https://maps.example/tile' }, response: { status: 200, content: { size: 1 } } })) } })) });
    await press('start-services');
    await press(`${ROW}-answers`);
    await press(`${ROW}-saved-record`);
    await gone(`${ROW}-saved`);
    await shown(`${ROW}-recording`);
    expect(readSuiteStartingState({ ...start.mock.calls[0]![0].definition, draftId: 'run', name: '' }).services[0]?.record).toEqual({ file: MAPS.recordingFile, expectedHash: hash });
    expect(readCheckoutRoot).not.toHaveBeenCalled();
    size = 3;
    hash = 'c'.repeat(64);
    await says({ state: 'succeeded', recording: { status: 'saved', count: 3, serviceId: 'maps', file: MAPS.recordingFile! } });
    await vi.waitFor(async () => { await act(async () => {}); expect(find(ROW)?.textContent).toContain('3 saved answers'); });
    expect(services()).toEqual([MAPS]);

    // The answers from before stay in sight when a later recording leaves nothing.
    await press(`${ROW}-answers`);
    await press(`${ROW}-saved-record`);
    await says({ id: 'next', state: 'failed', recording: { status: 'unsaved', count: 0, errorCode: 'browser_har_run_did_not_pass' } });
    expect((await shown(`${ROW}-unsaved`)).textContent).toContain('didn’t pass');
    expect(find(ROW)?.textContent).toContain('3 saved answers');
});

it('takes the answers of a run that passed while the page was closed, unless the person has chosen otherwise since', async () => {
    const saved = { id: 'before', state: 'succeeded', serviceId: 'maps', startedHere: false,
        recording: { status: 'saved', count: 2, serviceId: 'maps', file: '.happier/recordings/maps.har' } } as const;
    const waiting = await recording(WAITING, {}, saved);
    expect(waiting.services()).toEqual([MAPS]);
    const live = await recording({ ...WAITING, mode: 'passThrough' }, {}, saved);
    expect(live.services()).toEqual([{ ...WAITING, mode: 'passThrough' }]);
});

it('says why nothing was started', async () => {
    const { start } = await recording(WAITING, { readRecordingHash: async () => { throw new Error('The computer is offline'); } });
    await press('start-services');
    await press(`${ROW}-record`);
    await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('Request failed.'); });
    expect(start).not.toHaveBeenCalled();
});

it('keeps the way to name a file for a suite no run can record for', async () => {
    await open(suite(setup(outside([WAITING]), browser), test));
    await press('start-services');
    await shown(`${ROW}-file`);
    expect(find(`${ROW}-record`)).toBeNull();
});

it('shows what the last run reached beside the services of the suite, and takes one in only with a choice other than Live', async () => {
    const seen = ['rates', 'crash'].map(id => ({ id: `observed:${id}`, name: `${id}.example`, origins: [`https://${id}.example`], mode: 'passThrough' as const }));
    const { store, services } = await recording(MAPS, {}, null, seen);
    const [rates, crash] = seen.map(({ id }) => `start-services-sheet-service:${id}`) as [string, string];
    expect((await shown('start-services')).textContent).toBe('Maps faked');
    await press('start-services');
    expect((await shown(rates)).textContent).toBe('rates.exampleReal requests, as in the appLive');
    expect(document.body.textContent).toContain('From the requests of the last run');
    await press(`${rates}-mode`);
    await option('file');
    expect(find('dropdown-option-remove')).toBeNull();
    await choose('passThrough');
    await gone('dropdown-option-file');
    expect(services()).toEqual([MAPS]);

    await press(`${rates}-mode`);
    await choose('answers');
    await gone('dropdown-option-file');
    await press(`${crash}-mode`);
    await choose('block');
    await gone('dropdown-option-file');
    const chosen = [MAPS, { ...seen[0], mode: 'answers' }, { ...seen[1], mode: 'block' }];
    expect(services()).toEqual(chosen);
    await shown(`${rates}-record`);
    expect(document.body.textContent).not.toContain('From the requests of the last run');
    expect(readSuiteStartingState(await reopen(store.get())).services).toEqual(chosen);
    // Now it is the suite's own, and can leave it again.
    await press(`${crash}-mode`);
    await choose('remove');
    await vi.waitFor(async () => { await act(async () => {}); expect(find(crash)?.textContent).toContain('Live'); });
    expect(services()).toEqual(chosen.slice(0, 2));
});

it('fills the sheet of a suite without services from its last run, and gives one of them a test key', async () => {
    const seen = [{ id: 'observed:pay', name: 'pay.example', origins: ['https://pay.example:8443'], mode: 'passThrough' as const }];
    const store = await open(suite(setup(APP, browser), test), { answerRuns: { latest: null, outsideServices: seen, start: async () => {}, cancelStart: null, stop: async () => {} } });
    await press('start-add');
    await choose('services');
    const pay = 'start-services-service:observed:pay';
    expect((await shown(pay)).textContent).toContain('pay.example:8443Real requests');
    expect(find('start-services-empty')).toBeNull();
    await press(`${pay}-mode`);
    await choose('test');
    await press(`${pay}-test-given.trigger`);
    await choose('pay-sandbox');
    await press(`${pay}-test-variable.trigger`);
    await choose('PAY_KEY');
    await press(`${pay}-test-use`);
    await gone(`${pay}-test-use`);
    expect(readSuiteStartingState(await reopen(store.get())).services).toEqual([{ ...seen[0], launch: { mode: 'test', variable: 'PAY_KEY', secret: { ref: 'pay-sandbox' } } }]);
});

const PAY: BrowserRequestServiceV1 = { id: 'pay', name: 'Pay', origins: ['https://pay.example'], mode: 'passThrough' };
const MAIL: BrowserRequestServiceV1 = { id: 'mail', name: 'Mail', origins: ['https://mail.example'], mode: 'passThrough' };
const APP: WorkflowBlock = { kind: 'action', id: 'app', name: 'shop-web', actionId: 'localServices.launcher.start', input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } };
const row = (id: string) => `start-services-sheet-service:${id}`;
const says = (id: string, text: string) => vi.waitFor(async () => { await act(async () => {}); expect(find(id)?.textContent).toContain(text); });
const appInput = (draft: Draft) => { const found = readSuiteStartingState(draft).moments.find(step => step.block.id === 'app')?.block; return found?.kind === 'action' ? found.input : {}; };

it('gives the app a test key by the name of its Saved Secret, keeps it after a reopen, changes it and takes it back', async () => {
    const store = await open(suite(setup(APP, outside([PAY]), browser), test));
    await press('start-services');
    await press(`${row('pay')}-mode`);
    await choose('test');
    expect((await shown(`${row('pay')}-test-use`)).getAttribute('aria-disabled')).toBe('true');
    await press(`${row('pay')}-test-given.trigger`);
    await choose('pay-sandbox');
    await press(`${row('pay')}-test-variable.trigger`);
    await choose('PAY_KEY');
    await press(`${row('pay')}-test-use`);
    await gone(`${row('pay')}-test`);
    await says(row('pay'), 'Sandbox key from Saved Secrets, Pay sandbox');
    await says('start-services', 'Pay test mode');
    const reopened = await reopen(store.get());
    expect(readSuiteStartingState(reopened).services).toEqual([{ ...PAY, launch: { mode: 'test', variable: 'PAY_KEY', secret: { ref: 'pay-sandbox' } } }]);

    // Choosing it once more is how the person changes which key it is.
    await press(`${row('pay')}-mode`);
    await choose('test');
    await says(`${row('pay')}-test-given`, 'Pay sandbox');
    await press(`${row('pay')}-test-given.trigger`);
    await choose('rates-trial');
    await press(`${row('pay')}-test-use`);
    await says(row('pay'), 'Rates trial');
    await press(`${row('pay')}-mode`);
    await choose('passThrough');
    await says(row('pay'), 'Real requests, as in the app');
    expect(appInput(await reopen(store.get()))).toEqual(APP.kind === 'action' ? APP.input : null);
});

it('catches the mail of one service with a service of the project that already runs', async () => {
    const store = await open(suite(setup(APP, outside([PAY, MAIL]), browser), test));
    await press('start-services');
    await press(`${row('mail')}-mode`);
    await choose('caught');
    await says(`${row('mail')}-caught-given`, 'mailpit');
    await says(`${row('mail')}-caught-variable`, 'SMTP_URL');
    expect((await shown(`${row('mail')}-caught`)).textContent).not.toMatch(/port|1025/iu);
    await press(`${row('mail')}-caught-use`);
    await says(row('mail'), 'mailpit, a project service, catches every email. Nothing is sent');
    await says('start-services', 'Mail caught');
    expect(readSuiteStartingState(await reopen(store.get())).services).toEqual([PAY, { ...MAIL, mode: 'block', launch: { mode: 'caught', variable: 'SMTP_URL', serviceId: INBOX } }]);
    await press(`${row('pay')}-mode`);
    const other = await option('caught');
    expect(other.textContent).toContain('Another service is already caught locally');
    await act(async () => other.click());
    expect(find(`${row('pay')}-caught`)).toBeNull();
});

it.each<[string, readonly WorkflowBlock[], Partial<Sources>, string, string]>([
    ['no app to give it to', [], {}, 'Add the service that starts your app first', 'Add the service that starts your app first'],
    ['settings from another step', [{ ...APP, input: { ...(APP.kind === 'action' ? APP.input : {}), testSecrets: literal({ v: 1, bindings: { OTHER: { ref: 'other' } } }) } } as WorkflowBlock], {}, 'already gets its settings from another step', 'already gets its settings from another step'],
    ['nothing in the project', [APP], { readProjectVariables: async () => ({ secrets: [], config: [] }), readProjectServices: async () => [] }, 'Needs a secret variable for Pay', 'Needs a project service that stands in for Pay'],
    ['no key and no mail variable', [APP], { readProjectVariables: async () => ({ secrets: ['PAY_KEY'], config: [] }), readSavedSecrets: async () => [] }, 'Needs a test key for Pay in Saved Secrets', 'Needs a variable for the mail server'],
])('says in the menu what test mode and catching still need: %s', async (_name, blocks, over, forTest, forCaught) => {
    const draft = suite(setup(...blocks, outside([PAY]), browser), test);
    const store = await open(draft, { sources: sources(over) });
    await press('start-services');
    await press(`${row('pay')}-mode`);
    await says('dropdown-option-test', forTest);
    await says('dropdown-option-caught', forCaught);
    await choose('test');
    expect(find(`${row('pay')}-test`)).toBeNull();
    expect(store.get()).toBe(draft);
});

const given = () => trySetSuiteOutsideServices(suite(setup(APP, outside([PAY, MAIL]), browser), test), [
    { ...PAY, launch: { mode: 'test', variable: 'PAY_KEY', secret: { ref: 'pay-sandbox' } } },
    { ...MAIL, mode: 'block', launch: { mode: 'caught', variable: 'SMTP_URL', serviceId: INBOX } }]).draft;

it('adds a service beside one in test mode and one whose mail is caught, and refuses only an address that is taken', async () => {
    const store = await open(given());
    await press('start-services');
    await press('start-services-sheet-add');
    await type('start-services-sheet-new-name', 'Rates');
    await type('start-services-sheet-new-address', PAY.origins[0]!);
    await press('start-services-sheet-new-add');
    expect(find('start-services-sheet-new')).not.toBeNull();
    expect(readSuiteStartingState(store.get()).services).toHaveLength(2);
    await type('start-services-sheet-new-address', 'rates.example');
    await press('start-services-sheet-new-add');
    await gone('start-services-sheet-new');
    expect(readSuiteStartingState(await reopen(store.get())).services).toMatchObject([
        { id: PAY.id, launch: { mode: 'test' } }, { id: MAIL.id, launch: { mode: 'caught' } },
        { name: 'Rates', origins: ['https://rates.example'], mode: 'passThrough' }]);
});

it('says when the key or the mail service a suite was given is no longer there', async () => {
    await open(given(), { sources: sources({ readSavedSecrets: async () => [], readProjectServices: async () => [] }) });
    await press('start-services');
    await says(row('pay'), 'Its test key isn’t in your Saved Secrets');
    await says(row('mail'), 'isn’t in this project');
});

it('names to a person who cannot edit the services that test mode and catching stand for', async () => {
    await open(given(), { editable: false });
    await says('start-services', 'Pay test mode · Mail caught');
});

it('asks again for names it could not read, and never takes a choice before they are there', async () => {
    let reachable = false;
    await open(suite(setup(APP, outside([PAY]), browser), test), { sources: sources({ readSavedSecrets: async () => {
        if (!reachable) throw new Error('offline');
        return [{ name: 'Pay sandbox', secret: { ref: 'pay-sandbox' } }];
    } }) });
    await press('start-services');
    await press(`${row('pay')}-mode`);
    await choose('test');
    const failed = await shown(`${row('pay')}-test-failed`);
    expect(find(`${row('pay')}-test-use`)?.getAttribute('aria-disabled')).toBe('true');
    reachable = true;
    await act(async () => { failed.querySelector<HTMLElement>('[role="button"], button')!.click(); });
    await says(`${row('pay')}-test-given`, 'Pay sandbox');
});

const starts = (id: string, targetId = `project-service:${id}`): WorkflowBlock => ({ ...APP, id, name: id, input: { ...(APP.kind === 'action' ? APP.input : {}), targetId: literal(targetId) } } as WorkflowBlock);
const KEEP = 'Start it before the app, or keep it running';

it('asks once which of the services a suite starts is the app, chooses none beforehand and remembers the answer', async () => {
    const store = await open(suite(setup(starts('worker'), APP, outside([PAY]), browser), test));
    await press('start-services');
    await press(`${row('pay')}-mode`);
    await choose('test');
    await press(`${row('pay')}-test-given.trigger`);
    await choose('pay-sandbox');
    await press(`${row('pay')}-test-variable.trigger`);
    await choose('PAY_KEY');
    expect((await shown(`${row('pay')}-test-app-step`)).textContent).toContain('Which one is the app?');
    expect(find(`${row('pay')}-test-app-step`)?.textContent).not.toMatch(/worker|shop-web/u);
    expect(find(`${row('pay')}-test-use`)?.getAttribute('aria-disabled')).toBe('true');
    await press(`${row('pay')}-test-app-step.trigger`);
    expect((await option('worker')).textContent).toBe('worker');
    await choose('app');
    await press(`${row('pay')}-test-use`);
    await gone(`${row('pay')}-test-use`);
    await says(row('pay'), 'Pay sandbox');
    expect(appInput(await reopen(store.get()))).toHaveProperty('testSecrets');

    await press(`${row('pay')}-mode`);
    await choose('test');
    await says(`${row('pay')}-test-given`, 'Pay sandbox');
    expect(find(`${row('pay')}-test-app-step`)).toBeNull();
});

it('takes the mail service the suite starts before the app, without asking or warning', async () => {
    const store = await open(suite(setup(starts('mailpit', INBOX), APP, outside([MAIL]), browser), test));
    await press('start-services');
    await press(`${row('mail')}-mode`);
    await choose('caught');
    await says(`${row('mail')}-caught-given`, 'mailpit');
    expect(find(`${row('mail')}-caught-app-step`)).toBeNull();
    expect(document.body.textContent).not.toContain(KEEP);
    await press(`${row('mail')}-caught-use`);
    await says(row('mail'), 'mailpit, a project service');
    expect(appInput(await reopen(store.get()))).toHaveProperty('testInbox');
});

it.each([['the suite does not start', [APP]], ['the suite starts after the app', [APP, starts('mailpit', INBOX)]]])('says to start or keep the mail service %s', async (_name, blocks) => {
    await open(suite(setup(...blocks, outside([MAIL]), browser), test));
    await press('start-services');
    await press(`${row('mail')}-mode`);
    await choose('caught');
    await says(`${row('mail')}-caught-given`, 'mailpit');
    expect(document.body.textContent).toContain(KEEP);
});

it('asks which service gets the new database, among those that start before the tests', async () => {
    const store = await open(suite(setup(starts('worker'), APP, browser), test), { sources: sources({ readDatabases: async () => [{ environmentId: 'qa', targetLinkId: 'ledger', name: 'ledger-db', platform: 'Neon' }],
        readDatabaseParents: async () => ({ linkedParentId: 'main', branches: [{ branchId: 'main', name: 'main' }], nextCursor: null }) }) });
    await press('start-add');
    await choose('data');
    await choose('branch');
    expect((await shown('start-branch-app-step')).textContent).toContain('Which one is the app?');
    expect(find('start-branch-use')?.getAttribute('aria-disabled')).toBe('true');
    await press('start-branch-app-step.trigger');
    await choose('app');
    await press('start-branch-use');
    await gone('start-branch');
    const saved = await reopen(store.get());
    expect(readSuiteStartingState(saved).data).toMatchObject({ kind: 'branch', link: { targetLinkId: 'ledger' } });
    expect(appInput(saved)).toHaveProperty('environmentBindings');
    expect(readSuiteStartingState(saved).moments.find(step => step.block.id === 'worker')?.block).toEqual(starts('worker'));
});
