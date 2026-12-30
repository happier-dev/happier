import * as React from 'react';
import { isJsonObject, projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ActionSessionAddressV1Schema, type ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Item } from '@/components/ui/lists/Item';
import { readReviewLauncherReviewers } from '@/components/sessions/runs/launcher/reviewLauncherSelection';
import type { presentReviewExecutionRunLaunchSelection } from '@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { useWorkflowReviewerLabels } from './reviewerInputOptions';

type CompositionInputs =
    | Readonly<{ kind: 'repository'; reviewers: string; instructions: string; cwd: string; steps?: string }>
    | Readonly<{ kind: 'pullRequest'; composition: string; session: string }>;

export function readManualReviewSession(value: JsonValue | undefined): ActionSessionAddressV1 | undefined {
    return ActionSessionAddressV1Schema.safeParse(value).data;
}

export function defaultPullRequestReviewComposition(session: ActionSessionAddressV1): JsonValue {
    // PRs & Issues also starts with the Session selected for the review. The Review picker can change that choice.
    return { reviewers: [{ kind: 'session', session }], instructions: t('reviewWalkthrough.dialog.defaultInstructions') };
}

/** Bind saved Hunts as well as the built-in through their authored Action inputs. */
export function readWorkflowReviewCompositionInputs(definition: Pick<WorkflowDefinitionV1, 'blocks'> | null | undefined): CompositionInputs | null {
    const blocks = definition && walkWorkflowBlocks(definition.blocks);
    const pullRequest = blocks?.find(block => block.kind === 'action' && block.actionId === PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.review
        && block.input.reviewInput?.kind === 'input' && !block.input.reviewInput.path?.length
        && block.input.sessionId?.kind === 'input' && block.input.sessionId.path?.length === 1
        && block.input.sessionId.path[0] === 'sessionId');
    if (pullRequest?.kind === 'action') {
        const { reviewInput, sessionId } = pullRequest.input;
        if (reviewInput?.kind === 'input' && sessionId?.kind === 'input') {
            return { kind: 'pullRequest', composition: reviewInput.name, session: sessionId.name };
        }
    }
    const review = blocks?.find(block => block.kind === 'action'
        && block.actionId === REVIEW_START_ACTION_ID_V1 && block.input.scope?.kind === 'literal' && block.input.scope.value === 'repository');
    if (!review || review.kind !== 'action') return null;
    const { reviewers, steps, instructions, cwd } = review.input;
    if (reviewers?.kind !== 'input' || reviewers.path?.length || instructions?.kind !== 'input'
        || instructions.path?.length || cwd?.kind !== 'input' || cwd.path?.length) return null;
    return { kind: 'repository', reviewers: reviewers.name, instructions: instructions.name, cwd: cwd.name,
        steps: steps?.kind === 'input' && !steps.path?.length ? steps.name : undefined };
}

/** Transfer prepared Review inputs into an editable start's existing folder owner. */
export function takeWorkflowReviewDirectory(definition: Pick<WorkflowDefinitionV1, 'blocks' | 'inputs'> | null | undefined,
    values: Readonly<Record<string, JsonValue | undefined>>) {
    const binding = readWorkflowReviewCompositionInputs(definition);
    const name = binding?.kind === 'repository' ? binding.cwd : undefined;
    const authored = name === undefined ? undefined : values[name];
    const directory = authored === undefined ? definition?.inputs.find(input => input.name === name)?.default : authored;
    if (name === undefined || typeof directory !== 'string') return { directory: undefined, values };
    const remaining = { ...values };
    delete remaining[name];
    return { directory, values: remaining };
}

type WorkflowTestStepInputSeed = Readonly<{
    values: Readonly<Record<string, JsonValue | undefined>>;
    rawTextValues: Readonly<Record<string, string>>;
}>;

/** The source Run's submitted values seed an editable Test Step, without another start's text buffers. */
export function projectWorkflowTestStepInputSeed(
    definition: Parameters<typeof takeWorkflowReviewDirectory>[0],
    sourceInputs: Readonly<Record<string, JsonValue>> | undefined,
    fallback: WorkflowTestStepInputSeed,
): WorkflowTestStepInputSeed {
    if (sourceInputs === undefined) return fallback;
    return { values: takeWorkflowReviewDirectory(definition, sourceInputs).values, rawTextValues: {} };
}

