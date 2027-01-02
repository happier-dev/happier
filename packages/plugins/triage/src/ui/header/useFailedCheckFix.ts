import * as React from 'react';
import { isPluginError, type PluginError } from '@happier-dev/plugin-sdk';
import { usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1, TriageSourceInstanceIdV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageFailedPullRequestChecksV1 } from '@happier-dev/triage-sources/ui';
import {
    describeTriageFailedChecks,
    runTriageFailedCheckFix,
    triageFailedCheckFixKey,
    type TriageFailedCheckFixTarget,
} from '../../sessions/failedCheckFix.js';
import type { TriageEntrySessionStartControllerV1 } from '../../sessions/entrySessionStartController.js';
import { readTriageFailedCheckTarget, type TriageFailedCheckTargetRead } from '../../sessions/failedCheckFixTarget.js';
import type { TriageActionV1 } from '../../settings/actions.js';
import { useTriageEntrySessionStartChoices } from './useEntrySessionStart.js';

type ResolveAndStart = TriageEntrySessionStartControllerV1['resolveAndStart'];
type StartResolution = Awaited<ReturnType<Parameters<ResolveAndStart>[0]>>;

type Offer = Readonly<{
    failure: TriageFailedPullRequestChecksV1;
    entryRef: TriageEntryRefV1;
    sourceInstanceId: TriageSourceInstanceIdV1;
    pullRequestUrl?: string;
    action: Pick<TriageActionV1, 'profileId'> | null;
    /** What the person's Fix action is called. */
    words?: string;
    resolveAndStart: ResolveAndStart;
    resolveChoice(seed: string, signal: AbortSignal): Promise<StartResolution | string>;
}>;

type Phase =
    | Readonly<{ kind: 'reading' | 'ready' | 'sending' | 'sent' | 'atWork' }>
    | Readonly<{ kind: 'choiceNeeded'; reason?: string }>
    /** Without `delivery` nothing was sent: the choice of who fixes it didn't open. */
    | Readonly<{
        kind: 'failed';
        reason: string;
        delivery?: 'notStarted' | 'unknown';
        makerReason?: string;
        failure?: PluginError;
    }>;

type Control = Readonly<{
    agentLabel?: string;
    words?: string;
    phase: Phase;
    run(): Promise<void>;
    chooseAnother?: () => Promise<void>;
}>;

type Attempt = {
    key: string;
    lifetime: AbortController;
    target: TriageFailedCheckFixTarget | null;
    makerReason?: string;
    accepted: boolean;
    retryOnly: boolean;
    failure?: TriageFailedPullRequestChecksV1;
};

type Owner = Readonly<{ control: Control; activate(): void }>;

const FailedCheckFixContext = React.createContext<Owner | null>(null);
export const TriageFailedCheckFixProvider = FailedCheckFixContext.Provider;

export function useTriageFailedCheckFixControl(): Control | null {
    const owner = React.useContext(FailedCheckFixContext);
    const activate = owner?.activate;
    React.useEffect(() => { activate?.(); }, [activate]);
    return owner?.control ?? null;
}

