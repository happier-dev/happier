import * as React from 'react';
import { View } from 'react-native';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readSavedExperimentCommandsV1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { WorkflowMetricInvestigationEvidenceV1Schema, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { useDeploymentTestGoalCheck } from '@/components/projects/deployments/versions/useDeploymentTestGoalCheck';
import { resolveGitPullRequestCardModel } from '@/components/sessions/panes/git/pullRequest/gitPullRequestCardModel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { CheckVisitorSubject } from '@/components/workflows/checks/CheckLookInto';
import { checkLooksText } from '@/components/workflows/checks/CheckSettings';
import { formatCheckNumber } from '@/components/workflows/checks/checkFormat';
import type { HomeCheckImprove } from '@/components/workflows/checks/homeCheckLook';
import { openMonitoringMetricCheck } from '@/components/workflows/checks/monitoringMetricChecks';
import { defaultCheckSchedule, type CheckSchedule, type CheckStart } from '@/components/workflows/checks/viewCheck';
import { buildSimpleScheduleCron } from '@/components/workflows/triggers/triggerSchedule';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkspaceRefs } from '@/sync/domains/state/storage';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { workflowRunDetailActions, type WorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useSessionProjectScmSummarySelection } from '@/sync/store/scmHooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { capitalizeExperimentWords } from './experimentCopy';
import { findExperimentKeptCheck, readExperimentKeptCheck, type ExperimentKeptCheck } from './experimentKeptCheck';
import { readExperimentAskedNumber, writeNextExperimentInputs } from './experimentStartInputs';
import { isExperimentVersionKept, readExperimentWorseLimit, type ExperimentView } from './experimentView';
import { useExperimentGoBack } from './useExperimentGoBack';

type Inputs = Readonly<Record<string, JsonValue>>;
type OpenedRun = Pick<Awaited<ReturnType<WorkflowRunDetailActions['getRun']>>, 'definition' | 'acceptedContext'>;

const ALL_CHECKS = { scope: 'account_all' } as const;

const everyMorning = (): CheckSchedule => defaultCheckSchedule('day');
function everyWeek(): CheckSchedule {
    const schedule = { repeat: 'weekly', hour: 9, minute: 0, day: 1 } as const;
    return { ...everyMorning(), schedule, expression: buildSimpleScheduleCron(schedule) };
}

/** The next experiment as this one was agreed on: its goal, its limits, its Agents and where it works. */
function readNextExperiment(run: WorkflowRunSummaryV1, opened: OpenedRun | null, visitors: CheckVisitorSubject | undefined): HomeCheckImprove | undefined {
    const accepted = opened?.acceptedContext;
    const place = accepted?.workspaceTarget?.project;
    const project = run.where ?? (place ? { machineId: place.machineId, directory: place.directory } : null);
    if (!accepted || !project || !opened?.definition) return undefined;
    // A Run that a check started carries its commands in its Workflow, where they were reviewed.
    const inputs = writeNextExperimentInputs({ ...accepted.inputs, ...readSavedExperimentCommandsV1(opened.definition) }, visitors);
    if (!inputs) return undefined;
    // The Agents a person chose at the start stand beside the Workflow; those of a check's experiment stand in it.
    const roles = new Map((opened.definition.roles ?? []).map((role) => [role.roleId, role]));
    for (const chosen of accepted.roleOverrides ?? []) roles.set(chosen.roleId, { ...roles.get(chosen.roleId), ...chosen });
    return { project, inputs, ...(roles.size > 0 ? { roles: [...roles.values()] } : {}) };
}

/** What the window of a new check begins with. What can't be read now stays for the person to say there. */
function readCheckStart(run: WorkflowRunSummaryV1, view: ExperimentView, opened: OpenedRun | null, visitors?: CheckVisitorSubject): CheckStart {
    const improve = readNextExperiment(run, opened, visitors);
    if (view.visitors) return { when: everyWeek(), improve };
    const limit = readExperimentWorseLimit(view);
    const unit = readExperimentAskedNumber(opened?.acceptedContext?.inputs)?.unit;
    // The next experiment is about this number, so it goes along only with its limit, which fits no other unit.
    return { when: everyMorning(), ...(limit === null || unit === undefined ? {} : { improve, rule: { side: view.measure.lowerIsBetter ? 'above' as const : 'below' as const, limit, unit } }) };
}

const readRun = (runId: string): Promise<OpenedRun | null> => workflowRunDetailActions.getRun(runId, undefined, { includeUsage: false }).catch(() => null);
const readCrossing = (inputs: Inputs | undefined) => WorkflowMetricInvestigationEvidenceV1Schema.safeParse(inputs?.crossing).data;

