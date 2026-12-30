import * as React from 'react';
import {
    defaultInvestigateAction,
    useHealthNoticeInvestigate,
    useInvestigationAgentActions,
    type BoundHealthNoticeInvestigation,
} from '@/components/inbox/detail/healthNoticeInvestigation';
import { failureInvestigationSubjectKey, type FailureInvestigationSubject,
    type FailureAgentActionsReadResult, type FailureInvestigationExecutionOptions } from './accountNoticeInvestigation';
import { useAccountNoticeInvestigation, useScopedAccountNoticeInvestigation } from './AccountNoticeInvestigationProvider';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

const MACHINE_UNREACHABLE = { kind: 'unavailable', code: 'machine_unreachable' } as const;
const CATALOG_LOADING = { kind: 'loading' } as const;
const NO_CONFIGURED_ACTIONS = { kind: 'unavailable', code: 'no_agent_actions' } as const;
export type FailureAgentCatalogOutcome = typeof CATALOG_LOADING | Extract<FailureAgentActionsReadResult, { kind: 'unavailable' }>;
const samePresence = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left[0]?.presenceOnline === right[0]?.presenceOnline;

export type InvestigateFailureOptions = Readonly<{
    /** Read the page's records for its agent-action buttons: the task default and this subject's own, or only its own. */
    agentActions?: 'withDefault' | 'subjectOnly';
    accountLifetime?: ServerAccountScopeLifetime | null;
    externalActionTarget?: FailureInvestigationExecutionOptions['externalActionTarget'];
}>;

/**
 * One subject's reads and launch. A notice rewritten while its launch runs (it was read, or checked again) is still
 * the same subject, so the launch goes on; the next press reads the newest revision.
 */
export function useFailureInvestigationBinding(owner: ReturnType<typeof useAccountNoticeInvestigation> | null | undefined,
    subject: FailureInvestigationSubject | null, externalActionTarget?: InvestigateFailureOptions['externalActionTarget']) {
    const key = subject ? failureInvestigationSubjectKey(subject) : null;
    const latest = React.useRef(subject);
    React.useLayoutEffect(() => { latest.current = subject; });
    return React.useMemo((): BoundHealthNoticeInvestigation | null => !owner || !subject ? null : ({
        readAgentActions: (includeDefault, options) => owner.readAgentActions(latest.current ?? subject, includeDefault, { ...options, externalActionTarget }),
        launch: (intent, options) => owner.launch(latest.current ?? subject, intent, { ...options, externalActionTarget }),
    }), [owner, key, externalActionTarget]);
}

/** Every app-shell failure surface borrows the same Account owner without mounting Inbox. */
export function useInvestigateFailure(subject: FailureInvestigationSubject | null, options?: InvestigateFailureOptions) {
    const owner = useScopedAccountNoticeInvestigation(options?.accountLifetime);
    const key = subject ? failureInvestigationSubjectKey(subject) : null;
    const externalActionTarget = options?.externalActionTarget;
    const catalogMachineId = options?.agentActions && externalActionTarget?.kind === 'machine'
        && subject && owner.isEligible(subject) ? externalActionTarget.machineId : null;
    const [catalogMachine] = useMachinePresenceSummaries(owner.scope?.serverId,
        catalogMachineId ? [catalogMachineId] : [], undefined, samePresence);
    const investigation = useFailureInvestigationBinding(owner, subject, externalActionTarget);
    return { ...useBoundFailureInvestigation(investigation, options, catalogMachine?.presenceOnline === false), owner };
}

/** Native failures and Inbox's already-bound notice share the same launch and recovery flow. */
export function useBoundFailureInvestigation(investigation: BoundHealthNoticeInvestigation | null, options?: InvestigateFailureOptions,
    catalogMachineUnreachable = false) {
    const intent = useHealthNoticeInvestigate(investigation, investigation);
    const [catalogAttempt, setCatalogAttempt] = React.useState(0);
    // Pushed offline presence can settle the controls before a contributed Action can be acquired.
    const answer = useInvestigationAgentActions(options?.agentActions && !catalogMachineUnreachable ? investigation : null,
        { includeDefault: options?.agentActions === 'withDefault', attempt: catalogAttempt });
    const catalog = catalogMachineUnreachable ? MACHINE_UNREACHABLE : answer;
    const catalogRefused = catalog != null && 'kind' in catalog;
    const actions = catalogRefused ? null : catalog;
    // Catalog availability belongs to the read. A launch the person presses has its own outcome below.
    const catalogOutcome: FailureAgentCatalogOutcome | null = catalogRefused ? catalog
        : !options?.agentActions || !investigation ? null
        : actions === undefined ? CATALOG_LOADING
        : options.agentActions === 'withDefault' && (actions === null || actions.length === 0) ? NO_CONFIGURED_ACTIONS
        : null;
    // A page that offers the default record keeps its control in place while the catalog first reads: the default stands
    // in, pending, so Investigate never gives way to a loading line and back (R10 D7). A Retry after an answer reads
    // again in the line that offered it.
    const catalogAnswered = React.useRef(false);
    if (catalog !== undefined) catalogAnswered.current = true;
    const holdingDefault = catalogOutcome === CATALOG_LOADING && options?.agentActions === 'withDefault' && !catalogAnswered.current;
    const standIn = React.useMemo(() => holdingDefault ? [defaultInvestigateAction()] : null, [holdingDefault]);
    const retryCatalog = React.useCallback(() => { setCatalogAttempt(value => value + 1); }, []);
    const outcome = intent.outcome;
    const needsComposerReview = outcome?.kind === 'placement_choice_required' && outcome.reason !== 'controller_required';
    const { reviewPlacement } = intent;
    // Once only: if the composer itself still asks for a placement, its own chooser stays as the way forward.
    const openedComposerForPlacement = React.useRef(false);
    React.useEffect(() => { openedComposerForPlacement.current = false; }, [investigation]);
    React.useEffect(() => {
        if (!needsComposerReview || openedComposerForPlacement.current) return;
        openedComposerForPlacement.current = true;
        void reviewPlacement();
    }, [needsComposerReview, reviewPlacement]);
    const showOutcome = outcome !== null
        && (!needsComposerReview || openedComposerForPlacement.current && !intent.pending);
    return { ...intent, actions: standIn ?? actions, catalogOutcome, retryCatalog, outcome, showOutcome };
}
