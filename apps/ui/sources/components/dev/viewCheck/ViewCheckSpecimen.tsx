import * as React from 'react';
import { View } from 'react-native';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationScheduleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HostedWorkerSecretPinV1Schema, type HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { WorkflowResolvedInputsV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { EMPTY_EXPERIMENT_START_DRAFT } from '@/components/experiments/experimentStartDraft';
import { writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import { initialExperimentVisitorDraft } from '@/components/experiments/experimentVisitorDraft';
import { MetricCheckActionsContext, metricCheckListRows, type MetricCheckListRow, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { InboxNumberCard, InboxNumberLook } from '@/components/inbox/cards/InboxNumberNotice';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { CheckComputerCanSend, CheckComputerSends } from '@/components/workflows/checks/CheckHomeSecret';
import type { CheckOwnReads } from '@/components/workflows/checks/CheckRunOwn';
import { CheckSendTo } from '@/components/workflows/checks/CheckSendTo';
import { CheckToldChart } from '@/components/workflows/checks/CheckToldChart';
import type { HomeCheckImprove, HomeCheckLook } from '@/components/workflows/checks/homeCheckLook';
import type { MetricCheckReading, MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { readCrossingEnd } from '@/components/workflows/checks/numberCheckFacts';
import { NumberCheckDetail } from '@/components/workflows/checks/NumberCheckPage';
import { CheckForm, VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { CheckPreviewRead } from '@/components/workflows/checks/useCheckPreview';
import { createCheckLookStep, HOME_CHANNEL } from '@/components/workflows/checks/useCheckEdit';
import { AT_ONCE, buildCheckMessage, defaultCheckSchedule, type CheckSavedResponse, type ViewCheckRecord } from '@/components/workflows/checks/viewCheck';
import { HostedDeliveryCredential } from '@/components/workflows/triggers/HostedDataViewScheduleFields';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { DiscussionCheckSpecimen } from './DiscussionCheckSpecimen';
import { EventCheckSpecimen } from './EventCheckSpecimen';
import { PluginReadingSpecimen, STATEMENT } from './PluginReadingSpecimen';
import { ScriptCheckSpecimen } from './ScriptCheckSpecimen';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const CHECK_SCHEDULE = { kind: 'cron', scheduleExpr: '0 8 * * *', everyMs: null, timezone: null } satisfies AutomationScheduleTrigger['schedule'];
const ORDERS = [61, 59, 63, 60, 62, 48, null, 49, 61, 59, 47, 60, 62, 59, 61, 63, 60, 62, 61, 68, 71, 70, 69, 72, 70, 71, 74, 63];
const SOURCE = { viewRef: { artifactId: 'specimen', revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' } as const;

function numbers(values: readonly (number | null)[], counted?: number, span = DAY): CheckPreviewRead {
    const today = Math.floor(Date.now() / span) * span;
    const all = values.map((value, index) => ({ period: { from: today - (values.length - index) * span, to: today - (values.length - 1 - index) * span }, value }));
    return { kind: 'ready', source: span === HOUR ? { ...SOURCE, granularity: 'hour' } : SOURCE, machineId: 'specimen', homeCanLook: false, preview: { previewRange: { from: today - 30 * DAY, to: today }, series: {
        periods: all.flatMap(({ period, value }) => value === null ? [] : [{ period, value, ...(counted === undefined ? {} : { sampleCount: counted }) }]),
        missingPeriods: all.filter(({ value }) => value === null).map(({ period }) => period),
        provenance: { queryRef: { rowId: 'specimen' }, completeness: { complete: true } } } } };
}

const SCENES: Readonly<Record<string, CheckPreviewRead>> = {
    orders: numbers(ORDERS),
    revenue: numbers(ORDERS.map(value => value === null ? null : value * 1234.5)),
    counted: numbers(ORDERS, 340),
    few: numbers([61, 47]),
    hours: numbers([70, 69, 68, 67, 66, 65, 64, 63], undefined, HOUR),
    first: numbers([]),
    statement: { ...numbers(ORDERS, undefined, HOUR), source: STATEMENT },
    loading: { kind: 'loading', source: null, machineId: null, homeCanLook: false },
    table: { kind: 'no_numbers', source: SOURCE, machineId: null, homeCanLook: false },
    failed: { kind: 'failed', source: SOURCE, machineId: null, homeCanLook: false, message: null },
};

const QUIET = [61, 59, 60, 62, 58, 61, 63, 60, 59, 61, 62, 60, 57, 59, 61, 60, 62, 59, 61, 60, 62];

const LOOKS = { loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} };

/** An Agent looks into the number that is past its limit, has done so, or couldn't. */
const LOOKS_INTO: Readonly<Record<string, MetricCheckLook['state']>> = { 'page-told-looking': 'looking', 'page-told-looked': 'looked', 'page-told-look-failed': 'failed' };
const LOOK_WORDS = { looking: 'viewChecks.isLooking', looked: 'viewChecks.looked', failed: 'viewChecks.lookFailed' } as const;

/** The same for an experiment that the check started. */
const IMPROVES: Readonly<Record<string, readonly [MetricCheckLook['state'], 'viewChecks.isImproving' | 'viewChecks.improveAsks' | 'viewChecks.improved' | 'viewChecks.improveStopped']>> = {
    'page-told-improving': ['looking', 'viewChecks.isImproving'], 'page-told-improve-asks': ['looking', 'viewChecks.improveAsks'],
    'page-told-improved': ['looked', 'viewChecks.improved'], 'page-told-improve-stopped': ['failed', 'viewChecks.improveStopped'],
};

/** A Workflow of the person's own that the check runs, with what it returned. */
const OWN_REF = '018f768d-7a8a-7aa0-8d11-111111111111';
const OWN_LOOKS: Readonly<Record<string, MetricCheckLook['state']>> = { 'page-told-own-running': 'looking', 'page-told-own': 'looked', 'page-told-own-stopped': 'failed' };
const OWN_LOOK_WORDS = { looking: 'viewChecks.ownRunning', looked: 'viewChecks.ownDone', failed: 'viewChecks.ownStopped' } as const;
const ownLook = (state: MetricCheckLook['state']): MetricCheckLook => ({ state, words: t(OWN_LOOK_WORDS[state], { workflow: 'Marketing report' }), route: '',
    own: { returned: state === 'looked' ? 'Orders fell on Tuesday, when the newsletter stopped. The shop itself was up all day.' : null } });
/** A script or a saved prompt that the check runs instead, one of them gone meanwhile. */
const OWN_PROMPT = '018f768d-7a8a-7aa0-8d11-333333333333';
const ALL_HANDED = { value: 'value', limit: 'limit', period: 'period', view: 'view' } as const;
/** `number…` and `page-number…`: what a plugin, a statement or a script counts, which no chart shows. */
const isChartless = (scene: string) => scene.startsWith('number') || scene.startsWith('page-number');
const CHARTLESS_HANDED = { value: 'value', limit: 'limit', period: 'period' } as const;
const ownResponse = (scene: string, name: string, handed: typeof ALL_HANDED | typeof CHARTLESS_HANDED = ALL_HANDED): CheckSavedResponse => scene.includes('-automation')
    ? { kind: 'automation', automationId: 'specimen-weekly', crossingInputs: { currentOrders: 'value', day: 'period' } } : scene.includes('-script')
    ? { kind: 'script', workspace: { serverId: 'specimen', workspaceId: 'shop', machineId: 'specimen', rootPath: '~/projects/shop' }, scriptName: 'orders:report', crossingInputs: handed }
    : { kind: 'prompt', promptArtifactId: OWN_PROMPT, crossingInputs: handed, step: { ...createCheckLookStep(name, true), document: { text: '', references: [], attachments: [] },
        ...(scene.endsWith('-no-agent') ? {} : { execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } }) } };
const isResponse = (scene: string) => scene.includes('-script') || scene.includes('-prompt') || scene.includes('-automation');

const ownReads = (gone: boolean): CheckOwnReads => ({
    prompts: { status: 'ready', retry: () => {}, items: [...(gone ? [] : [{ id: OWN_PROMPT, title: 'Why did it drop?' }]), { id: '018f768d-7a8a-7aa0-8d11-444444444444', title: 'Write to the team' }] },
    scripts: { unavailable: false, choices: [...(gone ? [] : ['orders:report']), 'stock:check'].map(script => ({ id: `script:${script}`, title: script, selection: { kind: 'named' as const, name: script } })) },
    title: gone ? null : 'Marketing report', status: gone ? 'failed' : 'ready', retry: () => {},
    options: [...(gone ? [] : [{ ref: OWN_REF, title: 'Marketing report' }]), { ref: '018f768d-7a8a-7aa0-8d11-222222222222', title: 'Stock list' }],
    automations: [{ id: 'specimen-digest', title: 'Morning digest', subtitle: 'Every day at 8:00', inputs: [], values: {} },
        { id: 'specimen-weekly', title: 'Marketing report', subtitle: 'Mondays at 9:00', workflowRef: OWN_REF, values: { limit: 55, heading: 'This week' } }],
    definition: gone ? null : { version: 1, defaults: {}, blocks: [], inputs: [
        { name: 'currentOrders', valueType: 'number', required: true, presentation: { title: 'Orders now' } },
        { name: 'limit', valueType: 'number', required: true, presentation: { title: 'Limit' } },
        { name: 'day', valueType: 'json', required: false, presentation: { title: 'Day' } },
        { name: 'chart', valueType: 'json', required: false, presentation: { title: 'Chart' } },
        { name: 'heading', valueType: 'string', required: true, presentation: { title: 'Heading' } },
    ] } });

/** One of a computer that runs a Workflow of the person's own. */
const ownRecord = (scene: string, name: string): ReturnType<typeof lookRecord> => {
    const record = lookRecord(name);
    if (isResponse(scene)) return { ...record, value: { ...record.value, investigation: { name, savedResponse: ownResponse(scene, name, isChartless(scene) ? CHARTLESS_HANDED : ALL_HANDED) } } };
    return { ...record, value: { ...record.value, investigation: { name, workflowRef: OWN_REF, inputs: scene === 'own-missing' ? {} : { heading: 'Orders this week' },
        crossingInputs: scene === 'own-missing' ? { limit: 'limit' } : { currentOrders: 'value', limit: 'limit', day: 'period' } } } };
};

/** It told twice, and the limit was changed in between. */
const TWICE = [...QUIET, 41, 60, 62, 38];
const TWICE_TOLD: ReadonlyMap<number, number> = new Map([[QUIET.length, 55], [TWICE.length - 1, 50]]);

/** A check three weeks after it was set: quiet all the while, past its limit today, unread, paused, stopped, on an encrypted Account, or not looked yet. */
function pageRow(scene: string, name: string, nowMs: number, asked: readonly MetricCheckReading[] = []): MetricCheckListRow {
    const today = Math.floor(nowMs / DAY) * DAY;
    const delivered = scene.startsWith('page-told');
    const skipped = scene === 'page-skipped';
    const twice = scene.startsWith('page-crossing');
    const values = scene === 'page-first' ? [] : twice ? TWICE : delivered ? [...QUIET, 62, 41] : skipped ? [...QUIET, 42, 38] : QUIET;
    const sealed = isSealed(scene);
    const readings = [...values.map((value, index): MetricCheckReading => {
        const at = nowMs - (values.length - 1 - index) * DAY - 5 * 60_000;
        const unread = scene === 'page-unread' && index === values.length - 1;
        const last = index === values.length - 1;
        const to = today - (values.length - 1 - index) * DAY - (skipped && last ? DAY : 0);
        const period = { from: to - DAY, to };
        const limit = twice ? TWICE_TOLD.get(index) : delivered && last ? 55 : undefined;
        const before = values.slice(twice ? Math.max(0, index - 11) : index - 1, index + 1);
        const told = limit === undefined ? false : sealed ? true : {
            title: 'The daily order check',
            body: `There were ${value} orders when the limit was ${limit}.`,
            curve: { limit: { side: 'below' as const, value: limit }, pointIndex: before.length - 1,
                points: before.map((read, at) => ({ periodStart: period.to - (before.length - at) * DAY, periodEnd: period.to - (before.length - 1 - at) * DAY, value: read })) },
        };
        const compared = limit ?? (twice && index < QUIET.length ? 55 : 50);
        return { runId: `check-specimen-run-${index}`, at, period, told, ...(unread || sealed ? {} : { limits: [compared] }),
            value: unread || sealed ? { kind: 'unavailable' } : { kind: 'available', value }, state: unread ? 'source_not_reachable' : value < 50 ? 'crossed' : 'fine' };
    }), ...asked];
    const last = readings.at(-1);
    const metric: MetricCheckRow = { key: 'specimen', automationId: 'specimen', triggerId: 'specimen', name, projectId: null, sourceKind: 'data_view', looker: scene.startsWith('page-now') && !scene.startsWith('page-now-home') ? 'computer' : 'home', nextLookAt: scene.startsWith('page-stopped') ? null : nowMs + DAY, lastValue: { kind: 'unavailable' }, unit: { kind: 'unavailable' },
        limits: sealed ? { kind: 'unavailable' } : { kind: 'available', value: [{ value: 50, direction: 'below' }] }, lastReadingAt: null, canChange: true, setUpBy: null,
        ...(OWN_LOOKS[scene] ? { looksInto: { blockId: 'investigate', agentId: null, own: true as const, workflowRef: OWN_REF } } : {}),
        ...(onlySends(scene) ? { looksInto: { blockId: 'investigate', agentId: null, holds: 'message' as const } } : {}),
        ...(LOOKS_INTO[scene] || IMPROVES[scene] ? { looksInto: { blockId: 'investigate', agentId: 'claude', ...(IMPROVES[scene] ? { improves: true as const } : {}) } } : {}),
        state: scene.endsWith('-paused') ? { kind: 'paused', until: nowMs + 7 * DAY } : scene.startsWith('page-stopped') ? { kind: 'stopped' } : last ? { kind: last.state } : { kind: 'unavailable' },
        trigger: { kind: 'schedule', schedule: CHECK_SCHEDULE }, destination: { kind: 'data_view', artifactId: 'specimen' } };
    const look = LOOKS_INTO[scene];
    const [improves, improveWords] = IMPROVES[scene] ?? [];
    const ran = OWN_LOOKS[scene];
    const follows = ran ? ownLook(ran) : look ? { state: look, words: t(LOOK_WORDS[look], { agent: 'Claude' }), route: '' }
        : improves && improveWords ? { state: improves, words: t(improveWords), route: '', improves: true as const } : undefined;
    return metricCheckListRows({ serverId: 'specimen', accountId: 'specimen' }, [metric], new Map([['specimen', readings]]),
        follows && new Map([['specimen', follows]]))[0]!;
}

/** One the Home already makes for the same numbers. */
const HOME_CHECK_TRIGGER_ID = AutomationTriggerIdSchema.parse('specimen');
const HOME_CHECK_SET = {
    automationId: 'specimen', revision: 1, enabled: true, health: 'available', hostedDataViewArtifactId: 'specimen',
    triggers: [{ id: HOME_CHECK_TRIGGER_ID, enabled: true, kind: 'schedule', chartRef: SOURCE.viewRef,
        schedule: { ...CHECK_SCHEDULE, timezone: 'UTC' }, revision: 1, createdAt: 0, updatedAt: 0,
        nextRunAt: null, triggerDefinitionEnvelope: null }],
} satisfies WorkflowTriggerSetV1;
const HOME_CHECK = { kind: 'window', looker: 'home', triggerId: HOME_CHECK_TRIGGER_ID, set: HOME_CHECK_SET,
    value: { side: 'below', limit: 50, care: AT_ONCE, when: { ...defaultCheckSchedule('day'), timezone: 'UTC' } } } satisfies ViewCheckRecord;

/** One that also writes to a Telegram chat itself. */
const HOME_TELEGRAM = { destination: { connectionId: 'specimen', endpoint: { kind: 'direct', audience: 'direct', id: '61894', label: 'Mia' } },
    credential: HostedWorkerSecretPinV1Schema.parse({ resourceId: '4aba6c97-0885-4efe-a3ab-588ca6768cf2', resourceRevision: 3 }) } as const;
const HOME_TELEGRAM_CHECK = { ...HOME_CHECK, value: { ...HOME_CHECK.value, telegram: HOME_TELEGRAM } } satisfies ViewCheckRecord;

/** One of a computer that asks an Agent about each crossing. */
const lookRecord = (name: string): Extract<ViewCheckRecord, { looker: 'computer' }> => ({ kind: 'window', looker: 'computer', triggerId: 'specimen', machineId: 'specimen',
    set: { automationId: 'specimen', revision: 1, enabled: true, health: 'available',
        triggers: [{ id: HOME_CHECK_TRIGGER_ID, enabled: true, kind: 'schedule', schedule: { ...CHECK_SCHEDULE, timezone: 'UTC' },
            revision: 1, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] },
    value: { side: 'below', limit: 50, care: AT_ONCE, when: defaultCheckSchedule('day'), title: name, message: buildCheckMessage(value => `It was ${value}.`, t('viewChecks.value')), sendTo: [], notifyOnMissingUpdates: true,
        investigation: { name, step: { ...createCheckLookStep(name), execution: { permissionMode: 'read-only', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } } } });

/** What a person set up for "Try to improve it": answered by a measurement, or by the site's visitors. */
function improveSetUp(name: string, visitors: boolean): HomeCheckImprove {
    return { project: { machineId: 'specimen', directory: '/work/shop' }, inputs: WorkflowResolvedInputsV1Schema.parse(writeExperimentStartInputs({ heading: null, now: null, versions: [] }, {
        ...EMPTY_EXPERIMENT_START_DRAFT, objective: name, comparator: 'gt', goodEnough: visitors ? '12' : '60', unit: visitors ? t('visitorVersions.ofHundredPlain') : 'orders', afterRound: 'ask_me',
        mustStay: ['Page speed', 'What it says about price'],
        ...(visitors ? { answerFrom: 'visitors' as const, visitors: initialExperimentVisitorDraft(Date.now()) } : { measurement: 'pnpm measure:orders' }),
    }, visitors ? { answer: { kind: 'visitors', serverId: 'specimen', environmentId: 'shop', key: 'checkout', ruleId: 'checkout-test' },
        comparison: { goal: { id: 'orders', kind: 'rate', unit: '1' }, furtherGoals: [], limits: [] } } : undefined, undefined, 'crossing')) };
}

/** One of a computer that starts an experiment at each crossing. */
const improveRecord = (name: string, visitors: boolean) => {
    const { inputs, project } = improveSetUp(name, visitors);
    const record = lookRecord(name);
    return { ...record, set: { ...record.set, project }, value: { ...record.value, investigation: { name, workflowRef: 'specimen', inputs, project } } };
};

const HOME_IMPROVE = (name: string, visitors: boolean): HomeCheckLook => ({ saved: {} as never, set: HOME_CHECK_SET, machineId: 'specimen', step: null, improve: improveSetUp(name, visitors) });

const HOME_LOOK = (name: string): HomeCheckLook => ({ saved: {} as never, set: HOME_CHECK_SET, machineId: 'specimen',
    step: { ...createCheckLookStep(name, true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } });

const HOME_OWN: HomeCheckLook = { saved: {} as never, set: HOME_CHECK_SET, machineId: 'specimen', step: null,
    ownWorkflow: { workflowRef: OWN_REF, inputs: { heading: 'This week' }, crossingInputs: { currentOrders: 'value', limit: 'limit', day: 'period' } } };

function Specimen({ scene, name, ...modal }: Readonly<{ scene: string; name: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const home = scene.startsWith('home');
    const record = React.useMemo(() => scene === 'home-saved-telegram' ? HOME_TELEGRAM_CHECK : scene.startsWith('home-saved') ? HOME_CHECK : scene === 'look' || scene === 'number-look' ? lookRecord(name)
        : (scene.startsWith('own') && scene !== 'own-empty') || scene.startsWith('number-own') ? ownRecord(scene, name)
        : scene.startsWith('improve') || scene === 'number-improve' ? improveRecord(name, scene === 'improve-visitors') : null, [scene, name]);
    const homeLook = React.useMemo(() => scene.startsWith('home-improve') ? HOME_IMPROVE(name, scene === 'home-improve-visitors') : scene.startsWith('home-look') ? HOME_LOOK(name) : isResponse(scene) && scene.startsWith('home') ? { saved: {} as never, set: HOME_CHECK_SET, machineId: 'specimen', step: null, savedResponse: ownResponse(scene, name) } : scene.startsWith('home-own') ? HOME_OWN : null, [scene, name]);
    const reads = React.useMemo(() => scene.startsWith('own') || scene.startsWith('home-own') || scene.startsWith('number') ? ownReads(scene.startsWith('own') && scene.endsWith('-gone')) : undefined, [scene]);
    return <CheckForm {...modal} ownReads={reads} artifactId="specimen" name={name} record={record} lifetime={lifetime} onNew={() => {}} retry={() => {}}
        homeLook={homeLook} sealed={scene.endsWith('-sealed')} canApprove={scene !== 'home-saved-browser'} read={isChartless(scene) ? SCENES.statement! : home ? { ...SCENES.orders!, homeCanLook: true, ...(scene === 'home-kept' ? { machineId: null } : {}) } : SCENES[scene] ?? SCENES.orders!} />;
}

const RETIRED_HOME_CHECK = { ...HOME_CHECK, rearm: {},
    set: { ...HOME_CHECK.set, revision: 2, enabled: false } };

/** The window "Tell me when…" with numbers of its own, for looking at each state. Nothing here is saved. */
export function ViewCheckSpecimen(props: Readonly<{ scene: string; name: string }>) {
    if (props.scene === 'send-to') return <SendToSpecimen />;
    if (props.scene === 'inbox-own') return <InboxOwnSpecimen name={props.name} />;
    if (props.scene.startsWith('page')) return <NumberCheckSpecimen {...props} />;
    if (props.scene.startsWith('discussion')) return <DiscussionCheckSpecimen scene={props.scene} />;
    if (props.scene.startsWith('event')) return <EventCheckSpecimen scene={props.scene} />;
    if (props.scene.startsWith('reading')) return <PluginReadingSpecimen scene={props.scene} />;
    if (props.scene.startsWith('script')) return <ScriptCheckSpecimen scene={props.scene} />;
    return <WindowSpecimen {...props} />;
}

/** The Inbox entry of a crossing whose own Workflow has returned something. */
function InboxOwnSpecimen({ name }: Readonly<{ name: string }>) {
    const told = React.useMemo(() => pageRow('page-told', name, Date.now()).readings.at(-1)?.told, [name]);
    const notice = typeof told === 'object' ? told : null;
    return <ItemList testID="inbox-own.page"><InboxNumberCard>
        <Item title={notice?.title ?? name} subtitle={notice?.body} mode="info" />
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            {notice?.curve ? <CheckToldChart testID="inbox-own.chart" name={name} curve={notice.curve} phone={false} onPress={() => {}} /> : null}
            <InboxNumberLook testID="inbox-own" look={ownLook('looked')} />
        </View>
    </InboxNumberCard></ItemList>;
}

const PLACES = [{ value: 'builtin:expo_push', label: 'Phone' }, { value: 'email', label: 'Email' }, { value: 'telegram', label: 'Telegram' }];

const FURTHER_CHOSEN = [{ channelId: 'email' }];
const TELEGRAM_CHOSEN = [{ channelId: HOME_CHANNEL, destination: HOME_TELEGRAM.destination }];

/** The places a message goes to: with only the Home telling, with a further place beside it, with every computer off, with a computer that can send further, and with a Telegram chat the Home writes to. */
function SendToSpecimen() {
    const [selected, setSelected] = React.useState<React.ComponentProps<typeof CheckSendTo>['selected']>([]);
    const lifetime = useActiveServerAccountScopeLifetime();
    const [secret, setSecret] = React.useState<HostedWorkerSecretPinV1 | null>(null);
    return <ItemList testID="send-to.page"><ItemGroup surface="none" title={t('viewChecks.then')}><View style={{ gap: 12, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx }}>
        <CheckSendTo testID="send-to.home" options={PLACES} selected={selected} onChange={setSelected} machineId={null} homeTells failure={null} />
        <CheckSendTo testID="send-to.further" options={PLACES} selected={FURTHER_CHOSEN} onChange={null} machineId={null} homeTells failure={null} />
        <CheckSendTo testID="send-to.off" options={[{ value: 'needs-computer', label: t('workflows.triggers.then.sendToNeedsComputer'), unavailableReason: t('workflows.triggers.then.sendToNeedsComputerReason') }]}
            selected={[]} onChange={setSelected} machineId={null} homeTells failure={null} />
        <CheckComputerSends computer="Studio Mac" places="Email" />
        <CheckSendTo testID="send-to.computer" options={PLACES} selected={[{ channelId: 'builtin:expo_push' }, { channelId: 'email' }]} onChange={null} machineId={null} homeTells={false} failure={null} />
        <CheckSendTo testID="send-to.telegram" options={[PLACES[1]!, { value: HOME_CHANNEL, label: 'Telegram' }]} selected={TELEGRAM_CHOSEN} onChange={null} machineId={null} homeTells failure={null} />
        {lifetime ? <HostedDeliveryCredential testID="send-to.secret" lifetime={lifetime} value={secret} onChange={setSecret} /> : null}
        <CheckComputerCanSend computer="Studio Mac" onChoose={() => {}} />
        <CheckComputerSends computer="Studio Mac" />
    </View></ItemGroup></ItemList>;
}

/** What the computer answers when somebody asks it to look now; every other scene looks and reads a new number. */
const NO_LOOK: Readonly<Record<string, string>> = { 'page-now-offline': 'machine_offline', 'page-now-paused': 'check_now_paused', 'page-now-unsupported': 'check_now_unsupported' };
/** A computer sends the message on to a further place, and nothing else follows. */
const onlySends = (scene: string) => scene.startsWith('page') && scene.includes('-message');
const FURTHER = { sendTo: [{ channelId: 'email' }], computer: 'Studio Mac' } as const;
const isSealed = (scene: string) => scene === 'page-sealed' || scene === 'page-crossing-sealed';
/** Opened at the first of two crossings; at the newest one; or at one that is still looked for, or couldn't be read. */
const CROSSING_LOOKS: Readonly<Record<string, Partial<typeof LOOKS>>> = { 'page-crossing-loading': { reached: false, reading: true }, 'page-crossing-failed': { reached: false, failed: true } };
/** What the second crossing should have started had no computer: its computer is on again, still off, or the Home refuses once more. */
const NOT_STARTED = { v: 1, id: 'not-started', automationId: 'specimen', triggerId: AutomationTriggerIdSchema.parse('91397ae4-2e96-42f2-a4ef-6dca3f384142'), observedAt: 0,
    disposition: 'source_unavailable', reasonCode: 'noEnabledAssignment', contentLocked: false } as const;
const notStarted = (scene: string) => scene === 'page-crossing-started' ? { responseRun: '/workflows/runs/specimen' } : !scene.startsWith('page-crossing-not-started') ? {} : {
    crossingRefusal: NOT_STARTED, responseComputer: { name: 'Studio Mac', on: !scene.endsWith('-off') },
    startResponse: async () => {
        await new Promise<void>(resolve => { setTimeout(resolve, 1_500); });
        return scene.endsWith('-refused') ? { kind: 'blocked' as const, reason: 'concurrentRunLimitReached' } : { kind: 'run' as const, route: '/workflows/runs/specimen' as const };
    } };
const NEVER_RETIRES = { scope: { serverId: 'specimen', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };

function NumberCheckSpecimen({ scene: shown, name }: Readonly<{ scene: string; name: string }>) {
    const chartless = isChartless(shown);
    const scene = shown.replace('page-number', 'page');
    const nowMs = React.useMemo(() => Date.now(), []);
    const [asked, setAsked] = React.useState<readonly MetricCheckReading[]>([]);
    const row = React.useMemo(() => {
        const row = pageRow(scene, name, nowMs, asked);
        // Only a computer reads what no chart shows.
        return chartless ? { ...row, metric: { ...row.metric, sourceKind: 'workflow_metric' as const, looker: 'computer' as const, destination: { kind: 'workflow_trigger' as const } } } : row;
    }, [scene, chartless, name, nowMs, asked]);
    const toldAt = row.readings.flatMap(reading => readCrossingEnd(reading) ?? []);
    const [pressed, setPressed] = React.useState<number | null>(null);
    const crossing = pressed ?? (!scene.startsWith('page-crossing') ? null : CROSSING_LOOKS[scene] ? 0 : scene === 'page-crossing-newest' ? toldAt.at(-1)! : toldAt[0]!);
    const nothing = async () => {};
    const lifetime = useActiveServerAccountScopeLifetime();
    const look = async () => {
        const refused = NO_LOOK[scene];
        if (refused) throw new WorkflowActionError({ rawCode: refused, message: refused });
        await new Promise<void>(resolve => { if (scene !== 'page-now-looking') setTimeout(resolve, 1_500); });
        setAsked([{ runId: 'asked', at: nowMs, value: { kind: 'available', value: 64 }, state: 'fine' }]);
    };
    const chartlessRecord = React.useMemo(() => lookRecord(name), [name]);
    const record = scene === 'page-stopped-rearm' ? RETIRED_HOME_CHECK : scene === 'page-elsewhere' || isSealed(scene) ? null : chartless ? chartlessRecord : HOME_CHECK;
    return <MetricCheckActionsContext.Provider value={React.useMemo(() => ({ openDetails: nothing, open: nothing, pause: nothing, resume: nothing, stop: async () => ({ kind: 'stopped' as const }), checkNow: { accountLifetime: NEVER_RETIRES,
        canAsk: (check: MetricCheckRow) => check.looker === 'computer' || scene === 'page-now-home-signer', look } }), [scene])}>
        <NumberCheckDetail row={row} record={record} looks={{ ...LOOKS, ...CROSSING_LOOKS[scene] }} crossing={crossing} crossingLook={scene === 'page-crossing-own' ? ownLook('looked') : undefined} {...notStarted(scene)} onOpenCrossing={setPressed} sealed={isSealed(scene)} viewTitle={chartless ? null : name} looker={scene.startsWith('page-now') || chartless ? 'Studio Mac' : null} channelOptions={onlySends(scene) ? PLACES : null} further={onlySends(scene) ? FURTHER : undefined} nowMs={nowMs}
            lifetime={lifetime ?? NEVER_RETIRES} change={chartless ? null : { artifactId: 'specimen', lifetime, canApprove: scene !== 'page-browser' }} onOpenView={chartless ? null : () => {}} onOpenLook={() => {}} onOpenWorkflow={() => {}} />
    </MetricCheckActionsContext.Provider>;
}

function WindowSpecimen(props: Readonly<{ scene: string; name: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Specimen, ...VIEW_CHECK_SHEET, props });
        return () => Modal.hide(id);
    }, [props.scene, props.name]);
    return <View />;
}
