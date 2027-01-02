import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { z } from 'zod/mini';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { readHeldStartRenewalV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerListRequestV1Schema, WorkflowTriggerListResultV1Schema, WorkflowTriggerRemoveRequestV1Schema, WorkflowTriggerRemoveResultV1Schema, WorkflowTriggerUpdateRequestV1Schema, WorkflowTriggerWriteResultV1Schema, type WorkflowAttachedTriggerV1, type WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { readHostedPushAutomaticRefusalV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { pluginWebhookEndpointReadResultV1Answer, PluginWebhookEndpointRetargetResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { parseConversationConnectionWebhookSourceInstanceIdV1 } from '@happier-dev/channels-protocol/v1';
import { randomUUID } from '@/platform/randomUUID';

import { callWorkflowAction, type WorkflowActionExecute, type WorkflowActionOperation } from './callWorkflowAction';
import { getStorage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { WorkflowActionError } from './workflowActionError';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { workflowTriggerQueryKey } from './workflowTriggerQuery';
import type { AutomationsDomain } from '@/sync/store/domains/automations';
import { readManagedMachineTriggerAction } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { getAutomationScheduleSpendingUsage, withdrawEnvironmentAutomationSchedule, type ScheduleSpendingUsageRequest } from '@/sync/api/automations/apiAutomations';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { readWorkflowTriggerArmingPreset, type WorkflowTriggerArmingPreset } from './triggerArmingCustody';

/**
 * The trigger client: `workflow.trigger.list | add | update | remove`. It names the Action, hands the one workflow Action front door a request the canonical
 * Protocol schema accepts, and parses the reply through the canonical result schema. There is no
 * second trigger owner: parsed observations land in the existing Automation store domain.
 *
 * Failures surface as `WorkflowActionError` with the owner's closed code, so a surface branches on
 * a revision conflict or a typed refusal rather than on prose.
 */

export type WorkflowTriggerWriteResult = Readonly<z.output<typeof WorkflowTriggerWriteResultV1Schema>>;

export async function readHostedPushEditRefusal(
    set: WorkflowTriggerSetV1,
    triggerId: AutomationTriggerId | null,
    lifetime: ServerAccountScopeLifetime,
    signal?: AbortSignal,
) {
    if (!set.context?.deploymentTriggers?.some(trigger => trigger.triggerId === triggerId && trigger.brokerManaged)) return;
    const saved = set.triggers.find(trigger => trigger.id === triggerId);
    if (saved?.kind !== 'pluginEvent' || saved.observation.kind !== 'durablePush') return;
    try {
        const { readHostedPushWebhookVerifier } = await import('@/sync/api/plugins/webhooks/endpointActions');
        const account = await captureActionAccountTransport(lifetime.scope, signal);
        try {
            const verifier = await readHostedPushWebhookVerifier(account.request, saved.observation.webhookEndpointId, signal);
            return readHostedPushAutomaticRefusalV1(verifier?.kind);
        } finally { account.dispose(); }
    } catch {
        // The saved trigger stays editable if its endpoint cannot be read. The writer admits Automatic separately.
        return undefined;
    }
}

export async function readWorkflowScheduleSpendingUsage(
    input: ScheduleSpendingUsageRequest,
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
) {
    const account = await captureActionAccountTransport(lifetime.scope, signal);
    try {
        signal.throwIfAborted();
        return await getAutomationScheduleSpendingUsage(account.credentials, input,
            { ...account, accountLifetime: lifetime, serverId: lifetime.scope.serverId }, signal);
    } finally {
        account.dispose();
    }
}

export async function withdrawWorkflowEnvironmentSchedule(
    attachment: Pick<WorkflowAttachedTriggerV1, 'automationId' | 'triggerId' | 'revision'>,
    operation: Parameters<typeof withdrawEnvironmentAutomationSchedule>[2]['operation'],
    lifetime: ServerAccountScopeLifetime,
): Promise<void> {
    try {
        const account = await captureActionAccountTransport(lifetime.scope);
        try {
            if (!lifetime.isCurrent()) return;
            await withdrawEnvironmentAutomationSchedule(account.credentials, { ...account, serverId: lifetime.scope.serverId }, {
                automationId: attachment.automationId,
                triggerId: attachment.triggerId,
                expectedRevision: attachment.revision,
                operation,
            });
        } finally {
            account.dispose();
        }
    } catch (error) {
        const failure = normalizeWorkflowActionThrownError(error);
        throw new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure, actionFailure: failure });
    }
}

type CallOptions = Readonly<{
    /** Routed details consume their addressed credential binding, independent of focused Home. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    execute?: WorkflowActionExecute;
    /** Host-owned target facts, used only when the Action needs native host observations. */
    context?: Omit<ActionExecutorContext, 'signal'>;
    /** A press takes back what it has just saved itself, so there is nothing to ask the person. */
    confirmed?: true;
    /** This device renews sealed starts by itself: a save follows stricter rules than a person's own, and a read starts no other renewal. */
    renewal?: true;
    /** The identity of the trigger to add. Adding it again after a lost answer changes the one the Home saved. */
    newTriggerId?: AutomationTriggerId;
    /** A schedule policy write can refresh its exact trigger at the same definition revision. */
    schedulePolicyTriggerId?: AutomationTriggerId;
    /** The captured list observation still owns publication after awaiting its transport. */
    isTriggerListCurrent?: () => boolean;
    focusedAccountRead?: ReturnType<AutomationsDomain['beginFocusedAccountTriggerRead']>;
}> & WorkflowActionOperation;

type TriggerListPublication = { current: boolean };
/** Publication fences only; each Action is admitted independently and the HTTP owner shares bytes. */
const triggerListPublications = new Map<ServerAccountScopeLifetime, Map<string, Set<TriggerListPublication>>>();

function sameTriggerAccountScope(left: ServerAccountScope, right: ServerAccountScope) {
    return left.accountId === right.accountId && areServerProfileIdentifiersEquivalent(left.serverId, right.serverId);
}

function invalidateTriggerListPublications(scope: ServerAccountScope, automationId: string, written: WorkflowTriggerSetV1 | null,
    requestedWorkflow: string | null) {
    const queries = new Set(['account_all', workflowTriggerQueryKey({ automationId })]);
    if (written?.scopeSessionId) queries.add(`session:${written.scopeSessionId}`);
    if (requestedWorkflow) queries.add(`workflow:${requestedWorkflow}`);
    if (written && !written.scopeSessionId && (written.target || written.observationOnly)) {
        queries.add(written.target?.kind === 'workflow' ? `workflow:${written.target.ref}` : 'account_inline');
    }
    const managed = written?.target && readManagedMachineTriggerAction(written.target);
    if (managed) queries.add(workflowTriggerQueryKey({ managedTarget: managed.input }));
    const state = getStorage().getState();
    if (state.profileScope && sameTriggerAccountScope(state.profileScope, scope)) {
        for (const [query, ids] of Object.entries(state.workflowTriggerSetIdsByQuery)) {
            if (ids.includes(automationId)) queries.add(query);
        }
    }
    for (const [lifetime, publications] of triggerListPublications) {
        if (!sameTriggerAccountScope(lifetime.scope, scope)) continue;
        for (const key of publications.keys()) {
            // A non-focused Home has no store memberships to name the old target
            // after retarget/removal. Fence its pending exact reads too.
            if (!queries.has(key) && !key.startsWith('managed:')) continue;
            for (const publication of publications.get(key) ?? []) publication.current = false;
            publications.delete(key);
        }
        if (publications.size === 0 && triggerListPublications.get(lifetime) === publications) triggerListPublications.delete(lifetime);
    }
}

async function callTriggerAction<TResult>(
    actionId: ActionId,
    input: unknown,
    parseResult: (value: unknown) => TResult,
    options: CallOptions,
    workflowTriggerArmingPreset?: WorkflowTriggerArmingPreset,
): Promise<TResult> {
    const scope = options.accountLifetime === undefined ? captureActiveServerAccountScopeCurrentness() : options.accountLifetime;
    const accountScope = options.accountLifetime === undefined ? getActiveServerAccountScope() : options.accountLifetime?.scope ?? null;
    const result = await callWorkflowAction({
        actionId,
        input,
        parseResult: (value) => {
            const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(value);
            if (approval.success) throw new WorkflowActionError({ message: approval.data.kind, rawCode: approval.data.kind,
                rawDetails: approval.data, approval: approval.data });
            return parseResult(value);
        },
        fallbackMessage: 'Workflow trigger request failed',
        ...(options.accountLifetime === undefined ? {} : { accountLifetime: options.accountLifetime }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.operationProgress === undefined ? {} : { operationProgress: options.operationProgress }),
        ...(options.execute === undefined ? {} : { execute: options.execute }),
        ...(options.context === undefined ? {} : { context: options.context }),
        ...(options.confirmed ? { confirmed: options.confirmed } : {}),
        ...(workflowTriggerArmingPreset ? { workflowTriggerArmingPreset } : {}),
        ...(options.newTriggerId ? { newWorkflowTriggerId: options.newTriggerId } : {}),
    });
    if (!scope?.isCurrent()) throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
    throwIfAborted(options.signal);
    const request = typeof input === 'object' && input !== null ? input : {};
    const workflow = 'workflow' in request && typeof request.workflow === 'string' ? request.workflow : null;
    const write = !actionId.endsWith('.list') && typeof result === 'object' && result !== null && 'set' in result
        ? WorkflowTriggerWriteResultV1Schema.parse(result) : null;
    const written = write?.set ?? null;
    const removed = actionId === 'workflow.trigger.remove' && typeof result === 'object' && result !== null && 'deleted' in result
        ? WorkflowTriggerRemoveResultV1Schema.parse(result) : null;
    if (write?.databaseFindingAlertsInactive || removed?.databaseFindingAlertsInactive) {
        Modal.alert(t('workflows.problem.databaseFindingChangeNotDelivered'));
    }
    const mutatedId = written?.automationId ?? (removed && 'deleted' in removed ? removed.automationId : null);
    if (accountScope && mutatedId) {
        // Reads already in flight can predate this successful write, including
        // reads started while it was pending. Keep their shared transport alive,
        // but retire their publication before the canonical receipt is applied.
        invalidateTriggerListPublications(accountScope, mutatedId, written, workflow);
    }
    // The incumbent Automation store is focused-Account content. An addressed read returns
    // the same FIN observation to its mounted consumer without publishing into another Home.
    if (options.accountLifetime) {
        const active = getActiveServerAccountScope();
        if (!active || !sameTriggerAccountScope(active, options.accountLifetime.scope)) return result;
    }
    // Renewal candidates, exact reads, and private reviews do not establish list membership.
    if (actionId === 'workflow.trigger.list' && (options.renewal || 'automationId' in request || 'homeViewCheckSource' in request || 'healthSource' in request || 'fixedReadReview' in request)) return result;
    const lifetimeSession = 'lifetimeSession' in request && typeof request.lifetimeSession === 'object' && request.lifetimeSession !== null
        ? request.lifetimeSession : null;
    const sessionId = lifetimeSession && 'sessionId' in lifetimeSession && typeof lifetimeSession.sessionId === 'string'
        ? lifetimeSession.sessionId : null;
    const queryKey = actionId.endsWith('.list') && actionId === 'workflow.trigger.list'
        ? workflowTriggerQueryKey(WorkflowTriggerListRequestV1Schema.parse(request))
        : sessionId ? `session:${sessionId}` : workflow ? `workflow:${workflow}` : 'account_inline';
    if (actionId.endsWith('.list')) {
        if (options.isTriggerListCurrent?.() === false) return result;
        const page = answerReader(WorkflowTriggerListResultV1Schema.shape.sets).parse(
            typeof result === 'object' && result !== null && 'sets' in result ? result.sets : undefined,
        );
        getStorage().getState().applyWorkflowTriggerSetPage({ queryKey, sets: page, focusedAccountRead: options.focusedAccountRead });
    } else if (removed && 'deleted' in removed) {
        getStorage().getState().removeAutomation(removed.automationId, removed.removedRevision);
    } else {
        if (!written) return result;
        // A missing-source result has no readable target. Keep its known
        // memberships rather than guessing that it belongs to Account inline.
        const writtenQueryKey = written.scopeSessionId ? `session:${written.scopeSessionId}` : sessionId || workflow ? queryKey
            : written.target?.kind === 'workflow' ? `workflow:${written.target.ref}`
                : written.target?.kind === 'inline' || written.observationOnly ? 'account_inline' : undefined;
        getStorage().getState().upsertWorkflowTriggerSet({
            set: written,
            ...(options.schedulePolicyTriggerId === undefined ? {} : { schedulePolicyTriggerId: options.schedulePolicyTriggerId }),
            ...(writtenQueryKey === undefined ? {} : { queryKey: writtenQueryKey }),
        });
    }
    return result;
}

/** A workflow's trigger sets (one per Account and workflow, U1), or the Account's inline triggers. */
export async function listWorkflowTriggerSets(
    request: z.input<typeof WorkflowTriggerListRequestV1Schema>,
    options: CallOptions = {},
): Promise<readonly WorkflowTriggerSetV1[]> {
    return (await listWorkflowTriggerPage(request, options)).sets;
}

/** Retain the selected owner's attachment page as well as opened trigger sets. */
export async function listWorkflowTriggerPage(
    request: z.input<typeof WorkflowTriggerListRequestV1Schema>,
    options: CallOptions & Readonly<{ retainFocusedSettlement?: boolean }> = {},
): Promise<z.output<typeof WorkflowTriggerListResultV1Schema>> {
    const parsed = WorkflowTriggerListRequestV1Schema.parse(request);
    const lifetime = options.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : options.accountLifetime;
    // A list result may predate a successful local write. Keep that publication
    // fence while every caller enters its own Action admission and cancellation.
    throwIfAborted(options.signal);
    const key = workflowTriggerQueryKey(parsed);
    // Keep the focused Account census anchored to the canonical focused Account lifetime,
    // never a component-local credential binding whose unmount would falsely retire it.
    const activeFocusedLifetime = options.retainFocusedSettlement && key === 'account_all'
        ? captureActiveServerAccountScopeLifetime() : null;
    const censusLifetime = activeFocusedLifetime && lifetime
        && sameTriggerAccountScope(activeFocusedLifetime.scope, lifetime.scope)
        ? activeFocusedLifetime : lifetime;
    const focusedAccountRead = options.retainFocusedSettlement && censusLifetime && key === 'account_all'
        ? getStorage().getState().beginFocusedAccountTriggerRead(censusLifetime) : undefined;
    const publication: TriggerListPublication = { current: true };
    let publications = lifetime ? triggerListPublications.get(lifetime) : undefined;
    if (lifetime && !publications) { publications = new Map(); triggerListPublications.set(lifetime, publications); }
    let readers = publications?.get(key);
    if (publications && !readers) { readers = new Set(); publications.set(key, readers); }
    readers?.add(publication);
    try {
        const result = await callTriggerAction('workflow.trigger.list', parsed,
            value => WorkflowTriggerListResultV1Schema.parse(value), { ...options,
                focusedAccountRead,
                isTriggerListCurrent: () => publication.current && !options.signal?.aborted
                    && options.isTriggerListCurrent?.() !== false },
            options.renewal ? { renewal: true } : undefined);
        throwIfAborted(options.signal);
        if (lifetime && !options.renewal && result.sets.some(set => set.armedWorkflowOutdated || set.context?.armedWorkflow?.accounts
            || set.context?.armedWorkflow?.launchPresets?.length || readHeldStartRenewalV1(set) === 'again')) {
            void import('./renewTriggersAfterKeyChange').then(({ renewOutdatedTriggers }) => renewOutdatedTriggers(result.sets, lifetime));
        }
        return result;
    } finally {
        readers?.delete(publication);
        if (publications && readers?.size === 0 && publications.get(key) === readers) publications.delete(key);
        if (publications?.size === 0 && lifetime && triggerListPublications.get(lifetime) === publications) triggerListPublications.delete(lifetime);
    }
}

type TriggerWriteRequest = Readonly<{ armingCustody?: 'device' | 'hosted' }>;

/**
 * The one trigger save: it requests the arm the set's placement supports for a write that leaves its
 * trigger on.
 */
async function writeTrigger<TRequest extends TriggerWriteRequest>(
    actionId: 'workflow.trigger.add' | 'workflow.trigger.update',
    input: TRequest,
    arming: Readonly<{ project: WorkflowRunsOnTargetV1 | undefined; enabled: boolean; preset?: Awaited<ReturnType<typeof readWorkflowTriggerArmingPreset>> }>,
    options: CallOptions,
): Promise<WorkflowTriggerWriteResult> {
    const accountLifetime = options.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : options.accountLifetime;
    const observedPreset = arming.preset ?? (arming.enabled && input.armingCustody === undefined
        ? await readWorkflowTriggerArmingPreset(arming.project, accountLifetime?.scope ?? null, options.signal) : undefined);
    const request: TRequest = observedPreset ? { ...input, armingCustody: observedPreset.custody } : input;
    return callTriggerAction(
        actionId,
        request,
        (value) => WorkflowTriggerWriteResultV1Schema.parse(value),
        accountLifetime ? { ...options, accountLifetime } : options,
        observedPreset ?? (options.renewal ? { renewal: true } : undefined),
    );
}

/** A saved set as the focused Account last read it; an update names only its Automation and what changes. */
function readSavedTriggerSet(automationId: string, scope: ServerAccountScope | null): WorkflowTriggerSetV1 | undefined {
    const state = getStorage().getState();
    if (!scope || !state.profileScope || !sameTriggerAccountScope(state.profileScope, scope)) return undefined;
    return state.workflowTriggerSetsById[automationId];
}

async function retargetWorkflowTriggerWebhook(
    trigger: z.output<typeof WorkflowTriggerAddRequestV1Schema>['trigger']
        | z.output<typeof WorkflowTriggerUpdateRequestV1Schema>['patch']['trigger'],
    options: CallOptions,
    previousTrigger?: WorkflowTriggerSetV1['triggers'][number],
): Promise<CallOptions> {
    if (options.context?.surface !== undefined && options.context.surface !== 'ui') return options;
    if (trigger?.kind !== 'pluginEvent' || trigger.observationTransport.kind !== 'durablePush') return options;
    const observation = trigger.observationTransport;
    if (!observation.endpointMaterializationRef) return options;
    if (parseConversationConnectionWebhookSourceInstanceIdV1(observation.webhookRoutingSourceInstanceId) !== null) return options;

    const previous = previousTrigger?.kind === 'pluginEvent' ? previousTrigger.observation : undefined;
    // Editing a filter on the same target needs only the trigger writer's authority.
    if (previous?.kind === 'durablePush'
        && previous.webhookEndpointId === observation.webhookEndpointId
        && previous.endpointMaterializationRef
        && arePluginMachineMaterializationRefsEqual(previous.endpointMaterializationRef, observation.endpointMaterializationRef)) {
        return options;
    }

    const accountLifetime = options.accountLifetime === undefined
        ? captureActiveServerAccountScopeLifetime() : options.accountLifetime;
    const { execute, context, signal } = options;
    const action = { accountLifetime, execute, context, signal };
    throwIfAborted(signal);
    const endpoint = await callWorkflowAction({
        ...action,
        actionId: 'plugin.webhook.endpoint.read',
        input: { webhookEndpointId: observation.webhookEndpointId },
        parseResult: pluginWebhookEndpointReadResultV1Answer.parse,
    });
    if (endpoint.targetMaterialization
        && !arePluginMachineMaterializationRefsEqual(endpoint.targetMaterialization, observation.endpointMaterializationRef)) {
        throwIfAborted(signal);
        // The trigger writer checks correspondence, so move the endpoint before writing the trigger.
        const actionId = 'plugin.webhook.endpoint.retarget';
        const result = await callWorkflowAction({
            ...action,
            actionId,
            input: {
                webhookEndpointId: observation.webhookEndpointId,
                expectedRevision: endpoint.revision,
                targetMaterialization: observation.endpointMaterializationRef,
                idempotencyKey: randomUUID(),
            },
            parseResult: PluginWebhookEndpointRetargetResultV1Schema.parse,
        });
        if (result.kind !== 'retargeted' && result.kind !== 'alreadyRetargeted') {
            throw new WorkflowActionError({
                message: result.kind, rawCode: result.kind, rawDetails: result,
                actionFailure: {
                    ok: false, error: result.kind, errorCode: result.kind,
                    failureCause: { phase: actionId, errorClass: 'Error', errorCode: result.kind, httpStatus: null },
                },
            });
        }
    }
    return { ...options, accountLifetime };
}

export async function addWorkflowTrigger(request: z.input<typeof WorkflowTriggerAddRequestV1Schema>, options: CallOptions = {}): Promise<WorkflowTriggerWriteResult> {
    const input = WorkflowTriggerAddRequestV1Schema.parse(request);
    const writeOptions = 'deployment' in input && input.deployment?.brokerManaged ? options
        : await retargetWorkflowTriggerWebhook(input.trigger, options);
    return writeTrigger('workflow.trigger.add', input, {
        project: 'project' in input ? input.project : undefined,
        enabled: input.trigger.enabled !== false,
    }, writeOptions);
}

/** Open retained Session ciphertext on this device only; never publish its plaintext into list state. */
export async function reviewWorkflowTriggerSet(automationId: string, options: CallOptions = {}): Promise<WorkflowTriggerSetV1> {
    return readWorkflowTriggerReview({ automationId, review: true }, options);
}

export async function reviewHostedDataViewTriggerSet(automationId: string, options: CallOptions): Promise<WorkflowTriggerSetV1> {
    return readWorkflowTriggerReview({ automationId, dataViewReview: true }, options);
}

async function readWorkflowTriggerReview(selection: Readonly<{ automationId: string } & ({ review: true } | { dataViewReview: true })>,
    options: CallOptions): Promise<WorkflowTriggerSetV1> {
    const result = await callTriggerAction(
        'workflow.trigger.list',
        WorkflowTriggerListRequestV1Schema.parse(selection),
        (value) => WorkflowTriggerListResultV1Schema.parse(value),
        options,
    );
    const set = result.sets.find((candidate) => candidate.automationId === selection.automationId);
    if (!set || result.sets.length !== 1) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
    return set;
}

export async function updateWorkflowTrigger(
    request: z.input<typeof WorkflowTriggerUpdateRequestV1Schema>,
    options: CallOptions & Readonly<{ previousSet?: WorkflowTriggerSetV1 | null }> = {},
): Promise<WorkflowTriggerWriteResult> {
    const input = WorkflowTriggerUpdateRequestV1Schema.parse(request);
    if (input.patch.pausedUntil !== undefined) {
        return writeTrigger('workflow.trigger.update', input, { enabled: false, project: undefined }, {
            ...options, schedulePolicyTriggerId: input.triggerId,
        });
    }
    const scope = options.accountLifetime === undefined ? getActiveServerAccountScope() : options.accountLifetime?.scope ?? null;
    const saved = options.previousSet?.automationId === input.automationId
        ? options.previousSet : readSavedTriggerSet(input.automationId, scope);
    const previousTrigger = saved?.triggers.find(row => row.id === input.triggerId);
    const writeOptions = input.triggerId
        ? await retargetWorkflowTriggerWebhook(input.patch.trigger, options, previousTrigger) : options;
    return writeTrigger('workflow.trigger.update', input, {
        project: input.patch.project ?? saved?.project,
        enabled: input.patch.enabled ?? saved?.enabled ?? true,
    }, writeOptions);
}

/**
 * A schedule can be on while nothing holds what its start needs, so its Run would fail when it is due. This saves such
 * a set as it is through the ordinary trigger save, which has its start held. The person's own press leads here, so
 * nothing more is asked. A set that needs no holding is left alone, unless the Workflow or a Role changed since it was
 * saved: its start holds the old one until this same save.
 */
export async function saveUnheldTriggerSet(set: WorkflowTriggerSetV1, accountLifetime: ServerAccountScopeLifetime,
    only?: 'hosted' | 'work-settings'): Promise<WorkflowTriggerWriteResult | null> {
    // With every trigger off nothing may keep the access, also while the set itself still reads as on.
    if (!set.enabled || !set.triggers.some(trigger => trigger.enabled)) return null;
    const refreshWorkSettings = only === 'work-settings';
    const holdsOlder = (set.armedRolesOutdated || set.armedWorkflowOutdated) && !only;
    if (!refreshWorkSettings && !holdsOlder && (set.arming || set.project?.sessionPlacement?.kind !== 'preset')) return null;
    const preset = await readWorkflowTriggerArmingPreset(set.project, accountLifetime.scope);
    if (!refreshWorkSettings && !holdsOlder && (!preset || only === 'hosted' && preset.custody !== only)) return null;
    return writeTrigger('workflow.trigger.update', WorkflowTriggerUpdateRequestV1Schema.parse({ automationId: set.automationId,
        expectedRevision: set.revision, patch: { enabled: true } }),
    { project: set.project, enabled: true, preset }, { accountLifetime, confirmed: true });
}

export function writeAccountTriggerEnabled(set: Pick<WorkflowTriggerSetV1, 'automationId' | 'revision'>,
    triggerId: WorkflowTriggerSetV1['triggers'][number]['id'] | null, enabled: boolean,
    accountLifetime?: ServerAccountScopeLifetime | null) {
    return updateWorkflowTrigger({ automationId: set.automationId, expectedRevision: set.revision,
        ...(triggerId === null ? {} : { triggerId }), patch: { enabled } }, accountLifetime === undefined ? {} : { accountLifetime });
}

export function removeWorkflowTrigger(
    request: z.input<typeof WorkflowTriggerRemoveRequestV1Schema> & Readonly<{ triggerId: string }>,
    options?: CallOptions,
): Promise<z.output<typeof WorkflowTriggerWriteResultV1Schema>>;
export function removeWorkflowTrigger(
    request: z.input<typeof WorkflowTriggerRemoveRequestV1Schema>,
    options?: CallOptions,
): Promise<z.output<typeof WorkflowTriggerRemoveResultV1Schema>>;
export async function removeWorkflowTrigger(request: z.input<typeof WorkflowTriggerRemoveRequestV1Schema>, options: CallOptions = {}): Promise<z.output<typeof WorkflowTriggerRemoveResultV1Schema>> {
    return callTriggerAction(
        'workflow.trigger.remove',
        WorkflowTriggerRemoveRequestV1Schema.parse(request),
        (value) => WorkflowTriggerRemoveResultV1Schema.parse(value),
        options,
    );
}
