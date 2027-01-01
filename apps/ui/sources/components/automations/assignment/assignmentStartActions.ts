import { AutomationTriggerIdSchema, automationTriggerSuccessorPrefix } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { PluginDiagnosticRemediationV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { PluginUiJsonValueV1Schema } from '@happier-dev/protocol/plugins/ui';
import { v5 as uuidV5 } from 'uuid';

import type { TriageSessionHandoffChoicesV1 } from '@happier-dev/triage-protocol/v1';

import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

import { assignmentSourceWithApproval, configureAssignmentSource, loadAssignmentSource, saveAssignmentAutomation } from '../editor/assignmentAutomationActions';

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

function readConfiguredSource(result: SetupResult): Configured | AssignmentStartSourceFailure {
    if (result.kind !== 'editor') return result;
    const { outcome } = result;
    if (outcome.kind !== 'configured' && 'surfaceHold' in outcome) outcome.surfaceHold?.close();
    return outcome;
}

function assignmentWriteFailure(error: unknown): AssignmentStartSourceFailure {
    if (!(error instanceof WorkflowActionError)) return { kind: 'assignmentUnavailable' };
    return { kind: 'unavailable', code: error.code ?? undefined, reason: error.code ?? undefined,
        requestId: error.requestId, details: PluginUiJsonValueV1Schema.safeParse(error.rawDetails).data, failureCause: error.failureCause };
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
    let canStart = false;
    const closeSetups = () => {
        for (const change of changes) if (change.kind === 'add') change.surfaceHold?.close();
    };
    const unavailable = () => signal?.aborted || !accountLifetime.isCurrent();
    const failSource = (id: string, failure: AssignmentStartSourceFailure, saved: ReturnType<typeof findAssignmentStartTrigger>) => {
        failures.push({ id, failure });
        if (saved?.enabled) changes.push({ kind: 'disable', triggerId: saved.id });
    };

    // Off pauses the Automation. Its saved choices come back on the next press.
    if (input.on) {
        for (const source of sources) {
            if (unavailable()) break;
            const triggerId = assignmentStartTriggerId(workflow, source.id);
            const saved = findAssignmentStartTrigger(set, triggerId);
            const requested = input.sources[source.id] ?? (set?.enabled === false ? saved?.enabled : undefined);
            if (requested === undefined) continue;
            if (!requested) {
                if (saved?.enabled) changes.push({ kind: 'disable', triggerId: saved.id });
                continue;
            }
            const answer = input.approvals?.[source.id];
            if (saved) {
                if (set && saved.kind === 'pluginEvent' && (!set.enabled || !saved.enabled) && saved.defaultApprovalProfileId == null) {
                    const retained = await loadAssignmentSource(set.automationId, saved.id, options).catch(error => {
                        failSource(source.id, assignmentWriteFailure(error), saved);
                        return undefined;
                    });
                    if (retained === undefined) continue;
                    if (!retained) {
                        failSource(source.id, { kind: 'assignmentUnavailable' }, saved);
                        continue;
                    }
                    const { definition } = retained;
                    if (definition.strangersCanWrite === false) {
                        if (source.kind === 'unavailable') {
                            failSource(source.id, source.failure, saved);
                            continue;
                        }
                        const setup = await configureAssignmentSource({ ...source.setup, accountLifetime, signal,
                            initialSource: { v: 1, sourceInstanceId: definition.sourceInstanceId,
                                sourceContractVersion: saved.sourceContractVersion, sourceConfig: definition.sourceConfig,
                                displayLabel: definition.displayLabel, strangersCanWrite: false },
                            defaultApprovalProfileId: definition.defaultApprovalProfileId ?? null,
                        });
                        const checked = readConfiguredSource(setup);
                        if (checked.kind !== 'configured') {
                            failSource(source.id, checked, saved);
                            continue;
                        }
                        checked.surfaceHold?.close();
                        // The editor clears the choice when it must be made again.
                        if (checked.trigger.defaultApprovalProfileId === undefined) {
                            if (answer === undefined) {
                                unanswered.push(source.id);
                                continue;
                            }
                            const trigger = assignmentSourceWithApproval(saved, definition, answer);
                            if (!trigger) {
                                failSource(source.id, { kind: 'assignmentUnavailable' }, saved);
                                continue;
                            }
                            changes.push({ kind: 'replace', triggerId: saved.id, trigger });
                        }
                    }
                }
                if (!saved.enabled) {
                    if (source.kind === 'unavailable') {
                        failSource(source.id, source.failure, saved);
                        continue;
                    }
                    changes.push({ kind: 'enable', triggerId: saved.id });
                }
                canStart = true;
                continue;
            }

            if (source.kind === 'unavailable') {
                failures.push({ id: source.id, failure: source.failure });
                continue;
            }
            if (source.requiredProject && (!('machineId' in project)
                || project.machineId !== source.requiredProject.machineId || project.directory !== source.requiredProject.directory)) {
                failures.push({ id: source.id, failure: { kind: 'assignmentUnavailable' } });
                continue;
            }

            const setup = readConfiguredSource(await configureAssignmentSource({ ...source.setup, accountLifetime, signal }));
            if (setup.kind !== 'configured') {
                failures.push({ id: source.id, failure: setup });
                continue;
            }
            if (setup.webhookEndpoint && !setup.webhookEndpoint.viaHomeApp && setup.webhookEndpoint.readiness !== 'ready') {
                const confirmed = await Promise.resolve().then(() => confirmWebhookSetup?.(setup, signal)).catch(() => false);
                if (confirmed !== true) {
                    setup.surfaceHold?.close();
                    failures.push({ id: source.id, failure: { kind: 'webhookSetupCancelled' } });
                    continue;
                }
            }
            const trigger = answer === undefined ? setup.trigger : { ...setup.trigger, defaultApprovalProfileId: answer };
            // Setup has already answered for a source strangers can't write to.
            if (trigger.defaultApprovalProfileId === undefined
                && source.setup.eligibleEvent.event.automation.source.strangersCanWrite === true) unanswered.push(source.id);
            changes.push({ kind: 'add', triggerId, trigger, surfaceHold: setup.surfaceHold });
            canStart = true;
        }
        if (unavailable()) {
            closeSetups();
            return { kind: 'refused', failure: { kind: 'accountUnavailable' } } satisfies { kind: 'refused'; failure: { kind: 'accountUnavailable' } };
        }
        if (unanswered.length > 0) {
            closeSetups();
            return strangerChoiceRequired(unanswered);
        }
        if (!canStart) {
            closeSetups();
            return { kind: 'partly', set, failures } satisfies { kind: 'partly'; set: SavedSet; failures: typeof failures };
        }
    }

    const result = await saveAssignmentAutomation({
        workflow, project, previousSet: set, enabled: input.on, sources: changes,
        maxActiveRuns: input.on || !set ? input.atOnce : set.maxActiveRuns ?? null,
        roleOverrides: input.on ? roleOverrides : set?.context?.roleOverrides ?? roleOverrides,
    }, options);
    if (result.kind !== 'saved') {
        const failed = result.failedTriggerId === undefined ? undefined : sources.find(source => {
            const id = assignmentStartTriggerId(workflow, source.id);
            return (findAssignmentStartTrigger(set, id)?.id ?? id) === result.failedTriggerId;
        });
        if (failed && result.kind === 'writeFailed' && result.appliedTriggerIds.length === 0 && asksForStrangerChoice(result.error)
            && changes.some(change => change.kind === 'add' && change.triggerId === result.failedTriggerId)) {
            return strangerChoiceRequired([failed.id]);
        }
        if (failed && !failures.some(item => item.id === failed.id)) {
            failures.push({ id: failed.id, failure: assignmentWriteFailure(result.kind === 'writeFailed' ? result.error : result) });
        }
        if (failures.length > 0 || result.kind === 'postWriteFailure' || result.set?.revision !== set?.revision) {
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
