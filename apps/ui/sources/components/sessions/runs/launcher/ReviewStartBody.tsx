import * as React from 'react';
import { View } from 'react-native';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { ReviewStartSteps, type ReviewStartStepsProps } from '@/components/reviews/start/ReviewStartSteps';
import { ReviewStartOptions, type ReviewStartOptionsProps } from '@/components/reviews/start/ReviewStartOptions';
import { ReviewStartSubject, type ReviewStartChangeArea, type ReviewStartSubjectChanges } from '@/components/reviews/start/ReviewStartSubject';
import { ReviewStartAudienceRow } from '@/components/reviews/start/ReviewStartAudienceRow';
import { useReviewCreationAudience, type ReviewStartProjectSubject } from '@/components/reviews/start/useReviewCreationAudience';
import { isWorkflowProjectTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSourceFromDiscovery, type ContextualStartSource } from '@/components/sessions/authoring/ContextualStartComposer';
import { useExecutableParticipantDiscovery, type ExecutableParticipantDiscovery } from '@/components/discussions/useExecutableParticipantSections';
import type { AuthoredAgentParticipantSelectionV1, AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { participantStartAsKey, useParticipantStartAsSources, type ParticipantStartAsSources } from '@/components/sessions/authoring/useParticipantStartAs';
import { ReviewChangeTypeSchema, reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ReviewEngineInventory } from '@happier-dev/protocol/reviews/reviewEngines';
import { ScmComparisonSourceSchema } from '@happier-dev/protocol/scm/comparison';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { ReviewPersonRequirementControl } from '@/components/reviews/ReviewPersonRequirementControl';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SharePrincipalVisual } from '@happier-dev/plugin-ui/components';
import { useUnistyles } from 'react-native-unistyles';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { t } from '@/text';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { type readReviewLauncherCostConsents, readReviewLauncherReviewers, readReviewLauncherSteps, readReviewInventoryItemForReviewer, updateReviewLauncherStepInput, selectReviewLauncherEngines, isReviewLauncherRoleReviewer, reviewLauncherRoleRowId } from './reviewLauncherSelection';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { presentReviewLauncherReviewer, readReviewLauncherReviewerReason, resolveReviewLauncherRoleChoice, type ReviewLauncherInheritedModel } from './reviewLauncherReviewerPresentation';

const ADMISSIBLE = { who: ['role', 'preset', 'newAgent', 'engine', 'session', 'bot', 'person'], machine: 'fixed', folder: 'fixed' } as const;
const AUTHORED_REVIEWERS = ['role', 'preset'] as const;
const NO_ROLES: readonly RoleRailItem[] = [];

type Props = Readonly<{
    input: Record<string, unknown>;
    onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    source: ContextualStartSource;
    choices: readonly ExecutionRunLauncherBackendChoice[];
    costConsents?: ReturnType<typeof readReviewLauncherCostConsents>;
    rememberedOptions?: (reviewer: Extract<ReviewReviewerSelectionV1, { kind: 'engine' }>) => Record<string, unknown> | undefined;
    counts?: ReviewStartOptionsProps['counts'];
    inheritedModel?: ReviewLauncherInheritedModel;
    /** The Roles that can review, each a row of Who that runs on its own Agent, else on this start's. */
    roles?: readonly RoleRailItem[];
    /** The start's own Agent (its Session's), where a Role without an engine reviews first. */
    ownTargetKey?: string | null;
    transcriptAvailable: boolean;
    /** A Session can take the fixes: the one this start belongs to, or the one that runs what a selection returns. */
    fixable?: boolean;
    focusInComposer?: ReviewStartStepsProps['focusInComposer'];
    inventory?: ReviewEngineInventory;
    walkthrough: boolean;
    /** False when what this start returns has no place for a walkthrough. */
    walkthroughOffered?: boolean;
    disabled: boolean;
    details?: ReadonlyMap<string, () => React.ReactNode>;
    consumerSessionId?: string | null;
    /** The opened Session a Session start reviews; its accepted Project decides the Team audience. */
    session?: Extract<ReviewStartProjectSubject, { kind: 'session' }>['session'];
    /** The options of a step's chosen reviewers, by their Who row. */
    stepDetails?: (input: Record<string, unknown>, setInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>) =>
        ReadonlyMap<string, () => React.ReactNode>;
    narrator?: ReviewStartOptionsProps['narrator'];
    credentials?: React.ReactNode;
    onSaveAsWorkflow?: () => void;
    /**
     * What to review, first in the sheet: the change areas the action offers and what each holds, and a branch
     * when the checkout is on one (its commits, compared with the base chosen beside it).
     */
    subject?: Readonly<{ options: readonly ReviewStartChangeArea[]; changes?: Partial<Record<ReviewStartChangeArea, ReviewStartSubjectChanges>> | null;
        branch?: ReviewStartBranchSubject | null;
        /** Comparing with a commit the person names: its input, drawn under the field when chosen. */
        commit?: Readonly<{ renderBase: () => React.ReactNode; onChange?: (commit: string) => void }> | null;
        /** The comparison captured in Changes, when this start reviews it: the field names it and offers nothing else. */
        capturedComparison?: Readonly<{ label: string; detail?: string | null }> | null }> | null;
    /** The host's own setting inside Advanced. */
    more?: ReviewStartOptionsProps['more'];
}>;

