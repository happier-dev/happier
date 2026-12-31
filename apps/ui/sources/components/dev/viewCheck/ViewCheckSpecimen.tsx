import * as React from 'react';
import { View } from 'react-native';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationScheduleTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { MetricCheckActionsContext, metricCheckListRows, type MetricCheckListRow, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { CheckSendTo } from '@/components/workflows/checks/CheckSendTo';
import type { MetricCheckReading, MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { readCrossingEnd } from '@/components/workflows/checks/numberCheckFacts';
import { NumberCheckDetail } from '@/components/workflows/checks/NumberCheckPage';
import { CheckForm, VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { CheckPreviewRead } from '@/components/workflows/checks/useCheckPreview';
import { createCheckLookStep } from '@/components/workflows/checks/useCheckEdit';
import { AT_ONCE, buildCheckMessage, defaultCheckSchedule, type ViewCheckRecord } from '@/components/workflows/checks/viewCheck';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { DiscussionCheckSpecimen } from './DiscussionCheckSpecimen';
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
    loading: { kind: 'loading', source: null, machineId: null, homeCanLook: false },
    table: { kind: 'no_numbers', source: SOURCE, machineId: null, homeCanLook: false },
    failed: { kind: 'failed', source: SOURCE, machineId: null, homeCanLook: false, message: null },
};

const QUIET = [61, 59, 60, 62, 58, 61, 63, 60, 59, 61, 62, 60, 57, 59, 61, 60, 62, 59, 61, 60, 62];

const LOOKS = { loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} };

/** An Agent looks into the number that is past its limit, has done so, or couldn't. */
const LOOKS_INTO: Readonly<Record<string, MetricCheckLook['state']>> = { 'page-told-looking': 'looking', 'page-told-looked': 'looked', 'page-told-look-failed': 'failed' };
const LOOK_WORDS = { looking: 'viewChecks.isLooking', looked: 'viewChecks.looked', failed: 'viewChecks.lookFailed' } as const;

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
        state: scene.endsWith('-paused') ? { kind: 'paused', until: nowMs + 7 * DAY } : scene.startsWith('page-stopped') ? { kind: 'stopped' } : last ? { kind: last.state } : { kind: 'unavailable' },
        trigger: { kind: 'schedule', schedule: CHECK_SCHEDULE }, destination: { kind: 'data_view', artifactId: 'specimen' } };
    const look = LOOKS_INTO[scene];
    return metricCheckListRows({ serverId: 'specimen', accountId: 'specimen' }, [metric], new Map([['specimen', readings]]),
        look && new Map([['specimen', { state: look, words: t(LOOK_WORDS[look], { agent: 'Claude' }), route: '' }]]))[0]!;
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

