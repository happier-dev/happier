import type { WorkflowActionLeafV1, WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { presentBrowserLoginImportSheet } from '@/components/browser/profile/BrowserLoginImportSheet';
import { useControlledWorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import type { SuiteStartingStateSources } from '@/components/workflows/suite/suiteStartingStateSources';
import type { SuiteAnswerRun, SuiteAnswerRuns } from '@/components/workflows/suite/useSuiteAnswerRecording';
import { SuiteStartingStateSection } from '@/components/workflows/suite/WorkflowSuiteStartingState';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowEditorDraft, type WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { answerSignInImport } from './signInImportSpecimenAnswers';

type Binding = WorkflowActionLeafV1['input'][string];
type Literal = Extract<Binding, { kind: 'literal' }>;
type Result = Extract<Binding, { kind: 'result' }>;
const literal = (value: Literal['value']): Literal => ({ kind: 'literal', value });
const result = (blockId: string, ...path: string[]): Result => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path });
const action = (id: string, actionId: string, input: WorkflowActionLeafV1['input'], name?: string): WorkflowBlock => ({ kind: 'action', id, actionId, input, ...(name ? { name } : {}) });
const workspace = literal({ serverId: 'home', workspaceId: 'shop', machineId: 'mac', rootPath: '/Users/sam/shop' });

const TESTS = ['Sign up', 'Checkout', 'Order history'];
const test = (id: string, name: string): WorkflowBlock => ({ kind: 'workflow', id, name, workflowRef: '00000000-0000-4000-8000-000000000001', input: {}, onFailure: { then: 'continue' } });
const script = (id: string, name: string, environmentBindings?: Binding) => action(id, 'projects.script.run',
    { workspace, selection: literal({ kind: 'named', name }), ...(environmentBindings ? { environmentBindings } : {}) }, name);
const app = (environmentBindings?: Binding) => action('shop-web', 'localServices.launcher.start', { machineId: literal('mac'), workspace, targetId: literal('project-service:shop'),
    ...(environmentBindings ? { environmentBindings } : {}) }, 'shop-web');
const browser = (profileId?: string) => action('open-shop', 'browser.view.open', { kind: literal('openView'), platform: literal('web'), viewId: literal('shop'), browserSessionId: literal('shop-run'),
    commandId: literal('open-shop'), target: literal({ kind: 'externalUrl', targetId: 'shop', url: 'http://localhost:5173/' }), engineOverride: literal('managed'),
    ...(profileId ? { profileId: literal(profileId) } : {}) }, 'Open the shop');
const ANSWER = { method: 'GET', path: '/maps/api/js', status: 200, headers: {}, body: { encoding: 'utf8', data: 'tile' } };
const rules = action('outside', 'browser.requestRules.set', { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: [
    { id: 'stripe', name: 'Stripe', origins: ['https://api.stripe.com'], mode: 'passThrough' },
    { id: 'maps', name: 'Google Maps', origins: ['https://maps.googleapis.com'], mode: 'answers', recordingFile: '.happier/recordings/checkout.har' },
    { id: 'rates', name: 'Exchange rates', origins: ['https://api.frankfurter.app'], mode: 'answers', answers: [ANSWER, { ...ANSWER, path: '/latest' }] },
    { id: 'mail', name: 'Postmark', origins: ['https://api.postmarkapp.com'], mode: 'answers' },
    { id: 'sentry', name: 'Sentry', origins: ['https://ingest.sentry.io'], mode: 'block' },
] }) });
const run = (id: string, command: string) => action(id, 'machines.command.run', { command: literal(command) });
const LOGIN = '00000000-0000-4000-8000-000000000002';
const login: WorkflowBlock = { ...test('login', 'Signing in as an accountant'), workflowRef: LOGIN } as WorkflowBlock;
const setup = (...body: WorkflowBlock[]): WorkflowBlock => ({ kind: 'group', purpose: 'setup', id: 'setup', body });
const DATABASE = { environmentId: literal('qa'), targetLinkId: literal('ledger-db') };