export type ReviewStartBranchSubject = Readonly<{
    head: string | null;
    defaultBase: string | null;
    renderBase: (base: string | null, onChange: (branch: string) => void) => React.ReactNode;
}>;

/** A branch review is the protocol's committed changes against an explicit base branch. */
function readReviewBaseBranch(input: Record<string, unknown>): string | null {
    const base = input.base;
    if (!base || typeof base !== 'object' || (base as { kind?: unknown }).kind !== 'branch') return null;
    const branch = (base as { baseBranch?: unknown }).baseBranch;
    return typeof branch === 'string' ? branch : '';
}

/** The commit a Review compares with, when it compares with one. */
function readReviewBaseCommit(input: Record<string, unknown>): string | null {
    const base = input.base;
    if (!base || typeof base !== 'object' || (base as { kind?: unknown }).kind !== 'commit') return null;
    const commit = (base as { baseCommit?: unknown }).baseCommit;
    return typeof commit === 'string' ? commit : '';
}

type ParticipantDiscoverySnapshot = Readonly<{ owner: ServerAccountScopeLifetime; value: ExecutableParticipantDiscovery }>;
type Placement = AuthoredAgentParticipantSelectionV1['placement'];
type ChoiceDiscoverySnapshot = Readonly<{ owner: ServerAccountScopeLifetime; machineId: string; sources: ParticipantStartAsSources | null }>;

function ReviewStartAsDiscovery(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    machineId: string;
    onChange: (snapshot: ChoiceDiscoverySnapshot) => void;
}>) {
    const { lifetime, machineId, onChange } = props;
    const sources = useParticipantStartAsSources(lifetime, machineId);
    React.useLayoutEffect(() => {
        onChange({ owner: readServerAccountScopeOwnerLifetime(lifetime), machineId, sources });
    }, [lifetime, machineId, onChange, sources]);
    return null;
}

/** Only this leaf subscribes to the Home corpus; publishing it leaves the authored steps mounted. */
const ReviewParticipantDiscovery = React.memo(function ReviewParticipantDiscovery(props: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    enabled: boolean;
    onChange: (snapshot: ParticipantDiscoverySnapshot) => void;
}>) {
    const [readinessSessionId, onReadinessSessionChange] = React.useState<string | null>(null);
    const value = useExecutableParticipantDiscovery({ accountLifetime: props.accountLifetime, enabled: props.enabled,
        readinessSessionId, onReadinessSessionChange });
    const { accountLifetime, onChange } = props;
    React.useLayoutEffect(() => { onChange({ owner: readServerAccountScopeOwnerLifetime(accountLifetime), value }); },
        [accountLifetime, onChange, value]);
    return null;
});

