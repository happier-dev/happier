import * as React from 'react';
import { View } from 'react-native';
import { ReviewStartSteps, type ReviewStartStepsProps } from '@/components/reviews/start/ReviewStartSteps';
import { ReviewStartOptions, type ReviewStartOptionsProps } from '@/components/reviews/start/ReviewStartOptions';
import { ReviewStartSubject } from '@/components/reviews/start/ReviewStartSubject';
import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSourceFromDiscovery, type ContextualStartSource } from '@/components/sessions/authoring/ContextualStartComposer';
import { useExecutableParticipantDiscovery, type ExecutableParticipantDiscovery } from '@/components/discussions/useExecutableParticipantSections';
import type { ExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { ReviewChangeTypeSchema, reviewReviewerIdForSelectionV1, type ReviewChangeType } from '@happier-dev/protocol/reviews/reviewStart';
import { ScmComparisonSourceSchema } from '@happier-dev/protocol/scm/comparison';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { ReviewPersonRequirementControl } from '@/components/reviews/ReviewPersonRequirementControl';
import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { t } from '@/text';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { readReviewLauncherReviewers, readReviewLauncherSteps, updateReviewLauncherStepInput, selectReviewLauncherEngines } from './reviewLauncherSelection';
import { presentReviewLauncherReviewer, type ReviewLauncherInheritedModel } from './reviewLauncherReviewerPresentation';

const ADMISSIBLE = { who: ['newAgent', 'engine', 'session', 'bot', 'person'], machine: 'fixed', folder: 'fixed' } as const;

type Props = Readonly<{
    input: Record<string, unknown>;
    onChange: React.Dispatch<React.SetStateAction<Record<string, unknown>>>;
    source: ContextualStartSource;
    choices: readonly ExecutionRunLauncherBackendChoice[];
    inheritedModel?: ReviewLauncherInheritedModel;
    transcriptAvailable: boolean;
    walkthrough: boolean;
    disabled: boolean;
    details?: ReadonlyMap<string, () => React.ReactNode>;
    whoAccessory?: React.ComponentProps<typeof ContextualStartComposerBody>['whoAccessory'];
    consumerSessionId?: string | null;
    stepControls?: (input: Record<string, unknown>, setInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>, stepIndex: number) => Readonly<{
        details?: React.ComponentProps<typeof ContextualStartComposerBody>['details'];
        whoAccessory?: React.ComponentProps<typeof ContextualStartComposerBody>['whoAccessory'];
    }>;
    children?: React.ReactNode;
    narrator?: ReviewStartOptionsProps['narrator'];
    credentials?: React.ReactNode;
    onSaveAsWorkflow?: () => void;
    /**
     * What to review, first in the sheet: the change areas the action offers and the chosen one's facts, and a branch
     * when the checkout is on one (its commits, compared with the base chosen beside it).
     */
    subject?: Readonly<{ options: readonly ReviewChangeType[]; detail?: string | null; branch?: ReviewStartBranchSubject | null }> | null;
    /** Launch settings the sheet asks once, inside Advanced. */
    more?: React.ReactNode;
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

type ParticipantDiscoverySnapshot = Readonly<{ owner: ServerAccountScopeLifetime; value: ExecutableParticipantDiscovery }>;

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
    const accountLifetime = props.source.where?.accountLifetime;
    const participantDiscovery = accountLifetime && participantSnapshot?.owner === readServerAccountScopeOwnerLifetime(accountLifetime)
        ? participantSnapshot.value : null;
    const { steps: _steps, reviewers: _reviewers, ...sharedFields } = props.input;
    const previousInput = React.useRef<Record<string, unknown> | undefined>(undefined);
    const sharedInput = retainShallow(previousInput.current, sharedFields);
    React.useLayoutEffect(() => { previousInput.current = sharedInput; }, [sharedInput]);
    const whoProps = React.useMemo<Props>(() => ({ input: sharedInput, onChange, source: props.source, choices: props.choices,
        inheritedModel: props.inheritedModel, disabled: props.disabled, details: props.details, whoAccessory: props.whoAccessory,
        consumerSessionId: props.consumerSessionId, stepControls: props.stepControls,
        transcriptAvailable: props.transcriptAvailable, walkthrough: props.walkthrough }),
    [sharedInput, onChange, props.source, props.choices, props.inheritedModel, props.disabled, props.details, props.whoAccessory,
        props.consumerSessionId, props.stepControls, props.transcriptAvailable, props.walkthrough]);
    const renderWho = React.useCallback<ReviewStartStepsProps['renderWho']>((stepIndex, step) => <StepWho {...whoProps}
        stepIndex={stepIndex} step={step} participantDiscovery={participantDiscovery} />, [whoProps, participantDiscovery]);
    const labelsByReviewer = React.useMemo(() => new Map(selections.map((reviewer, index) => [reviewer, labels[index]])), [selections, labels]);
    const presentReviewer = React.useCallback<ReviewStartStepsProps['presentReviewer']>(reviewer => {
        const choice = reviewer.kind === 'engine' ? props.choices.find(choice => (choice.reviewEngineId ?? choice.backendId) === reviewer.engineId) : null;
        return { name: choice?.title ?? labelsByReviewer.get(reviewer) ?? (reviewer.kind === 'engine' ? reviewer.engineId : t('session.collaboration.discussion.controls.whoFilterPeople')),
            mark: choice ? <ExecutionRunAgentMark agentId={choice.agentId} size={16} /> : null,
            warning: choice?.unavailableReason };
    }, [props.choices, labelsByReviewer]);
    const costs: ReviewStartOptionsProps['costs'] = steps.flatMap((step, stepIndex) => step.reviewers.flatMap((reviewer, reviewerIndex) => {
        if (reviewer.kind !== 'engine') return [];
        const choice = props.choices.find(choice => (choice.reviewEngineId ?? choice.backendId) === reviewer.engineId);
        if (!choice) return [];
        const consent = choice.reviewInventoryItem?.costConsent;
        if (!consent) return [];
        return [{ id: `${stepIndex}:${reviewerIndex}`, engine: choice.title, title: consent.title,
            description: consent.description, accepted: reviewer.options?.[consent.optionKey] === true,
            onAcceptedChange: (accepted: boolean) => props.onChange(previous => updateReviewLauncherStepInput(previous, stepIndex, current => ({
                ...current, reviewers: readReviewLauncherReviewers(current).map((value, index) => index === reviewerIndex && value.kind === 'engine'
                    ? { ...value, options: { ...value.options, [consent.optionKey]: accepted } } : value),
            }))) }];
    }));
    const changeType = ReviewChangeTypeSchema.safeParse(props.input.changeType);
    const comparisonSource = ScmComparisonSourceSchema.safeParse(props.input.source);
    const staged = comparisonSource.success && comparisonSource.data.kind === 'workingTree' && comparisonSource.data.area === 'included';
    const branch = props.subject?.branch ?? null;
    const baseBranch = readReviewBaseBranch(props.input);
    const subjectValue = staged ? 'committed' as const : branch && baseBranch !== null ? 'branch' as const
        : changeType.success ? changeType.data : props.subject?.options[0];
    return <View>
        {accountLifetime ? <ReviewParticipantDiscovery accountLifetime={accountLifetime}
            enabled={props.source.enabled && whoDemanded} onChange={setParticipantSnapshot} /> : null}
        {props.subject && props.subject.options.length > 0 && subjectValue ? <ReviewStartSubject options={props.subject.options}
            branch={branch ? { head: branch.head } : null}
            value={subjectValue} detail={props.subject.detail}
            disabled={props.disabled}
            onChange={value => props.onChange(previous => {
                const { source: _previousSource, ...input } = previous;
                if (value === 'branch') return { ...input, changeType: 'committed',
                    base: { kind: 'branch', baseBranch: readReviewBaseBranch(previous) || branch?.defaultBase || '' } };
                if (value === 'committed') return { ...input, changeType: 'uncommitted',
                    source: { kind: 'workingTree', area: 'included' }, base: { kind: 'none' } };
                return { ...input, changeType: value, base: { kind: 'none' } };
            })}>
            {branch && baseBranch !== null ? branch.renderBase(baseBranch || null,
                next => props.onChange(previous => ({ ...previous, base: { kind: 'branch', baseBranch: next } }))) : null}
        </ReviewStartSubject> : null}
        <ReviewStartSteps steps={steps} onStepsChange={update} disabled={props.disabled} onWhoDemandChange={setWhoDemanded}
            transcriptAvailable={props.transcriptAvailable}
            presentReviewer={presentReviewer} renderWho={renderWho} />
        {props.children}
        <ReviewStartOptions then={props.input.then === 'fix' ? 'fix' : 'report'}
            onThenChange={then => props.onChange(previous => ({ ...previous, then }))}
            walkthrough={props.walkthrough}
            onWalkthroughChange={walkthrough => props.onChange(previous => ({ ...previous, outputs: walkthrough ? ['walkthrough'] : [] }))}
            narrator={props.narrator} credentials={props.credentials} costs={costs} disabled={props.disabled}
            onSaveAsWorkflow={props.onSaveAsWorkflow} more={props.more} />
    </View>;
}

function StepWho(props: Props & Readonly<{ stepIndex: number; step: ReturnType<typeof readReviewLauncherSteps>[number];
    participantDiscovery: ExecutableParticipantDiscovery | null }>) {
    const step = props.step;
    const enginePositions = new Map<string, number[]>();
    for (const [index, reviewer] of step.reviewers.entries()) {
        if (reviewer.kind !== 'engine') continue;
        const positions = enginePositions.get(reviewer.engineId) ?? [];
        positions.push(index);
        enginePositions.set(reviewer.engineId, positions);
    }
    const changeReviewers = (reviewers: typeof step.reviewers) => props.onChange(previous =>
        updateReviewLauncherStepInput(previous, props.stepIndex, current => ({ ...current, reviewers })));
    const source: ContextualStartSource = { ...props.source, where: null,
        selectedIds: new Set(props.choices.flatMap(choice => {
            const positions = enginePositions.get(choice.reviewEngineId ?? choice.backendId) ?? [];
            return positions.length > 1 ? positions.map(index => reviewReviewerIdForSelectionV1(index))
                : positions.length === 1 ? [choice.targetKey] : [];
        })),
        sections: props.source.sections.map(entry => ({ ...entry, section: entry.section.kind !== 'static' ? entry.section : { ...entry.section,
            options: entry.section.options.flatMap(option => {
                const choice = props.choices.find(choice => choice.targetKey === option.id);
                if (!choice) return [option];
                const id = choice.reviewEngineId ?? choice.backendId;
                const positions = enginePositions.get(id) ?? [];
                if (positions.length === 0 && (choice.disabled || option.onSelect === undefined)) return [option];
                const remove = (position: number) => changeReviewers(step.reviewers.filter((_reviewer, index) => index !== position));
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
                        : changeReviewers(readReviewLauncherReviewers(selectReviewLauncherEngines({ reviewers: step.reviewers },
                            [...enginePositions.keys(), id], props.choices))) }];
            }),
        } })),
    };
    const { steps: _steps, ...shared } = props.input;
    const input = { ...shared, reviewers: step.reviewers };
    const setInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update =>
        props.onChange(previous => updateReviewLauncherStepInput(previous, props.stepIndex, update));
    const controls = props.stepControls?.(input, setInput, props.stepIndex) ?? { details: props.stepIndex === 0 ? props.details : undefined,
        whoAccessory: props.stepIndex === 0 ? props.whoAccessory : undefined };
    const accountLifetime = props.source.where?.accountLifetime;
    return accountLifetime && props.participantDiscovery ? <ParticipantStepWho {...props} accountLifetime={accountLifetime} source={source}
        participantDiscovery={props.participantDiscovery} input={input} onChange={setInput} controls={controls} />
        : <EngineStepWho source={source} stepIndex={props.stepIndex} controls={controls} />;
}