/** The workflow retains its inputs; the existing Review author owns runner, model and Account selection. */
export function WorkflowReviewCompositionControl(props: Readonly<{
    inputs: CompositionInputs;
    values: Readonly<Record<string, JsonValue | undefined>>;
    onChangeValues: (values: Readonly<Record<string, JsonValue | undefined>>) => void;
    machineId?: string | null;
    directory?: string | null;
    serverId?: string | null;
    disabled: boolean;
    testID: string;
    title?: string;
}>) {
    const lifetime = useWorkflowAccountLifetime();
    const mounted = React.useRef(false);
    const presentation = React.useRef<ReturnType<typeof presentReviewExecutionRunLaunchSelection> | null>(null);
    const current = React.useRef(props);
    current.current = props;
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; presentation.current?.close(); };
    }, []);
    const binding = props.inputs;
    const session = binding.kind === 'pullRequest' ? readManualReviewSession(props.values[binding.session]) : undefined;
    const composition = binding.kind === 'pullRequest' ? props.values[binding.composition] : undefined;
    const prDraft = isJsonObject(composition) ? composition : {};
    const roster = binding.kind === 'pullRequest' ? prDraft.reviewers : props.values[binding.reviewers];
    const reviewers = React.useMemo(() => readReviewLauncherReviewers({ reviewers: roster }), [roster]);
    const labels = useWorkflowReviewerLabels(reviewers, props.serverId ?? null);
    const disabled = props.disabled || !props.serverId || lifetime === null || (binding.kind === 'pullRequest' && !session);
    const choose = useEventCallback(async () => {
        if (disabled || !props.serverId) return;
        const { presentReviewExecutionRunLaunchSelection } = await import('@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection');
        // The page may read the same workflow again meanwhile; the choice goes into the inputs it names then.
        const isCurrent = () => {
            const latest = current.current;
            if (!mounted.current || latest.disabled || latest.machineId !== props.machineId
                || latest.directory !== props.directory || latest.serverId !== props.serverId
                || latest.inputs.kind !== binding.kind || !(lifetime?.isCurrent() ?? true)) return false;
            if (latest.inputs.kind === 'repository') return true;
            const selected = readManualReviewSession(latest.values[latest.inputs.session]);
            return selected?.sessionId === session?.sessionId && selected?.serverId === session?.serverId;
        };
        if (!isCurrent()) return;
        const cwd = binding.kind === 'repository' ? props.values[binding.cwd] ?? props.directory : props.directory;
        const draft = binding.kind === 'pullRequest' ? prDraft : { target: { kind: 'detached' }, scope: 'repository', cwd,
            instructions: props.values[binding.instructions] ?? '', reviewers: props.values[binding.reviewers] ?? [],
            ...(binding.steps && props.values[binding.steps] !== undefined ? { steps: props.values[binding.steps] } : {}) };
        presentation.current = presentReviewExecutionRunLaunchSelection({ sessionId: session?.sessionId ?? null, serverId: props.serverId,
            ...(props.machineId && typeof cwd === 'string' ? { workspace: { machineId: props.machineId, cwd } } : {}),
            draft, projection: 'composition', isCurrent });
        const selected = await presentation.current.result;
        presentation.current = null;
        if (!isCurrent() || selected?.kind !== 'reviewComposition') return;
        const latest = current.current;
        if (latest.inputs.kind === 'pullRequest') {
            latest.onChangeValues({ [latest.inputs.composition]: projectNativeJsonValueForTransport(selected.input) });
            return;
        }
        latest.onChangeValues({ ...latest.values,
            [latest.inputs.reviewers]: projectNativeJsonValueForTransport(selected.input.reviewers),
            [latest.inputs.instructions]: selected.input.instructions,
            [latest.inputs.cwd]: selected.input.cwd,
            ...(latest.inputs.steps ? { [latest.inputs.steps]: selected.input.steps === undefined
                ? undefined : projectNativeJsonValueForTransport(selected.input.steps) } : {}),
        });
    });
    return <Item testID={props.testID} title={props.title ?? t('workflows.tabs.steps')}
        subtitle={labels.join(', ') || t('workflows.start.required')}
        disabled={disabled} onPress={() => { void choose(); }} />;
}