/** Bind the visual owner's steps to the retained Run draft and its existing Who source. */
export function ReviewStartBody(props: Props) {
    const steps = React.useMemo(() => readReviewLauncherSteps(props.input), [props.input.steps, props.input.reviewers]);
    const previousGroups = React.useRef<readonly (typeof steps[number]['reviewers'])[] | undefined>(undefined);
    const reviewerGroups = retainShallow(previousGroups.current, steps.map(step => step.reviewers));
    React.useLayoutEffect(() => { previousGroups.current = reviewerGroups; }, [reviewerGroups]);
    const selections = React.useMemo(() => reviewerGroups.flat(), [reviewerGroups]);
    const labels = useExecutableParticipantLabels(selections, props.source.where?.accountLifetime?.scope.serverId ?? null);
    const { onChange } = props;
    const update = React.useCallback((next: typeof steps) => onChange(previous => ({ ...previous, steps: next, reviewers: next[0]?.reviewers ?? [] })), [onChange]);
    const [whoDemanded, setWhoDemanded] = React.useState(true);
    const [participantSnapshot, setParticipantSnapshot] = React.useState<ParticipantDiscoverySnapshot | null>(null);
    const [choiceSnapshot, setChoiceSnapshot] = React.useState<ChoiceDiscoverySnapshot | null>(null);
    const accountLifetime = props.source.where?.accountLifetime;
    // A new Review previews the Team audience its Project gets; a further round keeps the Review's admitted audience.
    const whereTarget = props.source.where?.target;
    const project = whereTarget && isWorkflowProjectTarget(whereTarget) ? whereTarget : null;
    const whereMachineId = project?.machineId ?? null;
    const directory = project?.directory;
    const home = accountLifetime?.scope.serverId;
    const placement = React.useMemo<Placement | null>(() => home && whereMachineId && directory
        ? { executionTarget: { serverId: home, machineId: whereMachineId }, directory: { kind: 'path', path: directory } }
        : null, [home, whereMachineId, directory]);
    const choices = choiceSnapshot && choiceSnapshot.machineId === whereMachineId && accountLifetime
        && choiceSnapshot.owner === readServerAccountScopeOwnerLifetime(accountLifetime) ? choiceSnapshot.sources : null;
    const audience = useReviewCreationAudience({ scope: accountLifetime?.scope ?? null,
        subject: props.consumerSessionId ? { kind: 'session', session: props.session ?? null }
            : whereTarget && isWorkflowProjectTarget(whereTarget) && whereTarget.directory
                ? { kind: 'detached', machineId: whereTarget.machineId, directory: whereTarget.directory } : null,
        enabled: props.source.enabled && props.input.reviewRound === undefined });
    const participantDiscovery = accountLifetime && participantSnapshot?.owner === readServerAccountScopeOwnerLifetime(accountLifetime)
        ? participantSnapshot.value : null;
    const { steps: _steps, reviewers: _reviewers, ...sharedFields } = props.input;
    const previousInput = React.useRef<Record<string, unknown> | undefined>(undefined);
    const sharedInput = retainShallow(previousInput.current, sharedFields);
    React.useLayoutEffect(() => { previousInput.current = sharedInput; }, [sharedInput]);
    const whoProps = React.useMemo<Props>(() => ({ input: sharedInput, onChange, source: props.source, choices: props.choices,
        inheritedModel: props.inheritedModel, roles: props.roles, ownTargetKey: props.ownTargetKey, disabled: props.disabled, details: props.details,
        consumerSessionId: props.consumerSessionId, stepDetails: props.stepDetails,
        transcriptAvailable: props.transcriptAvailable, walkthrough: props.walkthrough }),
    [sharedInput, onChange, props.source, props.choices, props.inheritedModel, props.roles, props.ownTargetKey, props.disabled, props.details,
        props.consumerSessionId, props.stepDetails, props.transcriptAvailable, props.walkthrough]);
    const renderWho = React.useCallback<ReviewStartStepsProps['renderWho']>((stepIndex, step) => <StepWho {...whoProps}
        stepIndex={stepIndex} step={step} participantDiscovery={participantDiscovery} placement={placement}
        startAsChoices={choices} />, [whoProps, participantDiscovery, placement, choices]);
    const labelsByReviewer = React.useMemo(() => new Map(selections.map((reviewer, index) => [reviewer, labels[index]])), [selections, labels]);
    const presentReviewer = React.useCallback<ReviewStartStepsProps['presentReviewer']>(reviewer => {
        const choice = reviewer.kind === 'engine' ? props.choices.find(choice => (choice.reviewEngineId ?? choice.backendId) === reviewer.engineId) : null;
        const savedRole = reviewer.kind === 'agent' && reviewer.choice.kind === 'role' ? reviewer.choice.roleId : null;
        const savedName = reviewer.kind === 'agent' && reviewer.choice.kind === 'preset' ? reviewer.choice.presetName
            : savedRole ? (choices?.roles.status === 'ready' ? choices.roles.rows.find(row => row.id === savedRole)?.title : null) ?? t('roles.rail.title') : null;
        const role = isReviewLauncherRoleReviewer(reviewer, props.roles ?? NO_ROLES) ? props.roles?.find(item => item.roleId === reviewer.roleId) : null;
        return { name: (role && choice ? `${role.name} · ${choice.title}` : choice?.title) ?? savedName ?? labelsByReviewer.get(reviewer) ?? (reviewer.kind === 'engine' ? reviewer.engineId : t('session.collaboration.discussion.controls.whoFilterPeople')),
            mark: choice ? <SessionAgentCatalogIdentityIcon agentId={choice.agentId} machineId={whereMachineId}
                serverId={accountLifetime?.scope.serverId ?? null} size={ICON_SIZE.sm} />
                : <ReviewerKindMark reviewer={reviewer} candidates={participantDiscovery?.candidates.candidates}
                    viewerAccountId={accountLifetime?.scope.accountId ?? null} />,
            canReadTranscript: reviewer.kind === 'engine'
                ? readReviewInventoryItemForReviewer(props.inventory, reviewer, choice?.reviewInventoryItem)?.capabilities.sessionTranscript === true
                : reviewer.kind !== 'person',
            warning: choice && reviewer.kind === 'engine' ? readReviewLauncherReviewerReason(reviewer, choice, props.inheritedModel) : undefined };
    }, [props.choices, props.inventory, props.inheritedModel, props.roles, labelsByReviewer, participantDiscovery, accountLifetime, whereMachineId, choices]);
    const costs: ReviewStartOptionsProps['costs'] = (props.costConsents ?? [])
        .map(({ stepIndex, reviewerIndex, choice, consent, profileId, accepted }) => ({ ...consent, id: `${stepIndex}:${reviewerIndex}`,
            engine: choice.title, profileId, accepted,
            onAcceptedChange: (next: boolean) => props.onChange(previous => updateReviewLauncherStepInput(previous, stepIndex, current => ({
                ...current, reviewers: readReviewLauncherReviewers(current).map((value, index) => {
                    if (index !== reviewerIndex || value.kind !== 'engine') return value;
                    // Unticked is no answer, not a refusal: saved for later, it must not hold back work the setting allows.
                    const { [consent.optionKey]: _answer, ...options } = value.options ?? props.rememberedOptions?.(value) ?? {};
                    return { ...value, options: next ? { ...options, [consent.optionKey]: true } : options };
                }),
            }))) }));
    const changeType = ReviewChangeTypeSchema.safeParse(props.input.changeType);
    const comparisonSource = ScmComparisonSourceSchema.safeParse(props.input.source);
    const staged = comparisonSource.success && comparisonSource.data.kind === 'workingTree' && comparisonSource.data.area === 'included';
    const branch = props.subject?.branch ?? null;
    const baseBranch = readReviewBaseBranch(props.input);
    const commit = props.subject?.commit ?? null;
    const baseCommit = readReviewBaseCommit(props.input);
    const captured = props.subject?.capturedComparison ?? null;
    const subjectValue = captured ? 'captured' as const : staged ? 'committed' as const : branch && baseBranch !== null ? 'branch' as const
        : commit && baseCommit !== null ? 'commit' as const
        : changeType.success ? (changeType.data === 'all' ? 'uncommitted' as const : changeType.data) : props.subject?.options[0];
    const showSubject = props.subject && (captured || props.subject.options.length > 0) && subjectValue;
    const setBaseCommit = showSubject && subjectValue === 'commit' && !props.disabled ? commit?.onChange : undefined;
    useCurrentUiContextLocalCommands(setBaseCommit ? [{
        key: 'review.start.comparison.base_commit',
        title: t('reviewWalkthrough.start.subjectBaseCommit'),
        description: 'review.start.comparison.base_commit — Set the base commit with {value: string}.',
        invoke: input => {
            if (!isJsonObject(input) || typeof input.value !== 'string') return false;
            setBaseCommit(input.value);
            return true;
        },
    }] : []);
    return <View>
        {accountLifetime ? <ReviewParticipantDiscovery accountLifetime={accountLifetime}
            enabled={props.source.enabled && whoDemanded} onChange={setParticipantSnapshot} /> : null}
        {accountLifetime && placement && props.source.enabled && whoDemanded ? <ReviewStartAsDiscovery lifetime={accountLifetime}
            machineId={placement.executionTarget.machineId} onChange={setChoiceSnapshot} /> : null}
        {props.subject && showSubject ? <ReviewStartSubject
            options={captured ? [] : props.subject.options} captured={captured}
            branch={!captured && branch ? { head: branch.head } : null} commit={!captured && commit !== null}
            value={subjectValue} changes={props.subject.changes}
            disabled={props.disabled}
            onChange={value => value === 'captured' ? undefined : props.onChange(previous => {
                const { source: _previousSource, ...input } = previous;
                if (value === 'branch') return { ...input, changeType: 'committed',
                    base: { kind: 'branch', baseBranch: readReviewBaseBranch(previous) || branch?.defaultBase || '' } };
                // The commit's own changes since the one named; its input asks which (the action's base.baseCommit).
                if (value === 'commit') return { ...input, changeType: 'committed',
                    base: { kind: 'commit', baseCommit: readReviewBaseCommit(previous) ?? '' } };
                if (value === 'committed') return { ...input, changeType: 'uncommitted',
                    source: { kind: 'workingTree', area: 'included' }, base: { kind: 'none' } };
                return { ...input, changeType: value, base: { kind: 'none' } };
            })}>
            {branch && baseBranch !== null ? branch.renderBase(baseBranch || null,
                next => props.onChange(previous => ({ ...previous, base: { kind: 'branch', baseBranch: next } }))) : null}
            {subjectValue === 'commit' && commit ? commit.renderBase() : null}
        </ReviewStartSubject> : null}
        <ReviewStartSteps steps={steps} onStepsChange={update} disabled={props.disabled} onWhoDemandChange={setWhoDemanded}
            transcriptAvailable={props.transcriptAvailable} focusInComposer={props.focusInComposer}
            presentReviewer={presentReviewer} renderWho={renderWho} />
        <ReviewStartOptions then={props.input.then === 'fix' ? 'fix' : 'report'}
            onThenChange={props.fixable ? then => props.onChange(previous => ({ ...previous, then })) : null}
            walkthrough={props.walkthrough}
            onWalkthroughChange={props.walkthroughOffered === false ? null
                : walkthrough => props.onChange(previous => ({ ...previous, outputs: walkthrough ? ['walkthrough'] : [] }))}
            narrator={props.narrator} credentials={props.credentials} costs={costs} counts={props.counts} disabled={props.disabled}
            onSaveAsWorkflow={props.onSaveAsWorkflow} more={props.more}
            audience={<ReviewStartAudienceRow audience={audience} />} />
    </View>;
}