const BRANCH_SETUP = setup(action('create-db', 'happier.deploy.neon/actions/branches-create', DATABASE), script('seed', 'db:seed', result('create-db', 'environmentBindings')), app(result('create-db', 'environmentBindings')));
const BRANCH_END = [action('remove-db', 'happier.deploy.neon/actions/branches-delete', { ...DATABASE, correlation: result('setup', 'create-db', 'correlation'), branchId: result('setup', 'create-db', 'branchId') })];
const LOST_FILE = '.happier/recordings/lost.har';
const MAILBOX = `project-service:${'a'.repeat(64)}`;
const DB = `project-service:${'b'.repeat(64)}`;
const STRIPE = { id: 'stripe', name: 'Stripe', origins: ['https://api.stripe.com'] };
const EMAIL = { id: 'email', name: 'Email', origins: ['https://api.postmarkapp.com'] };
/** The services of the lab's sheet; what the app is given for two of them stands in the step that starts it. */
const outsideOf = (given: boolean, rates = true) => action('outside', 'browser.requestRules.set', { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: [
    { ...STRIPE, mode: 'passThrough' }, { ...EMAIL, mode: given ? 'block' : 'passThrough' },
    { id: 'maps', name: 'Google Maps', origins: ['https://maps.googleapis.com'], mode: 'answers', recordingFile: '.happier/recordings/checkout.har' },
    { id: 'sentry', name: 'Sentry', origins: ['https://ingest.sentry.io'], mode: 'block' },
    ...(rates ? [{ id: 'rates', name: 'Exchange rates', origins: ['https://api.frankfurter.app'], mode: 'passThrough' }] : []),
] }) });
const givenApp: WorkflowBlock = action('shop-web', 'localServices.launcher.start', { machineId: literal('mac'), workspace, targetId: literal('project-service:shop'),
    outsideServiceVariables: literal({ stripe: 'STRIPE_SECRET_KEY', email: 'SMTP_URL' }), testSecrets: literal({ v: 1, bindings: { STRIPE_SECRET_KEY: { ref: 'stripe-test' } } }),
    testInbox: literal({ serviceId: MAILBOX, variable: 'SMTP_URL' }) }, 'shop-web');
const SEEN: SuiteAnswerRuns['outsideServices'] = [{ id: 'seen-rates', name: 'api.frankfurter.app', origins: ['https://api.frankfurter.app'], mode: 'passThrough' }, { id: 'seen-fonts', name: 'fonts.gstatic.com', origins: ['https://fonts.gstatic.com'], mode: 'passThrough' }];
const POSTGRES = { kind: 'manifest', name: 'postgres' } as const;
const LOCAL_SETUP = setup(action('create-db', 'localServices.launcher.start', { machineId: literal('mac'), workspace, targetId: literal(DB),
    declaration: literal({ workspaceRefId: 'shop', selection: POSTGRES }), runDatabase: literal({ variable: 'DATABASE_URL' }) }),
    script('seed', 'db:seed', result('create-db', 'environmentBindings')), app(result('create-db', 'environmentBindings')), rules, browser('accountant'));
