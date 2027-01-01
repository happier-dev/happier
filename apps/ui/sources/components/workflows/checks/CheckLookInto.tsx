import * as React from 'react';
import { View } from 'react-native';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { WorkflowResolvedInputsV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { ExperimentStartWindow } from '@/components/experiments/ExperimentStartWindow';
import { readExperimentStart, writeExperimentStartInputs, type ExperimentVisitorBinding } from '@/components/experiments/experimentStartInputs';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { describeExperimentRequest } from '@/components/experiments/experimentCopy';
import { answerExperimentFrom, type ExperimentAnswerSource, type ExperimentStartDraft, type ExperimentStartSeed, type ExperimentStartSubject } from '@/components/experiments/experimentStartDraft';
import { initialExperimentVisitorDraft } from '@/components/experiments/experimentVisitorDraft';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { Icon } from '@/components/ui/icons/Icon';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { WorkflowAccountLifetimeProvider } from '@/components/workflows/workflowAccountScope';
import { t } from '@/text';

import { sayWithComputer } from './checkFormat';
import { checkImproveRecipe, type HomeCheckImprove } from './homeCheckLook';
import { experimentRolesFor, useWorkflowRunRoleSelections, workflowUsedRoleIds, WorkflowRunRoles } from '../run/WorkflowRunRoles';
import type { HomeCheckImproveSetup } from './viewCheck';

/** The Agent's card brings the Workflow editor with it, so it loads with the first check that asks an Agent. */
const CheckLookAgent = retryableLazy(async () => ({ default: (await import('./CheckLookAgent')).CheckLookAgent }));

export type CheckThen = 'tell' | 'look' | 'improve' | 'run_own';

/** What follows a crossing. All begin with the message; only an Agent uses AI. */
export function CheckThenChoice(props: Readonly<{ value: CheckThen; phone: boolean; canRunOwn: boolean; onChange: (then: CheckThen) => void }>) {
    return <SelectionTiles<CheckThen> value={props.value} onChange={id => { if (id !== null) props.onChange(id); }}
        options={[{ id: 'tell', title: t('viewChecks.tellMe'), icon: 'bell' }, { id: 'look', title: t('viewChecks.lookInto'), icon: 'magnifying-glass' },
            { id: 'improve', title: t('experiments.improve'), icon: 'rocket-launch' }, ...(props.canRunOwn ? [{ id: 'run_own' as const, title: t('viewChecks.runOwn'), icon: 'play' as const }] : [])]}
        accessibilityLabel={t('viewChecks.then')} testIdPrefix="view-check.then" selectionMark="outline" density="compact" glyphPlacement={props.phone ? 'beside' : 'above'} tileGap="tight"
        minimumColumns={!props.canRunOwn ? 3 : props.phone ? 2 : 4} {...(props.canRunOwn && props.phone ? { maximumColumns: 2 } : {})} minimumTileWidth={96} />;
}

export type CheckVisitorSubject = ExperimentVisitorBinding & Readonly<{
    site: NonNullable<ExperimentStartSubject['visitors']>;
}>;

type CheckImproveStartProps = Readonly<{
    setup: HomeCheckImproveSetup;
    saved?: HomeCheckImprove;
    visitorSubject?: CheckVisitorSubject;
    /** Who answers, where the check already asked; the rest of what was saved stays. */
    answerFrom?: ExperimentAnswerSource;
    machineId: string;
    accountLifetime: ServerAccountScopeLifetime;
    onConfigure: (setup: HomeCheckImprove) => boolean;
    /** An Agent was asked to work out how it is measured, so nothing is kept yet. */
    onAsked?: () => void;
}>;

/** Opens the ordinary experiment window from the check's follow-up choice. */
export function openCheckImproveStart(props: CheckImproveStartProps | Readonly<{
    setup: HomeCheckImproveSetup;
    reading?: number;
    evidence: string;
    onReview: (seed: ExperimentStartSeed) => void;
}>): void {
    if ('onReview' in props) {
        const { setup, reading, evidence } = props;
        props.onReview({ draft: { ...startFromCheck(setup), note: [setup.note, evidence].filter(Boolean).join('\n') },
            subject: { heading: null, ...(reading === undefined ? {} : { stated: [reading, setup.unit].filter(Boolean).join(' ') }) },
            requireComparator: setup.comparator === null });
        return;
    }
    Modal.show({ component: CheckImproveStart, props });
}

function startFromCheck(setup: HomeCheckImproveSetup): Partial<ExperimentStartDraft> {
    return { objective: setup.objective, ...(setup.comparator === null ? {} : { comparator: setup.comparator }),
        goodEnough: setup.goodEnough, unit: setup.unit, afterRound: 'ask_me', mustStay: setup.mustStay, note: setup.note };
}

/** The answer the check already asked for. Its own number stays good enough where both are counted in the same unit. */
function answerCheckFrom(answerFrom: ExperimentAnswerSource | undefined, draft: Partial<ExperimentStartDraft>, setup: HomeCheckImproveSetup, subject: ExperimentStartSubject): Partial<ExperimentStartDraft> {
    if (answerFrom === undefined || answerFrom === (draft.answerFrom ?? 'measurement')) return draft;
    const next = answerExperimentFrom(answerFrom, subject, draft.visitors ?? initialExperimentVisitorDraft(Date.now()));
    const unit = next.unit || setup.unit;
    return { ...draft, ...next, ...(unit === setup.unit ? { unit, goodEnough: setup.goodEnough } : {}) };
}

function CheckImproveStart(props: CheckImproveStartProps & CustomModalInjectedProps) {
    return <WorkflowAccountLifetimeProvider value={props.accountLifetime}><CheckImproveFields {...props} /></WorkflowAccountLifetimeProvider>;
}

function CheckImproveFields(props: CheckImproveStartProps & CustomModalInjectedProps) {
    const { accountLifetime, setup, onConfigure, onAsked, saved, onClose, setChrome } = props;
    const [target, setTarget] = React.useState<WorkflowAuthoringTarget>(saved?.project ?? { machineId: props.machineId, directory: '' });
    const [problem, setProblem] = React.useState<string | null>(null);
    const machineName = useServerScopedMachineLabel(accountLifetime.scope.serverId, target.machineId);
    const visitor = props.visitorSubject;
    const reopened = saved ? readExperimentStart(saved.inputs) : null;
    const subject: ExperimentStartSubject = { ...reopened?.subject, heading: null, now: null, versions: reopened?.subject.versions ?? [],
        ...(visitor ? { visitors: visitor.site } : reopened?.draft.answerFrom === 'visitors' ? { visitors: {} } : {}) };
    const draft = answerCheckFrom(props.answerFrom, reopened?.draft ?? startFromCheck(setup), setup, subject);
    const project = isWorkflowProjectTarget(target) && target.directory.trim() !== '' ? target : null;
    const recipe = checkImproveRecipe();
    const roleIds = React.useMemo(() => workflowUsedRoleIds(recipe), [recipe]);
    const [agentChoices, setAgentChoices] = React.useState<readonly RoleOverrideV1[]>(saved?.roles ?? []);
    const roles = useWorkflowRunRoleSelections(recipe, roleIds, agentChoices, { enabled: roleIds.length > 0,
        start: { serverId: accountLifetime.scope.serverId, machineId: target.machineId } });
    const finish = async (choice: ExperimentStartDraft) => {
        setProblem(null);
        if (!project || !accountLifetime.isCurrent()) return false;
        if (choice.answerFrom === 'measurement' && choice.measurement === null) {
            const outcome = await openOrdinaryNewSessionSeed({
                scope: accountLifetime.scope, isCurrent: () => accountLifetime.isCurrent(),
                seed: { prompt: describeExperimentRequest(subject, choice), placement: { kind: 'exactTarget',
                    serverId: accountLifetime.scope.serverId, machineId: project.machineId, directory: project.directory } },
            });
            if (outcome.kind === 'opened') {
                onAsked?.();
                return true;
            }
            setProblem(t('pluginRuntime.actionUnavailable'));
            return false;
        }
        const inputs = WorkflowResolvedInputsV1Schema.safeParse(writeExperimentStartInputs(subject, {
            ...choice, way: 'keep_trying', afterRound: 'ask_me',
            ...(choice.visitors ? { visitors: { ...choice.visitors, winner: 'person' } } : {}),
        }, saved?.inputs, undefined, 'crossing', visitor));
        if (!inputs.success) {
            setProblem(t('pluginRuntime.actionUnavailable'));
            return false;
        }
        return onConfigure({ inputs: inputs.data, project, roles: roles.startOverrides });
    };
    return <ExperimentStartWindow subject={subject} draft={draft} onClose={onClose} setChrome={setChrome} onStart={finish} submitTitle={t('common.done')}
            blocked={project === null} problem={problem} requireProjectForAgent strictComparators requireComparator={!reopened && setup.comparator === null}
            agents={(way) => <WorkflowRunRoles roles={experimentRolesFor(way, roles)} overrides={agentChoices} onChange={setAgentChoices} pending={false} engineOnly
                prefix="check-improve" serverId={accountLifetime.scope.serverId} machineId={target.machineId} directory={project?.directory} />}
            place={<WorkflowProjectTargetControl purpose="workflow" presentation="inline" accountLifetime={accountLifetime}
                target={target} onChange={setTarget} machineName={machineName} directoryEditable
                testIDPrefix="check-improve-place" />} />;
}

/** What comes when, the Agent that looks into it, and the computer it needs. */
export function CheckLooksInto(props: React.ComponentProps<typeof CheckLookAgent> & Readonly<{
    computer: string;
    /** Another computer can be chosen for it. */
    change?: React.ReactNode;
    /** An encrypted Account's Home writes a notice without the check's name, so what was found stands with the check. */
    apart: boolean;
}>) {
    const styles = stylesheet;
    const { computer, change, apart, ...agent } = props;
    return <>
        <Text variant="meta" style={styles.quiet}>{t(apart ? 'viewChecks.lookOrderApart' : 'viewChecks.lookOrder')}</Text>
        <CheckAgentCard {...agent} />
        <CheckStartsWhenOn testID="view-check.look.computer" computer={computer} change={change} />
    </>;
}

/** The card of the check's Agent, with its room while it is fetched. */
export function CheckAgentCard(agent: React.ComponentProps<typeof CheckLookAgent>) {
    const styles = stylesheet;
    return <React.Suspense fallback={<View style={styles.room}><SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /></View>}>
        {/* The check's own Home answers which Agents and workspaces there are. */}
        <WorkflowAccountLifetimeProvider value={agent.lifetime}><CheckLookAgent {...agent} /></WorkflowAccountLifetimeProvider>
    </React.Suspense>;
}

/** An Agent works on a computer, whoever looks at the number. */
export function CheckStartsWhenOn({ testID, computer, change }: Readonly<{ testID: string; computer: string; change?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return <View style={styles.line}>
        <Icon name="desktop" size={14} color={theme.colors.text.secondary} />
        <Text testID={testID} variant="meta" style={[styles.quiet, styles.words]}>{sayWithComputer(computer, name => t('viewChecks.startsWhenOn', { computer: name }))}</Text>
        {change}
    </View>;
}

/** What a check of the Home needs a computer for, another one of the person's can do; one that is off starts it once it is on. */
export function CheckChangeComputer(props: Readonly<{ computer: string; machineId: string; lifetime: ServerAccountScopeLifetime; onChange: (machineId: string) => void }>) {
    const target = React.useMemo(() => ({ machineId: props.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 }), [props.machineId]);
    return <WorkflowProjectTargetControl purpose="trigger" presentation="sentence" part="machine" waitsForOwnComputer accountLifetime={props.lifetime}
        target={target} machineName={props.computer} machineEditable onChange={({ machineId }) => { if (machineId !== undefined) props.onChange(machineId); }} testIDPrefix="view-check-computer"
        renderChip={({ field, anchorRef, open, disabled, onPress }) => field === 'folder' ? null : <View ref={anchorRef} collapsable={false} style={stylesheet.change}>
            <TextLinkButton testID="view-check.change-computer" size="meta" label={t('viewChecks.change')} accessibilityLabel={joinHappierFacts(t('viewChecks.change'), props.computer)}
                expanded={open} disabled={disabled} onPress={onPress} />
        </View>} />;
}

const stylesheet = StyleSheet.create(theme => ({
    room: { minHeight: 200 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    words: { flexShrink: 1 },
    change: { alignSelf: 'flex-start' },
    quiet: { color: theme.colors.text.secondary },
}));