/** The entry region keeps the press alive when the merge readiness disclosure closes. */
export function useTriageFailedCheckFixOwner(offer: Offer | null): Owner | null {
    const host = usePluginHostApi();
    const text = usePluginTranslation();
    const scope = useSurfaceContext().accountScope;
    const serverId = scope?.serverId;
    const entryRef = offer?.entryRef;
    const sourceInstanceId = offer?.sourceInstanceId;
    const pullRequestUrl = offer?.pullRequestUrl;
    const failure = offer?.failure;
    const failureKey = React.useMemo(() => failure === undefined || failure.checks.length === 0 ? null
        : triageFailedCheckFixKey(failure), [failure]);
    const key = failureKey === null || scope === undefined ? null
        : JSON.stringify([scope.serverId, scope.accountId, sourceInstanceId, entryRef, failureKey]);
    const [requested, setRequested] = React.useState<string | null>(null);
    const activate = React.useCallback(() => { setRequested(key); }, [key]);
    const [snapshot, setSnapshot] = React.useState<{ attempt: Attempt; phase: Phase } | null>(null);
    const attemptRef = React.useRef<Attempt | null>(null);
    const next = React.useRef({ entryRef });
    next.current = { entryRef };

    React.useLayoutEffect(() => {
        const ref = next.current.entryRef;
        if (key === null || key !== requested || ref === undefined || sourceInstanceId === undefined) return;
        const lifetime = new AbortController();
        const attempt: Attempt = { key, lifetime, target: null, accepted: false, retryOnly: false };
        attemptRef.current = attempt;
        setSnapshot({ attempt, phase: { kind: 'reading' } });
        const ready = (read: TriageFailedCheckTargetRead) => {
            if (lifetime.signal.aborted) return;
            if (read !== null && 'sessionId' in read) attempt.target = read;
            if (read !== null && 'refusal' in read) attempt.makerReason = read.refusal;
            setSnapshot({ attempt, phase: { kind: 'ready' } });
        };
        void readTriageFailedCheckTarget(host, {
            entryRef: ref, sourceInstanceId,
            ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }),
            ...(serverId === undefined ? {} : { serverId }),
        }, lifetime.signal).then(ready, () => ready({ unread: true }));
        return () => { lifetime.abort(); attemptRef.current = null; };
    }, [host, key, pullRequestUrl, requested, serverId, sourceInstanceId]);

    const current = snapshot !== null && snapshot.attempt.key === key ? snapshot : null;
    const choices = useTriageEntrySessionStartChoices({ action: current === null || current.phase.kind === 'reading'
        || (current.attempt.target !== null && current.phase.kind !== 'choiceNeeded') ? null : offer?.action ?? null });
    const fallbackLabel = choices.defaultTarget.status === 'ready' ? choices.defaultTarget.agent?.label : choices.settlingAgentLabel;
    if (offer === null || key === null) return null;
    const phase: Phase = current?.phase ?? { kind: 'reading' };
    const agentLabel = phase.kind === 'reading' ? undefined
        : current?.attempt.target === null || phase.kind === 'choiceNeeded' ? fallbackLabel : current?.attempt.target?.agentLabel;

    const press = async (another: boolean) => {
        const attempt = current?.attempt;
        if (attempt === undefined || attemptRef.current !== attempt || phase.kind === 'reading'
            || attempt.accepted || (another && attempt.retryOnly)) return;
        const signal = attempt.lifetime.signal;
        const present = (phase: Phase) => { if (!signal.aborted) setSnapshot({ attempt, phase }); };
        try {
            // The ordinary Fix and both failed-check controls claim the same controller before any effect.
            await offer.resolveAndStart(async () => {
                const failure = attempt.failure ??= offer.failure;
                present({ kind: 'sending' });
                const outcome = another
                    ? { kind: 'choiceNeeded' as const, seed: describeTriageFailedChecks(failure), reason: undefined }
                    // An admitted send settles under the start claim even if the check row disappears.
                    : await runTriageFailedCheckFix({
                        failure, text, target: attempt.target, execute: host.executeAction.bind(host),
                        ...(serverId === undefined ? {} : { serverId }),
                    });
                if (signal.aborted) return null;
                if (outcome.kind !== 'choiceNeeded') {
                    attempt.accepted = outcome.kind !== 'failed' || outcome.delivery === 'notStarted';
                    attempt.retryOnly = outcome.kind === 'failed';
                    present(outcome);
                    return null;
                }
                if (attempt.retryOnly) {
                    // The earlier press may have arrived, so a refused retry starts nobody else on the same checks.
                    present({ kind: 'failed', reason: outcome.reason ?? 'unavailable', delivery: 'unknown' });
                    return null;
                }
                const reason = outcome.reason ?? (another ? undefined : attempt.makerReason
                    ?? (attempt.target === null ? 'maker_unread' : undefined));
                if (reason !== undefined) attempt.makerReason = reason;
                // Opening New Session for an alternate is a separate handoff. Its launch request
                // carries no chosen Agent or Session back to the primary Fix.
                const keepsMaker = another && attempt.target !== null;
                if (!keepsMaker) {
                    attempt.target = null;
                    present({ kind: 'choiceNeeded', ...(reason === undefined ? {} : { reason }) });
                }
                const choice = await offer.resolveChoice(outcome.seed, signal);
                if (signal.aborted) return null;
                if (choice === null || (typeof choice !== 'string' && choice.kind === 'ready')) {
                    if (keepsMaker) present(phase);
                    return choice;
                }
                const refusal = typeof choice === 'string' ? choice : choice.kind;
                const catalogFailure = typeof choice !== 'string' && 'failure' in choice ? choice.failure : undefined;
                present({ kind: 'failed', reason: refusal,
                    ...(reason === undefined ? {} : { makerReason: reason }),
                    ...(catalogFailure === undefined ? {} : { failure: catalogFailure }),
                });
                return null;
            });
        } catch (error) {
            present({ kind: 'failed', reason: isPluginError(error) ? error.code : 'unavailable' });
        }
    };
    const control: Control = {
        ...(agentLabel === undefined ? {} : { agentLabel }),
        ...(offer.words === undefined ? {} : { words: offer.words }),
        phase,
        run: () => press(false),
        ...(offer.action === null || phase.kind === 'reading' || phase.kind === 'sending' || current?.attempt.accepted
            || current?.attempt.retryOnly ? {} : { chooseAnother: () => press(true) }),
    };
    return { control, activate };
}
