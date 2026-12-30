import * as React from 'react';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import {
    addWorkflowTrigger,
    removeWorkflowTrigger,
    updateWorkflowTrigger,
} from '@/sync/domains/workflows/workflowTriggerActions';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import {
    KEEP_GOING_DEFAULT_INPUTS,
    areKeepGoingInputsValid,
    buildKeepGoingTriggerAddRequest,
    readKeepGoingAttachment,
    type KeepGoingAttachment,
    type KeepGoingInputs,
    type SessionGoalContinuationContext,
} from './sessionGoalContinuation';

/** Where the Goal control acts: the session, and the machine whose daemon owns its triggers. */
type SessionGoalContinuationTarget = Pick<SessionGoalContinuationContext, 'sessionId' | 'machineId' | 'accountLifetime'>;

export type SessionKeepGoingTrigger = Readonly<{
    phase: 'idle' | 'loading' | 'loaded' | 'failed';
    attachment: KeepGoingAttachment | null;
    /** The fields as the person left them: the attachment's inputs, or the built-in's prefilled values. */
    inputs: Readonly<{ maxRounds: number | undefined; strikes: number | undefined; secondOpinion: boolean }>;
    /** The switch value: a pending change shows what was asked until the owner answers. */
    on: boolean;
    busy: boolean;
    /** The owner's typed refusal of the last write, worded by the workflow problem owner. */
    error: string | null;
    readFailure?: Readonly<{ cause: unknown; retry?: () => void }>;
    setOn: (on: boolean) => void;
    setInputs: (patch: Partial<Readonly<{ maxRounds: number | undefined; strikes: number | undefined; secondOpinion: boolean }>>) => void;
}>;

/**
 * The open Goal control consumes the canonical Automation trigger projection and its change signal.
 * Session-trigger Actions own reads and writes; only unsaved inputs and pending writes stay local.
 */
