import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { createAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import type { Href } from 'expo-router';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { describeAgentReadinessCause } from '@/components/sessions/model/sessionReadinessPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { Text } from '@/components/ui/text/Text';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { Typography } from '@/constants/Typography';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { joinList } from '@/utils/text/joinList';

import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { describeKnownWorkflowRunFailure, resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { useWorkflowLocatorRepair, type WorkflowLocatorRepairController, type WorkflowLocatorRepairState } from './useWorkflowLocatorRepair';
import { describeWorkflowLocator, type WorkflowControlWords } from '@happier-dev/plugin-ui/components';
import { readWorkflowLocatorRepairScope, type WorkflowLocatorFindings, type WorkflowMissingControl, type WorkflowStoppedTest } from './workflowLocatorRepair';
import { WorkflowRunFailureAgentActions, type WorkflowRunInvestigationSubject } from './WorkflowRunFailureAgentActions';
import { workflowRunStyles } from './workflowRunStyles';

/** What the Run page knows about a stopped step whose control wasn't found. */
export type WorkflowLocatorRepairSubject = Readonly<{
    runId: string;
    control: WorkflowMissingControl;
    /** Only the person who started the Run can search or accept; everybody else reads. */
    mayRepair: boolean;
    /** The Run's computer when it is known to be out of reach. */
    offlineMachine: string | null;
    /** Why the Run’s computer started no search by itself, as the Run recorded it. */
    searchRefusal: string | null;
    onOpenRun: (runId: string) => void;
    onReadFailedSteps: () => Promise<WorkflowMissingControl | null>;
}>;

export type WorkflowLocatorRepairCardProps = Readonly<{
    subject: WorkflowLocatorRepairSubject;
    investigationSubject: WorkflowRunInvestigationSubject | null;
    onDebugInEditor?: () => void;
    testIDPrefix: string;
}>;

/** `leads`: the one filled action. The Investigate control follows, or leads itself when nothing here does. */
type Say = Readonly<{
    mark: 'working' | IconName | React.ReactElement;
    title: string;
    body: string | null;
    action?: Readonly<{ id: string; title: string; leads: boolean; onPress: () => void; needsMachine: boolean; loading?: boolean }>;
    /** The way on that needs no other computer, beside `action`. */
    onSignIn?: () => void;
    /** The search's own Run, where its cause can be read and repaired. */
    onOpenSearch?: () => void;
    /** The tests a sentence above only counts, each list opening in place. */
    tests?: readonly Readonly<{ id: string; title: string; names: readonly string[] }>[];
}>;

/**
 * The stopped step of a test whose control wasn't found (QA lab `qbroke`): what the test knew, what is there now, and
 * one answer. Only the answer changes from state to state. It never says the repair works before the new Run passed.
 */
export function WorkflowLocatorRepairCard(props: WorkflowLocatorRepairCardProps): React.ReactElement {
    const { control, onReadFailedSteps, runId } = props.subject;
    const accountLifetime = useWorkflowAccountLifetime() ?? null;
    const repair = useWorkflowLocatorRepair({ runId, control, accountLifetime, onReadFailedSteps });
    const searchAgent = useStoppedSearchAgent(repair?.state ?? null, accountLifetime?.scope.serverId ?? null);
    return <WorkflowLocatorRepairView {...props} repair={repair} searchAgent={searchAgent} />;
}

/** The Agent of a search that stopped; `onSignIn` opens that Agent's own page on the computer the search ran on. */
export type WorkflowLocatorRepairSearchAgent = Readonly<{ name: string; onSignIn: (() => void) | null }>;

function useStoppedSearchAgent(state: WorkflowLocatorRepairState | null, serverId: string | null): WorkflowLocatorRepairSearchAgent | null {
    const router = useRouter();
    const present = useRoleEnginePresentation(serverId, { recorded: true });
    if (state?.kind !== 'search_stopped' || state.agentTarget === null) return null;
    const { agentTarget, errorCode, machineId } = state;
    const name = present({ agentTargetKey: resolveBackendTargetKeyV2(agentTarget) }).label;
    if (name === null) return null;
    // A custom Agent signs in with its own program, so it has no such page.
    const serverIdentityId = errorCode === 'agent_signed_out' && machineId !== null && serverId !== null && agentTarget.definitionId === undefined
        ? resolvePortableServerIdentityForRoutingId(serverId) : null;
    return { name, onSignIn: serverIdentityId === null ? null : () => router.push(createAgentSettingsRoute({
        agentId: agentTarget.identity.localId, identity: agentTarget.identity, machine: { machineId: machineId!, serverIdentityId } }) as Href) };
}

export function WorkflowLocatorRepairView(props: WorkflowLocatorRepairCardProps & Readonly<{
    repair: WorkflowLocatorRepairController | null;
    searchAgent: WorkflowLocatorRepairSearchAgent | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { repair, subject } = props;
    const { control } = subject;
    const testID = `${props.testIDPrefix}-locator-repair`;
    const before = React.useMemo(() => describeWorkflowLocator(control.locator), [control.locator]);
    const findings = repair !== null && 'findings' in repair.state ? repair.state.findings : null;
    const after = React.useMemo(() => findings?.proposals.map((proposal) => describeWorkflowLocator(proposal.locator)) ?? [], [findings]);
    const nothing = repair?.state.kind === 'nothing';
    const nothingFits = repair?.state.kind === 'nothing' && searchRuledOut(repair.state.findings);
    const phone = useDeviceType() === 'phone';
    const say = presentAnswer(repair, after, subject, props.searchAgent, phone);
    const count = control.testCount > 1 ? t('workflowLocatorRepair.stoppedTests', { count: control.testCount })
        : control.occurrences.length > 1 ? t('workflowLocatorRepair.stoppedPlaces', { count: control.occurrences.length }) : null;
    const unnamed = t(control.ambiguous ? 'workflowLocatorRepair.ambiguousUnnamed' : 'workflowLocatorRepair.notFoundUnnamed');
    // A control without a name of its own is known by the step that looked for it.
    const headline = before.name === null ? control.stepName ?? unnamed
        : t(control.ambiguous ? 'workflowLocatorRepair.ambiguous' : 'workflowLocatorRepair.notFound', { name: before.name });
    const missing = before.name === null && control.stepName !== null ? unnamed : null;
    const kind = repair?.state.kind;
    const notice = control.read === 'unreadable' && kind !== 'accepted' && say.action?.id !== 'read-tests' ? t('workflowLocatorRepair.onlyShown')
        : (control.read === 'more' || control.read === 'loading') && kind === 'unsearched' ? t('workflowLocatorRepair.moreToLoad') : null;
    const settled = repair?.state.kind === 'accepted';
    const action = say.action === undefined || (say.action.needsMachine && !subject.mayRepair) ? undefined : say.action;
    const buttons = action !== undefined || say.onSignIn !== undefined || say.onOpenSearch !== undefined || (props.onDebugInEditor !== undefined && !settled) ? <>
        {say.onSignIn === undefined ? null : <RoundButton
            testID={`${testID}-sign-in`}
            size="small"
            title={t('machineAgents.actionSignIn')}
            onPress={say.onSignIn}
        />}
        {action === undefined ? null : <RoundButton
            testID={`${testID}-${action.id}`}
            size="small"
            display={action.leads ? 'default' : 'secondary'}
            title={action.title}
            loading={action.loading === true}
            disabled={action.loading === true || (action.needsMachine && subject.offlineMachine !== null)}
            onPress={action.onPress}
        />}
        {say.onOpenSearch === undefined ? null : <RoundButton
            testID={`${testID}-open-search`}
            size="small"
            display="secondary"
            title={t('workflowLocatorRepair.action.openSearch')}
            onPress={say.onOpenSearch}
        />}
        {props.onDebugInEditor === undefined || settled ? null : <RoundButton
            testID={`${testID}-debug-in-editor`}
            size="small"
            display="secondary"
            title={t('workflows.run.debugInEditor')}
            onPress={props.onDebugInEditor}
        />}
    </> : null;
    // Whoever only looks, or whose computer is away, reads why the answer can't be given here.
    const blocked = action === undefined && say.action?.needsMachine === true ? t('workflowLocatorRepair.notYours')
        : action?.needsMachine === true && subject.offlineMachine !== null
            ? t('workflowLocatorRepair.offline', { machine: subject.offlineMachine }) : null;
    const waiting = repair?.waiting ?? null;
    return (
        <View testID={testID}><ListPresentationProvider value="page">
            <ItemGroup header="none">
                <SectionContentRow showDivider={false}>
                    <View style={styles.body}>
                        <View style={styles.head}>
                            <View style={styles.mark}><Icon name="minus-circle" size={ICON_SIZE.md} color={theme.colors.state.danger.foreground} /></View>
                            <View style={styles.words}>
                                <Text testID={`${testID}-headline`} style={styles.title} accessibilityRole="header">{headline}</Text>
                                {missing === null && count === null && notice === null ? null : <Text testID={`${testID}-count`} style={workflowRunStyles.provenance}>
                                    {[missing, count, notice].filter((line) => line !== null).join('. ')}
                                </Text>}
                            </View>
                        </View>
                        {/* Two controls without a name look the same here; how the test finds them stands below. */}
                        {(after.length > 0 ? after : [null]).map((words, index) => before.name === null && (words?.name ?? null) === null ? null : (
                            <View key={words?.raw ?? index} testID={`${testID}-pair`} style={styles.pair}>
                                <ControlTile caption={t('workflowLocatorRepair.before')} words={before} />
                                <View style={styles.arrow}><Icon name="arrow-right" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} /></View>
                                <ControlTile caption={t('workflowLocatorRepair.now')} words={words} found={words !== null} nothing={nothingFits} looking={say.mark === 'working'} />
                            </View>
                        ))}
                        <View testID={`${testID}-answer`} style={styles.head} accessibilityLiveRegion="polite" role="status">
                            <View style={styles.mark}>
                                {say.mark === 'working'
                                    ? <ActivitySpinner size={ICON_SIZE.sm} color={theme.colors.text.secondary} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} />
                                    : typeof say.mark === 'string'
                                        ? <Icon name={say.mark} size={ICON_SIZE.md} color={theme.colors.text.secondary} /> : say.mark}
                            </View>
                            <View style={styles.words}>
                                <Text testID={`${testID}-say`} style={styles.title}>{say.title}</Text>
                                {say.body === null ? null : <Text testID={`${testID}-why`} style={styles.why}>{say.body}</Text>}
                                {blocked === null ? null : <Text testID={`${testID}-blocked`} style={styles.why}>{blocked}</Text>}
                            </View>
                        </View>
                        {waiting === null ? null : <ActionApprovalPendingNotice
                            testID={`${testID}-approval`}
                            presentation="line"
                            message={t('approvals.waitingForYou')}
                            onOpenApproval={() => { showApprovalReview({ ...waiting, onDismissed: () => {} }); }}
                        />}
                        {/* After an accepted repair the new Run is the one way on; before it, a person can also decide it's a bug. */}
                        {props.investigationSubject !== null && !settled ? <WorkflowRunFailureAgentActions
                            subject={props.investigationSubject}
                            testIDPrefix={props.testIDPrefix}
                            emphasis={action?.leads === true || say.onSignIn !== undefined || !nothing ? 'secondary' : 'primary'}
                            actions={buttons}
                        /> : buttons === null ? null : <View style={workflowRunStyles.actions}>{buttons}</View>}
                    </View>
                </SectionContentRow>
                {say.tests?.map((list) => (
                    <CountedDisclosureItem key={list.id} testID={`${testID}-${list.id}`} title={list.title} count={list.names.length}>
                        <SectionContentRow showDivider={false}><View style={styles.names}>
                            {list.names.map((name, index) => <Text key={index} style={styles.why}>{name}</Text>)}
                        </View></SectionContentRow>
                    </CountedDisclosureItem>
                ))}
                <TechnicalDetailsDisclosure
                    testID={`${testID}-details`}
                    title={t('workflowLocatorRepair.details.title')}
                    lines={[
                        { key: 'before', label: t('workflowLocatorRepair.details.before'), value: before.raw },
                        ...after.map((words, index) => ({ key: `now-${index}`, label: t('workflowLocatorRepair.details.now'), value: words.raw })),
                    ]}
                />
            </ItemGroup>
        </ListPresentationProvider></View>
    );
}

/** One control as a person knows it, never drawn as something to press. */
function ControlTile(props: Readonly<{ caption: string; words: WorkflowControlWords | null; found?: boolean; nothing?: boolean; looking?: boolean }>) {
    const { words } = props;
    const kind = words === null ? null : [t(`workflowLocatorRepair.kind.${words.kind}`),
        words.context === null ? null : t('workflowLocatorRepair.inContext', { context: words.context })].filter(Boolean).join(' ');
    return (
        <View style={styles.tileColumn}>
            <View style={[styles.tile, props.found === true ? styles.tileFound : words === null ? styles.tileEmpty : null]}>
                {words === null
                    ? <Text style={styles.why}>{props.nothing === true ? t('workflowLocatorRepair.nothingFits') : props.looking === true ? '…' : '?'}</Text>
                    : <>
                        <Text style={styles.name} numberOfLines={3}>{words.name ?? kind}</Text>
                        {words.name === null ? null : <Text style={workflowRunStyles.provenance}>{kind}</Text>}
                    </>}
            </View>
            <Text style={workflowRunStyles.provenance}>{props.caption}</Text>
        </View>
    );
}

function presentAnswer(repair: WorkflowLocatorRepairController | null, after: readonly WorkflowControlWords[],
    subject: WorkflowLocatorRepairSubject, searchAgent: WorkflowLocatorRepairSearchAgent | null, phone: boolean): Say {
    if (repair === null) return { mark: 'working', title: t('common.loading'), body: null };
    const { state, problem, pending } = repair;
    const search = (title: string, leads: boolean) => ({ id: 'search', title, leads, onPress: repair.search, needsMachine: true, loading: pending === 'search' });
    if (problem?.during === 'read') {
        const shown = resolveWorkflowProblemPresentation(problem.error, 'run', { machineName: subject.offlineMachine });
        return { mark: 'warning-circle', title: shown.title, body: shown.message,
            action: { id: 'retry-read', title: t('common.retry'), leads: true, onPress: repair.retryRead, needsMachine: false } };
    }
    if (problem !== null) return presentRefusal(repair, problem, subject);
    switch (state.kind) {
        case 'checking': return { mark: 'working', title: t('common.loading'), body: null };
        case 'unsearched': return { mark: 'magnifying-glass', title: t('workflowLocatorRepair.unsearched.title'),
            // A reason this app doesn't know stays unsaid.
            body: [subject.searchRefusal === 'encryption_material_unavailable' ? t('workflowLocatorRepair.unsearched.notStarted') : null,
                t('workflowLocatorRepair.unsearched.body')].filter((line) => line !== null).join('\n'),
            action: search(t('workflowLocatorRepair.action.find'), true) };
        case 'looking': return { mark: 'working', title: t('workflowLocatorRepair.looking.title'), body: t('workflowLocatorRepair.looking.body'),
            onOpenSearch: () => subject.onOpenRun(state.searchRunId) };
        case 'search_stopped': {
            const signedOut = state.errorCode === 'agent_signed_out' && searchAgent !== null;
            const cause = signedOut ? describeAgentReadinessCause({ title: searchAgent.name, state: 'needsSignIn' })
                : state.errorCode === null ? null : describeKnownWorkflowRunFailure(state.errorCode, undefined, subject.offlineMachine)?.message ?? null;
            // Looking again leads only once nothing stands before it. Whoever only reads has no computer to sign in on.
            const onSignIn = signedOut && subject.mayRepair ? searchAgent.onSignIn : null;
            return { mark: 'warning-circle',
                title: searchAgent === null || signedOut ? t('workflowLocatorRepair.searchStopped.title') : t('workflowLocatorRepair.searchStoppedBy', { agent: searchAgent.name }),
                body: [cause, t('workflowLocatorRepair.searchStopped.body')].filter((line) => line !== null).join('\n'),
                ...(onSignIn === null ? {} : { onSignIn }),
                action: search(t('workflowLocatorRepair.action.again'), onSignIn === null), onOpenSearch: () => subject.onOpenRun(state.searchRunId) };
        }
        case 'nothing': return { mark: 'magnifying-glass', body: explainNothing(state.findings, subject.offlineMachine),
            title: t(searchRuledOut(state.findings) ? 'workflowLocatorRepair.nothing.title' : 'workflowLocatorRepair.nothing.undecided'),
            action: search(t('workflowLocatorRepair.action.again'), false) };
        case 'found': return { mark: 'magnifying-glass', ...presentFound(repair, state.findings, after, subject, phone) };
        case 'accepted': {
            const run = describeWorkflowRunState(state.run);
            const passed = state.run.state === 'succeeded' && run.variant !== 'danger';
            const line = passed ? 'passed' as const : state.run.state === 'failed' ? 'red' as const
                : state.run.state === 'queued' || state.run.state === 'claimed' || state.run.state === 'running' ? 'running' as const : null;
            return { mark: line === 'running' ? 'working' : <WorkflowRunStateMark presentation={run} />,
                title: line === null ? run.label : t(`workflowLocatorRepair.${line}.title`),
                body: line === null ? t('workflowLocatorRepair.open') : t(`workflowLocatorRepair.${line}.body`),
                action: { id: 'open-run', title: t('workflowLocatorRepair.action.openRun'), leads: true, needsMachine: false,
                    onPress: () => subject.onOpenRun(state.run.id) } };
        }
    }
}

/** So many tests a sentence names; a longer list says how many more there are, and opens below. */
const NAMED_TESTS = 3;

function nameTests(tests: readonly WorkflowStoppedTest[]): string {
    const named = tests.slice(0, NAMED_TESTS).map((test) => t('workflowLocatorRepair.testName', { name: test.name }));
    return joinList(tests.length > NAMED_TESTS ? [...named, t('workflowLocatorRepair.moreTests', { count: tests.length - NAMED_TESTS })] : named);
}

/** The proposal, the tests a yes changes by name, and the ones it leaves out. It asks only once it can name them all. */
function presentFound(repair: WorkflowLocatorRepairController, findings: WorkflowLocatorFindings, after: readonly WorkflowControlWords[],
    subject: WorkflowLocatorRepairSubject, phone: boolean): Pick<Say, 'title' | 'body' | 'action' | 'tests'> {
    const { control } = subject;
    const name = after.length === 1 ? after[0]!.name : null;
    const reading = control.read === 'more' || control.read === 'loading';
    const scope = readWorkflowLocatorRepairScope(control, findings);
    const count = reading ? null : scope.runsAgain;
    const leftOut = scope.leftOut.flatMap((group) => group.tests);
    const long = (id: string, title: string, tests: readonly WorkflowStoppedTest[]) =>
        tests.length > NAMED_TESTS ? [{ id, title, names: tests.map((test) => test.name) }] : [];
    const covers = reading ? [t('common.loading')] : scope.unnamed ? [t('workflowLocatorRepair.found.unread')] : [
        t('workflowLocatorRepair.found.changes', { tests: nameTests(scope.changed) }),
        ...scope.leftOut.map((group) => [t('workflowLocatorRepair.found.leftOut', { tests: nameTests(group.tests) }),
            group.answer === null ? t('workflowLocatorRepair.found.notSearched') : explainNoRepair(group.answer, subject.offlineMachine)].join(' ')),
        ...(scope.alsoStopsElsewhere ? [t('workflowLocatorRepair.found.partly', { count: findings.accepted.length,
            total: new Set([...findings.accepted, ...findings.unresolved.map(({ occurrence }) => occurrence), ...control.occurrences]).size })] : []),
    ];
    return {
        title: name === null ? t('workflowLocatorRepair.found.titleUnnamed') : t('workflowLocatorRepair.found.title', { name }),
        body: [...findings.proposals.map((proposal) => proposal.reason), t('workflowLocatorRepair.found.proof'), ...covers,
            t('workflowLocatorRepair.found.checksStay', { count })].join('\n'),
        ...(reading || scope.unnamed ? {} : { tests: [...long('changes', t('workflowLocatorRepair.found.changesTitle'), scope.changed),
            ...long('left-out', t('workflowLocatorRepair.found.leftOutTitle'), leftOut)] }),
        // With every page here nothing is left to load: a step whose record can't be opened stays unnamed, and unasked.
        action: !reading && scope.unnamed ? control.read === 'all' ? undefined
            : { id: 'read-tests', title: t('common.retry'), leads: true, onPress: () => { void subject.onReadFailedSteps(); }, needsMachine: false }
            : { id: 'accept', title: count === null || phone ? t('workflowLocatorRepair.action.accept') : t('workflowLocatorRepair.action.acceptTests', { count }), leads: true, onPress: repair.accept, needsMachine: true,
                loading: reading || repair.pending === 'accept' },
    };
}

/** Only an answer that looked and found nothing says something about the page. The others leave it open. */
function searchRuledOut(findings: WorkflowLocatorFindings): boolean {
    const reason = findings.unresolved[0]?.reason;
    return reason === undefined || reason === 'no_replacement';
}

function explainNothing(findings: WorkflowLocatorFindings, machine: string | null): string {
    const [first] = findings.unresolved;
    return first === undefined ? t('workflowLocatorRepair.nothing.body') : explainNoRepair(first, machine);
}

/** Why one stop has no repair: what the search found, or why it couldn't look at the test at all. */
function explainNoRepair(answer: WorkflowLocatorFindings['unresolved'][number], machine: string | null): string {
    switch (answer.reason) {
        case 'browser_proof_unavailable': return t('workflowLocatorRepair.nothing.unproven');
        case 'browser_proof_stale': return t('workflowLocatorRepair.nothing.changedMeanwhile');
        case 'no_answer': return t('workflowLocatorRepair.nothing.noAnswer');
        case 'no_replacement': return answer.explanation ?? t('workflowLocatorRepair.nothing.body');
        case 'source_refused': return answer.errorCode === 'currentness_conflict' ? t('workflowLocatorRepair.found.stepChanged')
            : describeKnownWorkflowRunFailure(answer.errorCode, undefined, machine)?.message ?? t('workflowLocatorRepair.found.stepUnread');
    }
}

function presentRefusal(repair: WorkflowLocatorRepairController, problem: NonNullable<WorkflowLocatorRepairController['problem']>,
    subject: WorkflowLocatorRepairSubject): Say {
    const code = problem.error instanceof WorkflowActionError ? problem.error.rawCode : null;
    const { saved } = problem;
    const allSaved = saved !== null && saved.total > 0 && saved.done === saved.total;
    const partly = saved !== null && saved.done > 0 && !allSaved;
    // Somebody changed the step: neither searching nor accepting on this Run can help any more.
    if (code === 'currentness_conflict') {
        const changed = { title: t('workflowLocatorRepair.changed.title'), body: t('workflowLocatorRepair.changed.body') };
        return { mark: 'warning-circle', ...(partly
            ? { title: t('workflowLocatorRepair.halfSaved', saved), body: `${changed.title}\n${changed.body}` } : changed) };
    }
    const details = problem.error instanceof WorkflowActionError ? problem.error.rawDetails : undefined;
    if (typeof details === 'object' && details !== null && 'code' in details && details.code === 'conflicting_locator_proposals') {
        return { mark: 'warning-circle', title: t('workflowLocatorRepair.conflicting.title'), body: t('workflowLocatorRepair.conflicting.body') };
    }
    // The test needs no Agent, so its own steps hold nothing to choose. Looking again would ask the same Agent.
    if (problem.during === 'search' && code === 'target_unavailable' && typeof details === 'object' && details !== null
        && 'reason' in details && details.reason === 'selection_unavailable') {
        return { mark: 'warning-circle', title: t('workflowLocatorRepair.noAgent.title'),
            body: t('workflowLocatorRepair.noAgent.body', { field: t('workflowSuites.settings.repairAgent') }) };
    }
    const shown = resolveWorkflowProblemPresentation(problem.error, 'run', { machineName: subject.offlineMachine });
    // What is already saved leads, and then only a cause the owner can name follows it.
    const outcome = allSaved ? t('workflowLocatorRepair.notStarted') : partly ? t('workflowLocatorRepair.halfSaved', saved) : null;
    return {
        mark: 'warning-circle',
        title: outcome ?? shown.title,
        body: outcome === null ? shown.message === shown.title ? null : shown.message
            : code === null ? null : describeKnownWorkflowRunFailure(code, undefined, subject.offlineMachine)?.message ?? null,
        action: { id: problem.during, leads: true, needsMachine: true, loading: false, onPress: problem.during === 'search' ? repair.search : repair.accept,
            title: problem.during === 'search' ? t('workflowLocatorRepair.action.again')
                : t(allSaved ? 'workflowLocatorRepair.action.start' : partly ? 'workflowLocatorRepair.action.saveRest' : 'workflowLocatorRepair.action.accept') },
    };
}

const TILE_HEIGHT = 60;

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s16, paddingVertical: theme.space.s4 },
    head: { flexDirection: 'row', gap: theme.space.s10 },
    /** A mark's box is its line's height, so it sits on the first line at every text size. */
    mark: { width: ICON_SIZE.md, height: ICON_SIZE.md, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    names: { gap: theme.space.s4 },
    why: { ...Typography.variant('body', 'regular'), color: theme.colors.text.secondary },
    pair: { flexDirection: 'row', gap: theme.space.s8 },
    /** Beside the tiles, not their captions. */
    arrow: { height: TILE_HEIGHT, justifyContent: 'center' },
    tileColumn: { flex: 1, minWidth: 0, gap: theme.space.s6 },
    tile: { flexGrow: 1, minHeight: TILE_HEIGHT, justifyContent: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10,
        borderRadius: theme.borderRadius.md, borderWidth: 1, borderColor: 'transparent', backgroundColor: theme.colors.surface.inset },
    tileFound: { borderColor: theme.colors.border.focus },
    tileEmpty: { borderStyle: 'dashed', borderColor: theme.colors.border.default, backgroundColor: 'transparent' },
    name: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
}));