const LOCAL_DOWN = result('setup', 'create-db', 'correlation');
const LOCAL_END: WorkflowBlock[] = [{ kind: 'action', id: 'remove-db', actionId: 'localServices.actions.stopManaged', onlyWhen: { kind: 'exists', value: LOCAL_DOWN }, input: { machineId: literal('mac'), correlation: LOCAL_DOWN } }];
const DATABASES: Partial<SuiteStartingStateSources> = {
    readDatabaseServices: async () => ['postgres', 'reports', 'search'].map(name => ({ id: name, name, command: `docker compose up ${name}`, service: { kind: 'manifest', name } })),
    readRunDatabaseVariables: async () => ({ postgres: ['DATABASE_URL'], reports: ['REPORTS_URL', 'REPORTS_READ_URL'] }),
};
type Scene = Readonly<{ sources?: Partial<SuiteStartingStateSources>; blocks: readonly WorkflowBlock[]; seen?: SuiteAnswerRuns['outsideServices']; end?: readonly WorkflowBlock[]; answers?: SuiteAnswerRun }>;
const tests = TESTS.map((name, index) => test(`t${index}`, name));
/** Google Maps waits for its answers; `state` and `recording` say how far the Run that records them is. */
const recording = (state: SuiteAnswerRun['state'], outcome: SuiteAnswerRun['recording'], maps: Readonly<Record<string, Literal['value']>> = {}, ...others: readonly Literal['value'][]): Scene => ({
    blocks: [setup(script('seed', 'db:reset'), app(), action('outside', 'browser.requestRules.set', { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: [
        { id: 'stripe', name: 'Stripe', origins: ['https://api.stripe.com'], mode: 'passThrough' },
        { id: 'maps', name: 'Google Maps', origins: ['https://maps.googleapis.com'], mode: 'answers', ...maps }, ...others,
        { id: 'sentry', name: 'Sentry', origins: ['https://ingest.sentry.io'], mode: 'block' },
    ] }) }), browser('accountant')), ...tests],
    ...(outcome === undefined ? {} : { answers: { id: 'recorded', state, recording: outcome, serviceId: 'maps', startedHere: false } }),
});
const unsaved = (state: SuiteAnswerRun['state'], errorCode: string, maps?: Parameters<typeof recording>[2]) => recording(state, { status: 'unsaved', count: 4, errorCode }, maps);
const SCENES = {
    nothing: { blocks: tests },
    plain: { blocks: [setup(browser()), ...tests] },
    three: { blocks: [setup(script('seed', 'db:reset'), app(), rules, browser('accountant')), ...tests] },
    four: { blocks: [setup(app(), login, rules, browser('accountant')), { kind: 'loop', id: 'loop', repetition: { kind: 'items', items: literal(['desktop', 'phone']), execution: 'sequential', failurePolicy: 'collect_outcomes' },
        body: [{ kind: 'group', id: 'row', body: [{ ...setup(script('seed', 'db:reset')), id: 'row-setup' }, test('t0', 'Checkout')], always: [script('clear', 'uploads:clear')] }] }],
        end: [run('down', 'docker compose down'), action('note', 'notifications.send', {}, 'Tell the team')] },
    branch: { blocks: [BRANCH_SETUP, ...tests], end: BRANCH_END },
    local: { blocks: [LOCAL_SETUP, ...tests], end: LOCAL_END },
    localSeveral: { blocks: [setup(app(), browser('accountant')), ...tests], sources: DATABASES },
    localUnread: { blocks: [setup(app(), browser('accountant')), ...tests], sources: { readRunDatabaseVariables: async () => { throw new HappyError(t('common.requestFailed'), true, { code: 'server_unreachable' }); } } },
    branchScript: { blocks: [BRANCH_SETUP, ...tests.map((leaf, index): WorkflowBlock => ({ kind: 'group', id: `g${index}`, body: [{ ...setup(script(`fill${index}`, 'basket:fill')), id: `s${index}` }, leaf] }))], end: BRANCH_END },
    unreadable: { blocks: [setup(app(), action('outside', 'browser.requestRules.set', { browserSessionId: literal('shop-run'), rules: literal({ v: 1, services: [
        { id: 'maps', name: 'Google Maps', origins: ['https://maps.googleapis.com'], mode: 'answers', recordingFile: LOST_FILE }] }) }), browser()), ...tests] },
    oneTest: { blocks: [setup(app()), tests[0]!,
        { kind: 'group', id: 'own', body: [{ ...setup(script('fill', 'basket:fill'), script('coupon', 'coupons:add')), id: 'own-setup' }, test('own-test', 'Checkout with a saved card, a coupon and a second delivery address')], always: [script('empty', 'basket:clear')] },
        { kind: 'group', id: 'refund', body: [test('refund-test', 'Refund')], always: [script('undo', 'refunds:clear')] }, ...tests.slice(1)], end: [script('stop', 'services:stop')] },
    given: { blocks: [setup(script('seed', 'db:reset'), givenApp, outsideOf(true), browser('accountant')), ...tests] },
    seen: { blocks: [setup(script('seed', 'db:reset'), givenApp, outsideOf(true, false), browser('accountant')), ...tests], seen: SEEN.slice(0, 1) },
    seenOnly: { blocks: [setup(app(), browser('accountant')), ...tests], seen: SEEN },
    givenYet: { blocks: [setup(script('seed', 'db:reset'), app(), outsideOf(false), browser('accountant')), ...tests] },
    givenAsk: { blocks: [setup(script('seed', 'db:reset'), action('worker', 'localServices.launcher.start', { machineId: literal('mac'), workspace, targetId: literal('project-service:worker') }, 'shop-worker'), app(), outsideOf(false), browser('accountant')), ...tests] },
    givenNoApp: { blocks: [setup(outsideOf(false), browser('accountant')), ...tests] },
    record: recording('queued', undefined),
    recordOn: recording('running', { status: 'recording', count: 4 }),
    recordStopped: unsaved('cancelled', 'browser_har_run_did_not_pass'),
    recordStoppedKept: unsaved('cancelled', 'browser_har_run_did_not_pass', { recordingFile: '.happier/recordings/checkout.har' }),
    recordStoppedLive: unsaved('cancelled', 'browser_har_run_did_not_pass', { mode: 'passThrough' }),
    recordBlocked: recording('queued', undefined, {}, { ...EMAIL, mode: 'answers' }),
    recordAgainBlocked: recording('queued', undefined, { recordingFile: '.happier/recordings/checkout.har' }, { ...EMAIL, mode: 'answers' }),
    recordNotPassed: unsaved('failed', 'browser_har_run_did_not_pass'),
    recordNoAnswers: unsaved('succeeded', 'browser_har_no_answers'),
    recordChanged: unsaved('succeeded', 'hash_mismatch'),
    recordLost: unsaved('succeeded', 'browser_har_recording_lost'),
    recordOther: unsaved('succeeded', 'workspace_target_unavailable'),
} satisfies Readonly<Record<string, Scene>>;
type SceneId = keyof typeof SCENES;