function StepWho(props: Props & Readonly<{ stepIndex: number; step: ReturnType<typeof readReviewLauncherSteps>[number];
    participantDiscovery: ExecutableParticipantDiscovery | null; placement: Placement | null;
    startAsChoices: ParticipantStartAsSources | null }>) {
    const { theme } = useUnistyles();
    const step = props.step;
    const roles = props.roles ?? NO_ROLES;
    const enginePositions = new Map<string, number[]>();
    const rolePositions = new Map<string, number[]>();
    for (const [index, reviewer] of step.reviewers.entries()) {
        if (isReviewLauncherRoleReviewer(reviewer, roles)) rolePositions.set(reviewer.roleId, [...rolePositions.get(reviewer.roleId) ?? [], index]);
        if (reviewer.kind !== 'engine' || isReviewLauncherRoleReviewer(reviewer, roles)) continue;
        const positions = enginePositions.get(reviewer.engineId) ?? [];
        positions.push(index);
        enginePositions.set(reviewer.engineId, positions);
    }
    const changeReviewers = (reviewers: typeof step.reviewers) => props.onChange(previous =>
        updateReviewLauncherStepInput(previous, props.stepIndex, current => ({ ...current, reviewers })));
    const remove = (position: number) => changeReviewers(step.reviewers.filter((_reviewer, index) => index !== position));
    const newReviewer = (choice: ExecutionRunLauncherBackendChoice) => readReviewLauncherReviewers(
        selectReviewLauncherEngines({ reviewers: [] }, [choice.reviewEngineId ?? choice.backendId], props.choices));
    const newRoleReviewer = (choice: ExecutionRunLauncherBackendChoice, roleId: string) => readReviewLauncherReviewers({
        reviewers: newReviewer(choice).map(added => ({ ...added, roleId })) });
    // The Role a review takes by itself leads the Roles and is the one offered up front; the others wait in Show all.
    const ownRoleId = resolveExecutionRunImplicitRoleIdV1('review');
    const roleOptions = [...roles].sort((a, b) => Number(b.roleId === ownRoleId) - Number(a.roleId === ownRoleId)).flatMap(role => {
        const positions = rolePositions.get(role.roleId) ?? [];
        const agent = resolveReviewLauncherRoleChoice(role, props.choices, props.ownTargetKey ?? null, props.inheritedModel);
        const option = (position: number | null) => {
            const reviewer = position === null ? null : step.reviewers[position];
            const choice = reviewer?.kind === 'engine'
                ? props.choices.find(choice => (choice.reviewEngineId ?? choice.backendId) === reviewer.engineId) ?? null : agent;
            const roster = reviewer?.kind === 'engine' ? step.reviewers
                : agent ? [...step.reviewers, ...newRoleReviewer(agent, role.roleId)] : step.reviewers;
            const at = position ?? roster.length - 1;
            const shown = roster[at];
            return { id: positions.length > 1 ? reviewReviewerIdForSelectionV1(at) : reviewLauncherRoleRowId(role.roleId),
                testID: `review-start-role:${role.roleId}${positions.length > 1 ? `:${at + 1}` : ''}`, label: role.name,
                // The heading says it is a Role, so the line says what it runs on (lab `review-pane`), or why it can't.
                subtitle: role.unavailable === 'role' ? t('roles.rail.unavailableRole')
                    : choice && shown?.kind === 'engine' ? presentReviewLauncherReviewer(shown, at, roster, choice, props.inheritedModel).subtitle
                        : role.unavailable === 'engine' ? t('roles.rail.chooseEngine') : role.purpose,
                icon: choice ? <SessionAgentCatalogIdentityIcon agentId={choice.agentId} machineId={props.placement?.executionTarget.machineId ?? null}
                    serverId={props.source.where?.accountLifetime?.scope.serverId ?? null} size={ICON_SIZE.md} />
                    : <Icon name={START_AS_ICONS.role} size={ICON_SIZE.md} color={theme.colors.text.secondary} />,
                disabled: position === null && !agent, pick: role.roleId === ownRoleId && agent !== null,
                onSelect: () => position !== null ? remove(position)
                    : agent && changeReviewers([...step.reviewers, ...newRoleReviewer(agent, role.roleId)]) };
        };
        return positions.length > 0 ? positions.map(option) : [option(null)];
    });
    const source: ContextualStartSource = { ...props.source, where: null,
        busy: props.disabled || props.source.busy,
        selectedIds: new Set([...props.choices.flatMap(choice => {
            const positions = enginePositions.get(choice.reviewEngineId ?? choice.backendId) ?? [];
            return positions.length > 1 ? positions.map(index => reviewReviewerIdForSelectionV1(index))
                : positions.length === 1 ? [choice.targetKey] : [];
        }), ...[...rolePositions].flatMap(([roleId, positions]) => positions.length > 1
            ? positions.map(index => reviewReviewerIdForSelectionV1(index)) : [reviewLauncherRoleRowId(roleId)])]),
        sections: [...(roleOptions.length > 0 ? [{ category: 'role' as const, section: { kind: 'static' as const, id: 'review-roles',
            title: t('newSession.startAs.rolesTitle'), options: roleOptions } }] : []), ...props.source.sections.map(entry => ({ category: 'engine' as const,
            section: entry.section.kind !== 'static' ? entry.section : { ...entry.section,
            title: entry.section.title ?? t('session.collaboration.discussion.controls.whoFilterEngines'),
            options: entry.section.options.flatMap(option => {
                const choice = props.choices.find(choice => choice.targetKey === option.id);
                if (!choice) return [option];
                const id = choice.reviewEngineId ?? choice.backendId;
                const positions = enginePositions.get(id) ?? [];
                if (positions.length === 0 && (choice.disabled || option.onSelect === undefined)) return [option];
                const { openStep: _openStep, ...selection } = option;
                const present = (position: number) => {
                    const reviewer = step.reviewers[position];
                    return reviewer?.kind === 'engine' ? presentReviewLauncherReviewer(reviewer, position, step.reviewers, choice, props.inheritedModel) : {};
                };
                if (positions.length > 1) return positions.map(position => ({ ...selection, ...present(position),
                    id: reviewReviewerIdForSelectionV1(position),
                    testID: `review-start-reviewer:${reviewReviewerIdForSelectionV1(position)}`,
                    onSelect: () => remove(position),
                }));
                return [{ ...selection, ...(positions.length === 1 ? present(positions[0]!) : {}),
                    onSelect: () => positions.length === 1 ? remove(positions[0]!)
                        : changeReviewers([...step.reviewers, ...newReviewer(choice)]) }];
            }),
        } }))],
    };
    const { steps: _steps, ...shared } = props.input;
    const input = { ...shared, reviewers: step.reviewers };
    const setInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update =>
        props.onChange(previous => updateReviewLauncherStepInput(previous, props.stepIndex, update));
    const details = props.stepDetails?.(input, setInput) ?? (props.stepIndex === 0 ? props.details : undefined);
    const accountLifetime = props.source.where?.accountLifetime;
    return accountLifetime && props.participantDiscovery ? <ParticipantStepWho {...props} accountLifetime={accountLifetime} source={source}
        participantDiscovery={props.participantDiscovery} input={input} onChange={setInput} details={details} />
        : <EngineStepWho source={source} stepIndex={props.stepIndex} details={details} />;
}