/** The number of the check this experiment began with; else the person picks one, because a measurement's own command can't be read again. */
async function openExperimentCheck(run: WorkflowRunSummaryV1, view: ExperimentView, accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const opened = await readRun(run.id);
    if (!accountLifetime.isCurrent()) return;
    const start = readCheckStart(run, view, opened);
    const crossing = readCrossing(opened?.acceptedContext?.inputs);
    if (crossing?.link) {
        const { showViewCheckSheet } = await import('@/components/workflows/checks/ViewCheckSheet');
        // The experiment began with this very number, and a View may not say its unit.
        showViewCheckSheet({ artifactId: crossing.link.artifactId, name: crossing.name, start: start.rule ? { ...start, rule: { ...start.rule, unit: undefined } } : start });
    } else if (crossing && run.origin.kind === 'automation' && run.origin.cause?.kind === 'trigger') {
        await openMonitoringMetricCheck({ automationId: run.origin.automationId, triggerId: run.origin.cause.triggerId }, accountLifetime, start);
    } else {
        const { addNumberCheck } = await import('@/components/workflows/checks/addNumberCheck');
        await addNumberCheck(accountLifetime, start);
    }
}

/** An open pull request holds the change back. Without one this device can't say whether it is merged. */
const isPullRequestOpen = (snapshot: ScmWorkingSnapshot | null) => {
    if (!snapshot || snapshot.pullRequestStatus?.headBranch !== snapshot.branch.head) return false;
    const state = resolveGitPullRequestCardModel(snapshot)?.state;
    return state === 'open' || state === 'draft';
};

type TellMeProps = Readonly<{
    run: WorkflowRunSummaryV1;
    view: ExperimentView;
    experiment: ExperimentRun | null;
    accountLifetime: ServerAccountScopeLifetime;
    /** What the site serves now, after an experiment with visitors. */
    site: ReturnType<typeof useExperimentGoBack>;
    /** What the Run was started with, where the page has it already. */
    inputs?: Inputs;
    /** The change isn't in use yet, so nothing is offered. A check that is there shows all the same. */
    waits?: boolean;
    /** Beside the button, where nothing else offers the way back. */
    bringsBack?: boolean;
    /** It stands among what the Agent wrote, and reads like it. */
    inConversation?: boolean;
}>;

/** Under what an experiment kept: the check that tells when it gets worse again, or the offer to start one. */
export function ExperimentTellMe(props: TellMeProps) {
    if (!isExperimentVersionKept(props.view)) return null;
    if (!props.view.visitors) return <NumberTellMe {...props} />;
    return props.site.version ? <VisitorTellMe {...props} version={props.site.version} /> : null;
}

/** In the conversation, which knows the pull request of its own Project. */
export function ExperimentConversationTellMe(props: Omit<TellMeProps, 'site' | 'waits' | 'bringsBack' | 'inConversation' | 'inputs'>) {
    const { run, experiment, accountLifetime } = props;
    const site = useExperimentGoBack({ runId: run.id, visitors: experiment?.visitors, ended: true, accountLifetime, canChange: true });
    const waits = useSessionProjectScmSummarySelection(run.origin.originSessionId ?? null, accountLifetime.scope.serverId, isPullRequestOpen);
    return <ExperimentTellMe {...props} site={site} waits={waits} bringsBack inConversation />;
}

function NumberTellMe({ run, view, experiment, accountLifetime, inputs, waits, inConversation }: TellMeProps) {
    const worse = view.measure.lowerIsBetter ? 'above' : 'below';
    const reading = experiment?.baselineReadings[0]?.reading;
    const asked = reading && 'measure' in reading ? { measure: reading.measure, subject: reading.subject, unit: reading.unit } : readExperimentAskedNumber(inputs);
    const began = useBeganWithView(run, inputs);
    const workspaceRefs = useWorkspaceRefs();
    const { sets, status } = useWorkflowTriggerSets(ALL_CHECKS, accountLifetime);
    const { serverId } = accountLifetime.scope;
    const home = run.where;
    const check = React.useMemo(() => {
        const refOf = (place: Readonly<{ machineId: string; directory: string }> | undefined | null) => place ? resolveWorkflowProjectWorkspaceRefId({ machineId: place.machineId, directory: place.directory, serverId, workspaceRefs }) : undefined;
        const own = refOf(home);
        return began === undefined ? null : findExperimentKeptCheck(sets, { artifactId: began, asked, worse, isSamePlace: (place) => {
            const other = refOf(place);
            return own === undefined || other === undefined || own === other;
        } });
    }, [asked?.measure, asked?.subject, asked?.unit, began, home, serverId, sets, workspaceRefs, worse]);
    const [opening, setOpening] = React.useState(false);
    if (check) return <CheckRow check={check} accountLifetime={accountLifetime} format={view.measure.formatSpelled} />;
    if (waits || began === undefined || status === 'loading') return null;
    return <Offer inConversation={inConversation} words={t(view.measure.isTime && view.measure.lowerIsBetter ? 'experiments.tellMe.slower' : 'experiments.tellMe.worse')} opening={opening} onPress={() => {
        setOpening(true);
        fireAndForget(openExperimentCheck(run, view, accountLifetime).finally(() => setOpening(false)), { tag: 'ExperimentTellMe.open' });
    }} />;
}