function EngineStepWho(props: Readonly<{ source: ContextualStartSource; stepIndex: number;
    controls: Pick<React.ComponentProps<typeof ContextualStartComposerBody>, 'details' | 'whoAccessory'> }>) {
    const model = useContextualStartComposer(props.source, ADMISSIBLE);
    return <ContextualStartComposerBody model={model} presentationKey={`review-step:${props.stepIndex}`}
        whoLabel={t('reviewWalkthrough.start.whoReviews')} {...props.controls} />;
}

const NO_PROJECT_CHANGE = () => undefined;

/** Each visible step consumes the same exact-Home participant and recipe owner as second opinions. */
function ParticipantStepWho(props: Props & Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    participantDiscovery: ExecutableParticipantDiscovery;
    stepIndex: number;
    controls: Pick<React.ComponentProps<typeof ContextualStartComposerBody>, 'details' | 'whoAccessory'>;
}>) {
    const reviewers = readReviewLauncherSteps(props.input)[0]!.reviewers;
    const selected = reviewers.filter((reviewer): reviewer is ExecutableParticipantSelectionV1 =>
        reviewer.kind === 'session' || reviewer.kind === 'model');
    const replace = (next: typeof reviewers) => props.onChange(previous => ({ ...previous, reviewers: next }));
    const onChoose = (selection: ExecutableParticipantSelectionV1) => {
        const has = (reviewer: typeof reviewers[number]) => reviewer === selection || (reviewer.kind === 'session'
            && selection.kind === 'session' && reviewer.session.serverId === selection.session.serverId
            && reviewer.session.sessionId === selection.session.sessionId);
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
        requireWorkspaceWriteDenial: true,
        onReplace: (previous, next) => replace(reviewers.map(reviewer => reviewer === previous ? next : reviewer)),
        consumerSessionId: props.consumerSessionId,
        question: '', onQuestionChange: NO_PROJECT_CHANGE, showWhere: false, onProject: NO_PROJECT_CHANGE,
        sessionsContext: t('session.collaboration.discussion.secondOpinion.yourSession'),
    }, props.participantDiscovery);
    // A Review step asks for Focus, not a question: the shared participant source's question field stays out.
    const { question: _question, ...participantFields } = participantSource;
    const source: ContextualStartSource = { ...participantFields,
        sections: [...participantSource.sections, ...props.source.sections.map(entry => ({ ...entry, category: 'engine' as const }))],
        selectedIds: new Set([...participantSource.selectedIds, ...props.source.selectedIds]),
    };
    const model = useContextualStartComposer(source, ADMISSIBLE);
    return <ContextualStartComposerBody model={model} presentationKey={`review-step:${props.stepIndex}`}
        whoLabel={t('reviewWalkthrough.start.whoReviews')} {...props.controls} />;
}