function EngineStepWho(props: Readonly<{ source: ContextualStartSource; stepIndex: number; details: Props['details'] }>) {
    const model = useContextualStartComposer(props.source, ADMISSIBLE);
    return <ContextualStartComposerBody model={model} presentationKey={`review-step:${props.stepIndex}`}
        whoCommandScope={`review.start.step.${props.stepIndex}.who`}
        whoLabel={t('reviewWalkthrough.start.whoReviews')} details={props.details} />;
}

const NO_PROJECT_CHANGE = () => undefined;

/**
 * One list of Roles: the ones that review, then the saved ones that lead a Session. Neither a Session role nor a Preset
 * says it reviews, so both stay chosen from Show all or their own chip, never among the first picks; nor does the
 * Session whose work this is.
 */
function joinReviewSections(saved: ContextualStartSource['sections'], own: ContextualStartSource['sections'],
    sessionId: string | null | undefined): ContextualStartSource['sections'] {
    const roles = own.find(entry => entry.category === 'role')?.section;
    const later = saved.map(entry => (entry.category === 'role' || entry.category === 'preset') && entry.section.kind === 'static'
        ? { ...entry, section: { ...entry.section, options: [...(entry.category === 'role' && roles?.kind === 'static' ? roles.options : []),
            ...entry.section.options.map(option => ({ ...option, pick: false }))] } }
        : entry.category === 'session' && entry.section.kind === 'static' && sessionId
            ? { ...entry, section: { ...entry.section, options: entry.section.options.map(option => option.id === `session:${sessionId}`
                ? { ...option, pick: false } : option) } } : entry);
    return [...later, ...own.filter(entry => entry.category !== 'role' || !later.some(other => other.category === 'role'))];
}