export const isWorkflowSuiteStartingStateScene = (scene: string | undefined): scene is SceneId => scene !== undefined && scene in SCENES;

const RECORDING = JSON.stringify({ log: { entries: [
    ['GET', '/maps/api/js?key=REDACTED', 200, 312_400], ['GET', '/maps/api/geocode/json?address=x', 200, 4_812], ['POST', '/v1/places:searchText', 200, 9_140], ['GET', '/maps/vt/icon', 404, 1_210], ['OPTIONS', '/v1/places:searchText', 204, 0],
].map(([method, path, status, size]) => ({ startedDateTime: '2026-12-12T09:14:00', request: { method, url: `https://maps.googleapis.com${path}` }, response: { status, content: { size } } })) } });

/** What the pickers would read on the suite's computer; no request leaves the page. */
export const WORKFLOW_SUITE_STARTING_STATE_SOURCES: SuiteStartingStateSources = {
    context: { workspace }, directory: '~/shop', machineId: 'mac', machineName: 'MacBook Pro', accountLifetime: undefined,
    readDatabaseServices: async () => [{ id: DB, name: 'postgres', command: 'docker compose up postgres', service: POSTGRES }],
    readScripts: async () => [
        { name: 'db:reset', command: 'pnpm db:reset', source: 'package.json' }, { name: 'db:seed', command: 'pnpm db:seed', source: 'package.json' },
        { name: 'db:seed-qa', command: 'node scripts/seedQa.mjs', source: 'happier.json' }, { name: 'uploads:clear', command: 'make uploads-clear', source: 'Makefile' },
    ],
    readServices: async () => [
        { id: 'web', name: 'shop-web', command: 'pnpm dev', input: { machineId: literal('mac'), workspace, targetId: literal('project-service:shop') } },
        { id: 'mail', name: 'mailpit', command: 'docker compose up mailpit', input: { machineId: literal('mac'), workspace, targetId: literal('project-service:mail') } },
    ],
    readProjectVariables: async () => ({ secrets: ['STRIPE_SECRET_KEY', 'MAPS_KEY'], config: ['SMTP_URL', 'SITE_URL'] }),
    readSavedSecrets: async () => [{ name: 'STRIPE_TEST_KEY', secret: { ref: 'stripe-test' } }, { name: 'Maps trial key', secret: { ref: 'maps-trial' } }],
    readProjectServices: async () => [{ id: MAILBOX, name: 'Mailpit', command: 'docker compose up mailpit' }, { id: DB, name: 'postgres', command: 'docker compose up postgres' }],
    readServiceReadyUrl: async id => id === 'project-service:shop' ? 'http://localhost:5173/' : null,
    readSignIns: async () => [{ profileId: 'accountant', name: 'ledger-dev, accountant' }, { profileId: 'viewer', name: 'Viewer without rights' }],
    importSignIns: async ({ target, profile }) => {
        await new Promise(resolve => setTimeout(resolve, 1_500));
        if (profile.profileId === 'viewer') return { kind: 'unavailable', failure: { ok: false, errorCode: 'profile_policy_denied', error: 'This browser profile is already open in another Session.' } };
        const endAnswers = await answerSignInImport(LIFETIME.scope, 'mac');
        const imported = await new Promise<boolean>(resolve => presentBrowserLoginImportSheet({ serverId: 'home', accountId: 'specimen', machineId: 'mac', browserSessionId: 'shop-run', viewId: 'shop', profileId: profile.profileId, profileName: profile.name,
            ...(target.kind === 'externalUrl' ? { site: new URL(target.url).origin } : {}) }, resolve));
        endAnswers();
        return imported ? { kind: 'selected', profileId: profile.profileId } : { kind: 'closed' };
    },
    readDatabases: async () => [{ environmentId: 'qa', targetLinkId: 'ledger-db', name: 'ledger-db', platform: 'Neon' }],
    readDatabaseParents: async ({ cursor }) => cursor ? { linkedParentId: 'main', branches: [{ branchId: 'old', name: 'before-invoices' }], nextCursor: null }
        : { linkedParentId: 'main', branches: [{ branchId: 'main', name: 'main' }, { branchId: 'staging', name: 'staging' }], nextCursor: 'next' },
    readFile: async path => {
        if (path === LOST_FILE) throw new HappyError(t('common.requestFailed'), true, { code: 'server_unreachable' });
        return { text: RECORDING, hash: 'a'.repeat(64) };
    },
    writeRecordingFile: async () => ({ success: false, kind: 'failed', error: 'request_failed' }),
    chooseFile: async () => '.happier/recordings/checkout.har',
    readCheckoutRoot: async () => '/checkout',
    readRecordingHash: async path => path === SAVED_FILE ? 'absent' : 'a'.repeat(64),
    readRecordingCommit: async () => false,
    openRecordingCommit: async () => false,
    readRunDatabaseVariables: async () => ({ [DB]: ['DATABASE_URL'] }),
    writeTestData: async () => false,
};