/** The saved View whose check started this Run; null for none, undefined while that is being read. Only a Run that an automation started can have one. */
function useBeganWithView(run: WorkflowRunSummaryV1, inputs: Inputs | undefined): string | null | undefined {
    const known = inputs ? readCrossing(inputs)?.link?.artifactId ?? null : run.origin.kind === 'automation' ? undefined : null;
    const [read, setRead] = React.useState<Readonly<{ runId: string; artifactId: string | null }> | null>(null);
    React.useEffect(() => {
        if (known !== undefined) return;
        let current = true;
        void readRun(run.id).then((opened) => { if (current) setRead({ runId: run.id, artifactId: readCrossing(opened?.acceptedContext?.inputs)?.link?.artifactId ?? null }); });
        return () => { current = false; };
    }, [known, run.id]);
    return known !== undefined ? known : read?.runId === run.id ? read.artifactId : undefined;
}

function VisitorTellMe({ run, view, accountLifetime, site, version, bringsBack, inConversation }: TellMeProps & Readonly<{ version: DeploymentVersionView }>) {
    const readBegin = React.useCallback(async () => {
        const opened = await readRun(run.id);
        return (subject: CheckVisitorSubject | undefined) => readCheckStart(run, view, opened, subject);
    }, [run, view]);
    const goal = useDeploymentTestGoalCheck(accountLifetime, version, null, true, readBegin);
    const { sets } = useWorkflowTriggerSets(ALL_CHECKS, accountLifetime);
    if (goal === null) return null;
    if (goal.on) {
        const on = readExperimentKeptCheck(sets, goal.on);
        return on && <CheckRow check={on} accountLifetime={accountLifetime} />;
    }
    const back = bringsBack ? site.goBack : undefined;
    return <Offer inConversation={inConversation} words={t('experiments.tellMe.visitors')} onPress={goal.onOpen} note={back?.note}
        beside={back?.onPress ? <RoundButton testID="experiment-tell-me-back" size="normal" display="secondary" title={t('experimentVisitors.kept.bringBack')} onPress={back.onPress} /> : null} />;
}

/** The App's own words and the way to start, as plain as what stands around them. */
function Offer({ words, onPress, opening, beside, note, inConversation }: Pick<TellMeProps, 'inConversation'> & Readonly<{ words: string; onPress: () => void; opening?: boolean; beside?: React.ReactNode; note?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return <View testID="experiment-tell-me" style={styles.offer}>
        <Text variant={inConversation ? 'reading' : 'body'} style={styles.words}>{words}</Text>
        <View style={styles.buttons}>
            <RoundButton testID="experiment-tell-me-start" size="normal" title={t('viewChecks.start')} loading={opening} onPress={onPress}
                leading={<Icon name="bell" size={ICON_SIZE.xs} color={theme.colors.button.primary.tint} />} />
            {beside}
        </View>
        {note}
    </View>;
}

/** The check that is there: when it tells, when it looks, and what happens then. */
function CheckRow({ check, accountLifetime, format = formatCheckNumber }: Readonly<{ check: ExperimentKeptCheck; accountLifetime: ServerAccountScopeLifetime; format?: (value: number) => string }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { rule, when, next, triggerId, artifactId, name } = check;
    const title = !rule ? t('viewChecks.on')
        : rule.side === 'above' ? capitalizeExperimentWords(`${t('experiments.comparators.gt')} ${format(rule.limit)}`)
            : t('viewChecks.limitMark', { side: rule.side, limit: format(rule.limit) });
    const looks = when && checkLooksText(when, false, null);
    const then = next ? t('experiments.tellMe.next', next) : t('experiments.tellMe.tells');
    return <View testID="experiment-tell-me-check" style={[styles.row, phone ? styles.rowPhone : null]}>
        <View style={[styles.what, phone ? null : styles.grow]}>
            <Icon name="bell" size={ICON_SIZE.md} color={theme.colors.text.primary} />
            <View style={styles.lines}>
                <Text variant="body" emphasis="medium">{title}</Text>
                <Text variant="body" style={styles.quiet}>{check.on ? [looks && `${looks}.`, then].filter(Boolean).join(' ') : t('viewChecks.paused')}</Text>
            </View>
        </View>
        {triggerId === null ? null : <RoundButton testID="experiment-tell-me-change" size="normal" display="ghost" title={t('common.change')}
            onPress={() => fireAndForget(openMonitoringMetricCheck({ automationId: check.automationId, triggerId, name, ...(artifactId === null ? {} : { destination: { kind: 'data_view', artifactId } }) }, accountLifetime), { tag: 'ExperimentTellMe.change' })} />}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    offer: { gap: theme.space.s16 },
    words: { color: theme.colors.text.primary },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s10 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, paddingVertical: theme.space.s14, paddingHorizontal: theme.space.s16,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    rowPhone: { flexDirection: 'column', alignItems: 'stretch' },
    grow: { flex: 1 },
    what: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14 },
    lines: { flex: 1, gap: theme.space.s2 },
    quiet: { color: theme.colors.text.secondary },
}));