/** Each visible step consumes the same exact-Home participant and recipe owner as second opinions. */
function ParticipantStepWho(props: Props & Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    participantDiscovery: ExecutableParticipantDiscovery;
    placement: Placement | null;
    startAsChoices: ParticipantStartAsSources | null;
    stepIndex: number;
}>) {
    const reviewers = readReviewLauncherSteps(props.input)[0]!.reviewers;
    const selected = reviewers.filter((reviewer): reviewer is AuthoredExecutableParticipantSelectionV1 =>
        reviewer.kind === 'session' || reviewer.kind === 'model' || reviewer.kind === 'agent');
    const replace = (next: typeof reviewers) => props.onChange(previous => ({ ...previous, reviewers: next }));
    const onChoose = (selection: AuthoredExecutableParticipantSelectionV1) => {
        const has = (reviewer: typeof reviewers[number]) => reviewer === selection || (reviewer.kind === 'session'
            && selection.kind === 'session' && reviewer.session.serverId === selection.session.serverId
            && reviewer.session.sessionId === selection.session.sessionId)
            || (reviewer.kind === 'agent' && selection.kind === 'agent'
                && participantStartAsKey(reviewer.choice) === participantStartAsKey(selection.choice));
        replace(reviewers.some(has) ? reviewers.filter(reviewer => !has(reviewer)) : [...reviewers, selection]);
    };
    const people = {
        includeModels: true,
        title: t('session.collaboration.discussion.participants.peopleGroup'),
        chosen: reviewers.flatMap(reviewer => reviewer.kind === 'person'
            ? [presentSharePrincipal({ ref: reviewer.principal, viewerAccountId: props.accountLifetime.scope.accountId })] : []),
        rightAccessoryKey: JSON.stringify(reviewers.flatMap(reviewer => reviewer.kind === 'person'
            ? [[sharePrincipalKey(reviewer.principal), reviewer.required]] : [])),
        rightAccessory: (principal: ReturnType<typeof presentSharePrincipal>) => {
            const key = principal.key;
            const reviewer = reviewers.find(value => value.kind === 'person' && sharePrincipalKey(value.principal) === key);
            return reviewer?.kind === 'person' ? <ReviewPersonRequirementControl testID={`review-start-required:${key}`}
                name={principal.displayName} required={reviewer.required} disabled={props.disabled}
                onChange={required => replace(reviewers.map(value => value === reviewer ? { ...reviewer, required } : value))} /> : null;
        },
        onChoose: (principal: Readonly<{ kind: 'account'; accountId: string }>) => {
            const has = (reviewer: typeof reviewers[number]) => reviewer.kind === 'person'
                && reviewer.principal.kind === 'account' && reviewer.principal.accountId === principal.accountId;
            replace(reviewers.some(has) ? reviewers.filter(reviewer => !has(reviewer))
                : [...reviewers, { kind: 'person', principal, required: false }]);
        },
    };
    const participantSource = useContextualStartParticipantSourceFromDiscovery({ accountLifetime: props.accountLifetime,
        enabled: props.source.enabled, busy: props.disabled, selected, onChoose, people,
        startAs: { kinds: AUTHORED_REVIEWERS, sources: props.startAsChoices, placement: props.placement },
        requireWorkspaceWriteDenial: true,
        onReplace: (previous, next) => replace(reviewers.map(reviewer => reviewer === previous ? next : reviewer)),
        consumerSessionId: props.consumerSessionId,
        question: '', onQuestionChange: NO_PROJECT_CHANGE, showWhere: false, onProject: NO_PROJECT_CHANGE,
        sessionsContext: t('session.collaboration.discussion.secondOpinion.yourSession'),
    }, props.participantDiscovery);
    // A Review step asks for Focus, not a question: the shared participant source's question field stays out.
    const { question: _question, ...participantFields } = participantSource;
    const source: ContextualStartSource = { ...participantFields, loading: props.source.loading,
        sections: joinReviewSections(participantSource.sections, props.source.sections, props.consumerSessionId),
        selectedIds: new Set([...participantSource.selectedIds, ...props.source.selectedIds]),
    };
    const model = useContextualStartComposer(source, ADMISSIBLE);
    return <ContextualStartComposerBody model={model} presentationKey={`review-step:${props.stepIndex}`}
        whoCommandScope={`review.start.step.${props.stepIndex}.who`}
        whoLabel={t('reviewWalkthrough.start.whoReviews')} details={props.details} />;
}