const NONE_SEEN: SuiteAnswerRuns['outsideServices'] = [];
const SAVED_FILE = '.happier/recordings/google-maps.har';

/** Runs that only this page knows: an answer comes every second, and the sixth ends the Run with a pass. */
function useSpecimenAnswerRuns(first: SuiteAnswerRun | null, outsideServices: SuiteAnswerRuns['outsideServices']): SuiteAnswerRuns {
    const [latest, setLatest] = React.useState(first);
    const live = latest !== null && latest.startedHere && latest.state === 'running';
    React.useEffect(() => {
        if (!live) return;
        const timer = setInterval(() => setLatest(run => {
            const count = (run?.recording?.count ?? 0) + 1;
            if (run === null || run.serviceId === null) return run;
            return count < 6 ? { ...run, recording: { status: 'recording', count } }
                : { ...run, state: 'succeeded', recording: { status: 'saved', count, serviceId: run.serviceId, file: SAVED_FILE } };
        }), 1_000);
        return () => clearInterval(timer);
    }, [live]);
    return React.useMemo(() => ({
        latest, outsideServices, cancelStart: null,
        start: async ({ serviceId }) => setLatest(run => ({ id: `${run?.id ?? 'run'}-next`, state: 'running', recording: undefined, serviceId, startedHere: true })),
        stop: async () => setLatest(run => run && { ...run, state: 'cancelled', recording: { status: 'unsaved', count: run.recording?.count ?? 0, errorCode: 'browser_har_run_did_not_pass' } }),
    }), [latest, outsideServices]);
}

const STEP_COUNTS: ReadonlyMap<string, number> = new Map([[LOGIN, 4]]);

/** Steps are moved within one Account; the page has none signed in. */
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

/** Dev-only: a suite's Starting state (QA lab "Nightly"), with a real draft that keeps what is chosen. `readOnly` shows it to a person who can't edit. */
export function WorkflowSuiteStartingStateSpecimen(props: Readonly<{ scene: SceneId; readOnly?: boolean; noPlace?: boolean; noSignIn?: boolean }>): React.ReactElement {
    const [draft, setDraft] = React.useState((): WorkflowEditorDraft => {
        const scene: Scene = SCENES[props.scene];
        return { ...createWorkflowEditorDraft({ draftId: `starting-${props.scene}`, name: 'Nightly', blocks: scene.blocks }), purpose: 'suite', ...(scene.end ? { alwaysAtEnd: scene.end } : {}) };
    });
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const scene: Scene = SCENES[props.scene];
    const sources = React.useMemo(() => ({ ...WORKFLOW_SUITE_STARTING_STATE_SOURCES, ...scene.sources }), [scene]);
    const answerRuns = useSpecimenAnswerRuns(scene.answers ?? null, scene.seen ?? NONE_SEEN);
    return (
        <ScrollView style={styles.page} contentContainerStyle={styles.column}>
            <View>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <SuiteStartingStateSection draftStore={draftStore} onChange={setDraft} editable={!props.readOnly} accountLifetime={LIFETIME} testIDPrefix="suite-start"
                        sources={props.noPlace ? null : sources} answerRuns={answerRuns} signIn={!props.noSignIn} testStepCounts={STEP_COUNTS} {...(props.readOnly ? {} : { onOpenStep: () => {} })} />
                </ListPresentationProvider>
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    column: { width: '100%', maxWidth: 792, alignSelf: 'center', padding: theme.space.s16, paddingTop: theme.space.s48 },
}));
