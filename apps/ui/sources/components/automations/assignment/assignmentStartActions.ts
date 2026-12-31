import { AutomationTriggerIdSchema, automationTriggerSuccessorPrefix } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { PluginDiagnosticRemediationV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { v5 as uuidV5 } from 'uuid';

import type { TriageSessionHandoffChoicesV1 } from '@happier-dev/triage-protocol/v1';

import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import { configureAssignmentSource, saveAssignmentAutomation } from '../editor/assignmentAutomationActions';

type SetupInput = Parameters<typeof configureAssignmentSource>[0];
type SetupResult = Awaited<ReturnType<typeof configureAssignmentSource>>;
type EditorOutcome = Extract<SetupResult, { kind: 'editor' }>['outcome'];
type Configured = Extract<EditorOutcome, { kind: 'configured' }>;
type SaveInput = Parameters<typeof saveAssignmentAutomation>[0];
type SavedSet = SaveInput['previousSet'];
type WriteOptions = Parameters<typeof saveAssignmentAutomation>[1];

export type AssignmentStartInput = Readonly<{
    on: boolean;
    atOnce: number | null;
    responderId: string | null;
    sources: Readonly<Record<string, boolean>>;
    /** The person's answer for a source strangers can write to, by source: null runs by itself. */
    approvals?: Readonly<Record<string, string | null>>;
}>;

export type AssignmentStartSourceFailure =
    | Exclude<SetupResult, { kind: 'editor' }>
    | Exclude<EditorOutcome, Configured>
    | Readonly<{ kind: 'webhookSetupCancelled' | 'placeUnclear' | 'checkoutChoiceRequired' | 'checkoutChoiceUnavailable' }>
    | Readonly<{
        kind: 'connectedAccountRequired';
        account: string;
        remediation: Extract<PluginDiagnosticRemediationV1, { kind: 'selectAccount' }>;
    }>;

type AssignmentChoices = NonNullable<Extract<TriageSessionHandoffChoicesV1, { kind: 'choices' }>['assignment']>;

export type AssignmentStartSource = Readonly<{
    id: string;
    sourceName: string;
    place: string;
    you?: string | null;
    checkout?: AssignmentChoices['placements'][number]['checkout'];
    computerLogin?: boolean;
}> & (
    | Readonly<{
        kind: 'eligible';
        requiredProject?: Readonly<{ machineId: string; directory: string }>;
        setup: Omit<SetupInput, 'accountLifetime' | 'signal'>;
    }>
    | Readonly<{ kind: 'unavailable'; pluginId: string; failure: AssignmentStartSourceFailure }>
);

export function assignmentStartTriggerId(workflow: SaveInput['workflow'], sourceId: string) {
    // The setup Action can return a different identity from the PRs & Issues connection.
    // Address the ordinary trigger by the connection so retries and later opens find it again.
    return AutomationTriggerIdSchema.parse(uuidV5(JSON.stringify([workflow, sourceId]), uuidV5.URL));
}

export function findAssignmentStartTrigger(set: SavedSet, triggerId: ReturnType<typeof assignmentStartTriggerId>) {
    const prefix = automationTriggerSuccessorPrefix(triggerId);
    return set?.triggers.find(row => row.id === triggerId || row.id.startsWith(prefix));
}

/** The Home's own refusal to save a source strangers can write to without the person's answer. */
function asksForStrangerChoice(error: unknown) {
    const details = error instanceof WorkflowActionError ? error.rawDetails : null;
    return typeof details === 'object' && details !== null && 'code' in details && details.code === 'trigger_stranger_choice_required';
}

const strangerChoiceRequired = (sourceIds: readonly string[]) => ({ kind: 'strangerChoiceRequired' as const, sourceIds });

export async function applyAssignmentStart({
    workflow, project, set, input, sources, roleOverrides, accountLifetime, signal, confirmWebhookSetup,
}: Readonly<{
    workflow: SaveInput['workflow'];
    project: SaveInput['project'];
    set: SavedSet;
    input: AssignmentStartInput;
    sources: readonly AssignmentStartSource[];
    roleOverrides: SaveInput['roleOverrides'];
    accountLifetime: SetupInput['accountLifetime'];
    signal?: AbortSignal;
    /** Give the editor's existing endpoint details surface the setup receipt and its one-time disclosure. */
    confirmWebhookSetup?: (setup: Configured, signal?: AbortSignal) => Promise<boolean>;
}>) {
    const options: WriteOptions = { accountLifetime, signal, context: { surface: 'ui', interactivePresentation: 'unavailable' } };
    const changes: SaveInput['sources'][number][] = [];
    const failures: { id: string; failure: AssignmentStartSourceFailure }[] = [];
    const unanswered: string[] = [];
    const unavailable = () => signal?.aborted || !accountLifetime.isCurrent();

    // Off pauses the Automation. Its saved choices come back on the next press.
    if (input.on) {
        for (const source of sources) {
            if (unavailable()) break;
            const requested = input.sources[source.id];
            if (requested === undefined) continue;
            const triggerId = assignmentStartTriggerId(workflow, source.id);
            const saved = findAssignmentStartTrigger(set, triggerId);
            if (saved) {
                if (requested && !saved.enabled && source.kind === 'unavailable') {
                    failures.push({ id: source.id, failure: source.failure });
                    continue;
                }
                if (saved.enabled !== requested) changes.push({ kind: requested ? 'enable' : 'disable', triggerId: saved.id });
            } else if (requested) {
                if (source.kind === 'unavailable') {
                    failures.push({ id: source.id, failure: source.failure });
                    continue;
                }
                if (source.requiredProject && (!('machineId' in project)
                    || project.machineId !== source.requiredProject.machineId || project.directory !== source.requiredProject.directory)) {
                    failures.push({ id: source.id, failure: { kind: 'assignmentUnavailable' } });
                    continue;
                }
                const result = await configureAssignmentSource({ ...source.setup, accountLifetime, signal });
                if (result.kind !== 'editor') {
                    failures.push({ id: source.id, failure: result });
                    continue;
                }
                const setup = result.outcome;
                if (setup.kind !== 'configured') {
                    if ('surfaceHold' in setup) setup.surfaceHold?.close();
                    failures.push({ id: source.id, failure: setup });
                    continue;
                }
                if (setup.webhookEndpoint && !setup.webhookEndpoint.viaHomeApp && setup.webhookEndpoint.readiness !== 'ready') {
                    try {
                        if (await confirmWebhookSetup?.(setup, signal) !== true) {
                            setup.surfaceHold?.close();
                            failures.push({ id: source.id, failure: { kind: 'webhookSetupCancelled' } });
                            continue;
                        }
                    } catch {
                        setup.surfaceHold?.close();
                        failures.push({ id: source.id, failure: { kind: 'webhookSetupCancelled' } });
                        continue;
                    }
                }
                const answer = input.approvals?.[source.id];
                const trigger = answer === undefined ? setup.trigger : { ...setup.trigger, defaultApprovalProfileId: answer };
                // Setup has already answered for a source strangers can't write to.
                if (trigger.defaultApprovalProfileId === undefined
                    && source.setup.eligibleEvent.event.automation.source.strangersCanWrite === true) unanswered.push(source.id);
                changes.push({ kind: 'add', triggerId, trigger, surfaceHold: setup.surfaceHold });
            }
        }
        if (unavailable()) {
            for (const change of changes) if ('surfaceHold' in change) change.surfaceHold?.close();
            return { kind: 'refused', failure: { kind: 'accountUnavailable' } } satisfies { kind: 'refused'; failure: { kind: 'accountUnavailable' } };
        }
        if (unanswered.length > 0) {
            for (const change of changes) if ('surfaceHold' in change) change.surfaceHold?.close();
            return strangerChoiceRequired(unanswered);
        }
        if (!set && changes.length === 0) {
            return { kind: 'partly', set, failures } satisfies { kind: 'partly'; set: SavedSet; failures: typeof failures };
        }
    }

    const result = await saveAssignmentAutomation({
        workflow, project, previousSet: set, enabled: input.on, sources: changes,
        maxActiveRuns: input.on || !set ? input.atOnce : set.maxActiveRuns ?? null,
        roleOverrides: input.on ? roleOverrides : set?.context?.roleOverrides ?? roleOverrides,
    }, options);
    if (result.kind !== 'saved') {
        const first = changes[0];
        if (first?.kind === 'add' && result.kind === 'writeFailed' && result.appliedTriggerIds.length === 0 && asksForStrangerChoice(result.error)) {
            return strangerChoiceRequired(sources.filter(source => assignmentStartTriggerId(workflow, source.id) === first.triggerId).map(source => source.id));
        }
        if (result.kind === 'postWriteFailure' || result.set?.revision !== set?.revision) {
            return { kind: 'partly', set: result.set, failures, failure: result } satisfies {
                kind: 'partly'; set: SavedSet; failures: typeof failures; failure: typeof result;
            };
        }
        return { kind: 'refused', failure: result } satisfies { kind: 'refused'; failure: typeof result };
    }
    return failures.length > 0
        ? ({ kind: 'partly', set: result.set, failures } satisfies { kind: 'partly'; set: SavedSet; failures: typeof failures })
        : result;
}