/**
 * A folded step's mark for a reviewer that is not an engine choice, from the Who list row's own mark owner (lab
 * start-rounds, r12): a Session or bot leads with its Agent's catalog mark, a new agent with the model glyph, a person
 * with their principal visual.
 */
function ReviewerKindMark(props: Readonly<{ reviewer: ReviewReviewerSelectionV1; viewerAccountId: string | null;
    candidates: ExecutableParticipantDiscovery['candidates']['candidates'] | undefined }>) {
    const { theme } = useUnistyles();
    const { reviewer } = props;
    if (reviewer.kind === 'person') return props.viewerAccountId ? <SharePrincipalVisual host={SHARE_SHEET_HOST} size={ICON_SIZE.sm}
        principal={presentSharePrincipal({ ref: reviewer.principal, viewerAccountId: props.viewerAccountId })}
        testID={`review-start-step-mark:${sharePrincipalKey(reviewer.principal)}`} /> : null;
    if (reviewer.kind === 'session') {
        const candidate = props.candidates?.find(value => value.kind === 'session'
            && value.selection.session.sessionId === reviewer.session.sessionId);
        return <SessionAgentCatalogIdentityIcon agentId={candidate?.kind === 'session' ? candidate.agentId ?? '' : ''}
            machineId={candidate?.kind === 'session' ? candidate.machineId ?? null : null} serverId={reviewer.session.serverId}
            size={ICON_SIZE.sm} />;
    }
    if (reviewer.kind === 'agent' || reviewer.kind === 'model')
        return <Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
    return null;
}