/** One of a computer that asks an Agent about each crossing. */
const lookRecord = (name: string): Extract<ViewCheckRecord, { kind: 'window' }> => ({ kind: 'window', looker: 'computer', triggerId: 'specimen' as never, machineId: 'specimen',
    set: { automationId: 'specimen', revision: 1, enabled: true, triggers: [{ id: 'specimen', enabled: true }] } as never,
    value: { side: 'below', limit: 50, care: AT_ONCE, when: defaultCheckSchedule('day'), title: name, message: buildCheckMessage(value => `It was ${value}.`, t('viewChecks.value')), sendTo: [], notifyOnMissingUpdates: true,
        investigation: { name, step: { ...createCheckLookStep(name), execution: { permissionMode: 'read-only', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } } } });

const HOME_LOOK = (name: string) => ({ saved: {} as never, machineId: 'specimen',
    step: { ...createCheckLookStep(name, true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } });

function Specimen({ scene, name, ...modal }: Readonly<{ scene: string; name: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const home = scene.startsWith('home');
    const record = React.useMemo(() => scene.startsWith('home-saved') ? HOME_CHECK : scene === 'look' ? lookRecord(name) : null, [scene, name]);
    return <CheckForm {...modal} artifactId="specimen" name={name} record={record} lifetime={lifetime} onNew={() => {}} retry={() => {}}
        homeLook={scene === 'home-look' || scene === 'home-look-sealed' ? HOME_LOOK(name) : null} sealed={scene.endsWith('-sealed')} canApprove={scene !== 'home-saved-browser'} read={home ? { ...SCENES.orders!, homeCanLook: true } : SCENES[scene] ?? SCENES.orders!} />;
}

const RETIRED_HOME_CHECK = { ...HOME_CHECK, rearm: {},
    set: { ...HOME_CHECK.set, revision: 2, enabled: false } };

/** The window "Tell me when…" with numbers of its own, for looking at each state. Nothing here is saved. */
export function ViewCheckSpecimen(props: Readonly<{ scene: string; name: string }>) {
    if (props.scene === 'send-to') return <SendToSpecimen />;
    if (props.scene.startsWith('page')) return <NumberCheckSpecimen {...props} />;
    if (props.scene.startsWith('discussion')) return <DiscussionCheckSpecimen scene={props.scene} />;
    if (props.scene.startsWith('script')) return <ScriptCheckSpecimen scene={props.scene} />;
    return <WindowSpecimen {...props} />;
}

const PLACES = [{ value: 'builtin:expo_push', label: 'Phone' }, { value: 'email', label: 'Email' }, { value: 'telegram', label: 'Telegram' }];

/** The places a message goes to, once with only the Home telling and once with a computer that can send further. */
function SendToSpecimen() {
    const [selected, setSelected] = React.useState<React.ComponentProps<typeof CheckSendTo>['selected']>([]);
    return <ItemList testID="send-to.page"><ItemGroup surface="none" title={t('viewChecks.then')}><View style={{ gap: 12 }}>
        <CheckSendTo testID="send-to.home" options={PLACES} selected={selected} onChange={setSelected} machineId={null} homeTells failure={null} />
        <CheckSendTo testID="send-to.computer" options={PLACES} selected={[{ channelId: 'builtin:expo_push' }, { channelId: 'email' }]} onChange={null} machineId={null} homeTells={false} failure={null} />
    </View></ItemGroup></ItemList>;
}

/** What the computer answers when somebody asks it to look now; every other scene looks and reads a new number. */
const NO_LOOK: Readonly<Record<string, string>> = { 'page-now-offline': 'machine_offline', 'page-now-paused': 'check_now_paused', 'page-now-unsupported': 'check_now_unsupported' };
const isSealed = (scene: string) => scene === 'page-sealed' || scene === 'page-crossing-sealed';
/** Opened at the first of two crossings; at the newest one; or at one that is still looked for, or couldn't be read. */
const CROSSING_LOOKS: Readonly<Record<string, Partial<typeof LOOKS>>> = { 'page-crossing-loading': { reached: false, reading: true }, 'page-crossing-failed': { reached: false, failed: true } };
const NEVER_RETIRES = { scope: { serverId: 'specimen', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };

function NumberCheckSpecimen({ scene, name }: Readonly<{ scene: string; name: string }>) {
    const nowMs = React.useMemo(() => Date.now(), []);
    const [asked, setAsked] = React.useState<readonly MetricCheckReading[]>([]);
    const row = React.useMemo(() => pageRow(scene, name, nowMs, asked), [scene, name, nowMs, asked]);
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
    const record = scene === 'page-stopped-rearm' ? RETIRED_HOME_CHECK : scene === 'page-elsewhere' || isSealed(scene) ? null : HOME_CHECK;
    return <MetricCheckActionsContext.Provider value={React.useMemo(() => ({ openDetails: nothing, open: nothing, pause: nothing, resume: nothing, stop: async () => ({ kind: 'stopped' as const }), checkNow: { accountLifetime: NEVER_RETIRES,
        canAsk: (check: MetricCheckRow) => check.looker === 'computer' || scene === 'page-now-home-signer', look } }), [scene])}>
        <NumberCheckDetail row={row} record={record} looks={{ ...LOOKS, ...CROSSING_LOOKS[scene] }} crossing={crossing} onOpenCrossing={setPressed} sealed={isSealed(scene)} viewTitle={name} looker={scene.startsWith('page-now') ? 'Studio Mac' : null} channelOptions={null} nowMs={nowMs}
            change={{ artifactId: 'specimen', lifetime, canApprove: scene !== 'page-browser' }} onOpenView={() => {}} onOpenLook={() => {}} onOpenWorkflow={() => {}} />
    </MetricCheckActionsContext.Provider>;
}

function WindowSpecimen(props: Readonly<{ scene: string; name: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Specimen, ...VIEW_CHECK_SHEET, props });
        return () => Modal.hide(id);
    }, [props.scene, props.name]);
    return <View />;
}