export function useSessionKeepGoingTrigger(params: Readonly<{
    target: SessionGoalContinuationTarget | null;
    enabled: boolean;
}>): SessionKeepGoingTrigger {
    const sessionId = params.target?.sessionId ?? null;
    const machineId = params.target?.machineId ?? null;
    const accountLifetime = params.target?.accountLifetime ?? null;
    const context = React.useMemo(() => machineId
        ? { externalActionTarget: { kind: 'machine' as const, machineId } } : undefined, [machineId]);
    const { sets, status, failure, retry, retryable, acknowledge, readCurrentSets } = useWorkflowTriggerSets(
        params.enabled && sessionId ? { lifetimeSession: { sessionId } } : null,
        params.enabled ? accountLifetime : null,
        { context },
    );
    const options = React.useMemo(() => ({ accountLifetime, context }), [accountLifetime, context]);
    const attachment = React.useMemo(() => readKeepGoingAttachment(sets, sessionId), [sets, sessionId]);
    const readAttachment = React.useCallback(() => readKeepGoingAttachment(readCurrentSets(), sessionId), [readCurrentSets, sessionId]);
    const [draftInputs, setDraftInputs] = React.useState<Partial<SessionKeepGoingTrigger['inputs']> | null>(null);
    const draftInputsRef = React.useRef<Partial<SessionKeepGoingTrigger['inputs']> | null>(null);
    const replaceDraft = React.useCallback((draft: Partial<SessionKeepGoingTrigger['inputs']> | null) => {
        draftInputsRef.current = draft;
        setDraftInputs(draft);
    }, []);
    const inputs = React.useMemo(() => ({ ...(attachment?.inputs ?? KEEP_GOING_DEFAULT_INPUTS), ...draftInputs }), [attachment?.inputs, draftInputs]);
    const [pendingOn, setPendingOn] = React.useState<boolean | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    // Field writes are serialized: one in flight, and only the newest waiting value follows it.
    const inputWriteRef = React.useRef({ inFlight: false, queued: false });

    React.useEffect(() => {
        replaceDraft(null);
    }, [accountLifetime, params.enabled, replaceDraft, sessionId]);

    const fail = React.useCallback((cause: unknown) => {
        setError(resolveWorkflowProblemPresentation(cause).message);
    }, []);

    const acknowledgeInputs = React.useCallback((written: KeepGoingInputs) => {
        const draft = draftInputsRef.current;
        if (!draft) return;
        const remaining = { ...draft };
        for (const key of Object.keys(draft) as (keyof KeepGoingInputs)[]) {
            if (Object.is(draft[key], written[key])) delete remaining[key];
        }
        replaceDraft(Object.keys(remaining).length ? remaining : null);
    }, [replaceDraft]);

    const setOn = React.useCallback((on: boolean) => {
        if (!sessionId || busy) return;
        const current = readAttachment();
        const complete = {
            maxRounds: inputs.maxRounds ?? Number.NaN,
            strikes: inputs.strikes ?? Number.NaN,
            secondOpinion: inputs.secondOpinion,
        };
        if (on && !areKeepGoingInputsValid(complete)) return;
        setError(null);
        setPendingOn(on);
        setBusy(true);
        const write = (async () => {
            if (!on) return current ? removeWorkflowTrigger({ automationId: current.automationId, triggerId: current.triggerId }, options) : undefined;
            if (current) return updateWorkflowTrigger({
                automationId: current.automationId,
                triggerId: current.triggerId,
                expectedRevision: current.revision,
                patch: { enabled: true, inputs: complete },
            }, options);
            const serverId = resolvePortableServerIdentityForRoutingId(accountLifetime?.scope.serverId);
            if (serverId === null) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
            return addWorkflowTrigger(buildKeepGoingTriggerAddRequest({ sessionId, serverId }, complete), options);
        })();
        void write
            .then((result) => {
                if (result) acknowledge(result.set);
                if (on) acknowledgeInputs(complete);
            })
            .catch(fail)
            .finally(() => {
                setPendingOn(null);
                setBusy(false);
            });
    }, [accountLifetime, acknowledge, acknowledgeInputs, busy, fail, inputs, options, readAttachment, sessionId]);

    const writeInputs = React.useCallback(() => {
        const queue = inputWriteRef.current;
        if (queue.inFlight) {
            queue.queued = true;
            return;
        }
        const current = readAttachment();
        const draft = draftInputsRef.current;
        if (!sessionId || !current?.enabled || !draft) return;
        const inputs = { ...current.inputs, ...draft };
        const next = {
            maxRounds: inputs.maxRounds ?? Number.NaN,
            strikes: inputs.strikes ?? Number.NaN,
            secondOpinion: inputs.secondOpinion,
        };
        // Incomplete fields stay visible as drafts until the person repairs them.
        if (!areKeepGoingInputsValid(next)) return;
        queue.inFlight = true;
        void updateWorkflowTrigger({
            automationId: current.automationId,
            triggerId: current.triggerId,
            expectedRevision: current.revision,
            patch: { inputs: next },
        }, options)
            .then(({ set }) => {
                acknowledge(set);
                acknowledgeInputs(next);
            })
            .catch(fail)
            .finally(() => {
                queue.inFlight = false;
                if (queue.queued) {
                    queue.queued = false;
                    writeInputs();
                }
            });
    }, [acknowledge, acknowledgeInputs, fail, options, readAttachment, sessionId]);

    const setInputs = React.useCallback<SessionKeepGoingTrigger['setInputs']>((patch) => {
        replaceDraft({ ...draftInputsRef.current, ...patch });
        writeInputs();
    }, [replaceDraft, writeInputs]);

    return {
        phase: !params.enabled ? 'idle' : status === 'ready' ? 'loaded' : status,
        attachment,
        inputs,
        on: pendingOn ?? attachment?.enabled === true,
        busy,
        error,
        ...(params.enabled && status === 'failed' ? { readFailure: {
            cause: failure,
            ...(retryable !== false ? { retry } : {}),
        } } : {}),
        setOn,
        setInputs,
    };
}
