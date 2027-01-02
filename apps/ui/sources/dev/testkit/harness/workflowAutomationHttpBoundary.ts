import { AutomationTriggerSuccessorRequestSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    AutomationDefinitionCreateRequestSchema,
    AutomationDefinitionDetailSchema,
    AutomationDefinitionListItemSchema,
    AutomationDefinitionListRequestSchema,
    AutomationDefinitionListResponseSchema,
    AutomationDefinitionDetailsRequestSchema,
    AutomationDefinitionDetailsResponseSchema,
    AutomationDefinitionPatchRequestSchema,
    AutomationDefinitionReconcileRequestSchema,
    AutomationDeleteResponseSchema,
    AutomationTriggerDetailSchema,
    AutomationTriggerEventDeclarationsRequestSchema,
    type AutomationDefinitionDetail,
    type AutomationDefinitionListResponse,
    type AutomationDefinitionDetailsResponse,
    type AutomationTriggerCreateRequest,
} from '@happier-dev/protocol/automations/automationApiV3';
import { readAccountStoredPluginEventTriggerV1 } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createAutomationPluginEventTriggerDefinitionV1, openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { projectAutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { initialAutomationSessionLifecycleRemainingOccurrences } from '@happier-dev/protocol/automations/automationSessionLifecycle';

/** The HTTP owner seals plain Event configuration and projects its public observation separately. */
export function createWorkflowAutomationTriggerDetailFixture(automationId: string, row: AutomationTriggerCreateRequest, revision?: number) {
    const trigger = row.trigger;
    if (trigger.kind === 'sessionLifecycle') {
        const envelope = 'triggerDefinitionEnvelope' in trigger ? trigger.triggerDefinitionEnvelope
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding: {
                v: 1, automationId, triggerId: row.triggerId, triggerRevision: revision ?? 0, triggerKind: 'sessionLifecycle',
            }, definition: { kind: trigger.kind, ...(trigger.subject === undefined ? {} : { subject: trigger.subject }),
                events: trigger.events, policy: trigger.policy,
                ...(trigger.filter === undefined ? {} : { filter: trigger.filter }) } });
        const structural = 'triggerDefinitionEnvelope' in trigger ? trigger : projectAutomationSessionLifecycleStructuralTrigger(trigger);
        return AutomationTriggerDetailSchema.parse({ ...structural, enabled: trigger.enabled, id: row.triggerId,
            revision: revision ?? 0, createdAt: 1, updatedAt: 1,
            remainingOccurrences: initialAutomationSessionLifecycleRemainingOccurrences(trigger.policy),
            status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: JSON.stringify(envelope) });
    }
    if (trigger.kind === 'action' && 'triggerDefinitionEnvelope' in trigger) return AutomationTriggerDetailSchema.parse({ ...trigger, id: row.triggerId,
        revision: revision ?? 0, createdAt: 1, updatedAt: 1, reachesOthers: trigger.reachesOthers ?? false,
        triggerDefinitionEnvelope: JSON.stringify(trigger.triggerDefinitionEnvelope) });
    if (trigger.kind !== 'pluginEvent') return AutomationTriggerDetailSchema.parse({ ...trigger, id: row.triggerId,
        revision: revision ?? 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
        ...(trigger.kind === 'runLifecycle' ? { remainingOccurrences: 1, status: { state: 'waiting', runId: null } }
            : { nextRunAt: null }) });
    const transport = trigger.observationTransport;
    const sourceSelectorId = 'sourceSelectorId' in trigger ? trigger.sourceSelectorId
        : AutomationSourceSelectorIdV1Schema.parse('00000000-0000-4000-8000-000000000001');
    // The one that follows a check of the Home is stored and shown as its public address.
    const followed = 'homeViewCheck' in trigger ? { homeViewCheck: trigger.homeViewCheck } : null;
    const envelope = 'homeViewCheck' in trigger ? followed : 'triggerDefinitionEnvelope' in trigger ? trigger.triggerDefinitionEnvelope
        : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding: {
            v: 1, automationId, triggerId: row.triggerId, triggerRevision: revision ?? 0, triggerKind: 'pluginEvent',
            eventRef: trigger.eventRef, sourceSelectorId,
        }, definition: createAutomationPluginEventTriggerDefinitionV1(trigger) });
    return AutomationTriggerDetailSchema.parse({ kind: trigger.kind, id: row.triggerId, enabled: trigger.enabled,
        revision: revision ?? 0, createdAt: 1, updatedAt: 1, eventRef: trigger.eventRef,
        sourceSelectorId, sourceContractVersion: 1, ...followed,
        observation: transport.kind === 'durablePush'
            ? { kind: 'durablePush', webhookEndpointId: transport.webhookEndpointId,
                endpointMaterializationRef: transport.endpointMaterializationRef, observationStartsAt: 1 }
            : { kind: transport.kind, watcher: 'watcherMaterializationRef' in transport && transport.watcherMaterializationRef
                ? { ...transport.watcherMaterializationRef, machineInstallationId: 'fixture-installation' } : null },
        sourceStatus: null, sourceCatalogStatus: null,
        triggerDefinitionEnvelope: JSON.stringify(envelope),
    });
}

/** Indexed selection stays at the HTTP boundary, beneath the real trigger read owner. */
export function selectWorkflowAutomationListFixture(rows: readonly AutomationDefinitionDetail[], raw: unknown): AutomationDefinitionListResponse {
    const query = AutomationDefinitionListRequestSchema.parse(raw);
    const filtered = rows.filter(row => (query.workflowDefinitionId === undefined || row.workflowDefinitionId === query.workflowDefinitionId)
        && (query.workflowDefinitionIds === undefined || query.workflowDefinitionIds.includes(row.workflowDefinitionId ?? ''))
        && (query.homeViewCheckSource === undefined || row.triggers.some(trigger =>
            trigger.kind === 'pluginEvent' && trigger.homeViewCheck?.automationId === query.homeViewCheckSource?.automationId
            && trigger.homeViewCheck?.triggerId === query.homeViewCheckSource?.triggerId))
        && (query.scopeSessionId === undefined || row.scopeSessionId === query.scopeSessionId)
        && (query.scope !== 'account_inline' || (row.scopeSessionId == null && row.workflowDefinitionId == null))
        && (query.managedTargetUnindexed !== true || row.managedTarget === undefined)
        && (query.managedTarget === undefined
            || (row.managedTarget?.homeId === query.managedTarget.homeId && row.managedTarget.managedId === query.managedTarget.managedId)
            || (query.includeUnindexedManagedTargets === true && row.managedTarget === undefined)));
    const offset = query.cursor === undefined ? 0 : Number(query.cursor.replace('fixture-page-', ''));
    const page = filtered.slice(offset, offset + query.limit);
    return AutomationDefinitionListResponseSchema.parse({ automations: page.map(({ executionRecipe: _recipe,
        templateCiphertext: _template, scheduleOccurrences: _occurrences, scheduleHolds: _holds, arming: _arming, triggers, ...row }) => AutomationDefinitionListItemSchema.parse({ ...row,
            triggers: triggers.map(({ triggerDefinitionEnvelope: _envelope, ...trigger }) => trigger) })),
        nextCursor: offset + page.length < filtered.length ? `fixture-page-${offset + page.length}` : null });
}

/** Private detail demand uses the same selection and page boundary as the public census. */
export function selectWorkflowAutomationDetailsFixture(rows: readonly AutomationDefinitionDetail[], raw: unknown): AutomationDefinitionDetailsResponse {
    const { details: _details, renewalCandidates, ...selection } = AutomationDefinitionDetailsRequestSchema.parse(raw);
    // This boundary represents held grants through their arming readback.
    const candidates = renewalCandidates ? rows.filter(row => row.enabled && row.arming !== undefined) : rows;
    const page = selectWorkflowAutomationListFixture(candidates, selection);
    const byId = new Map(rows.map(row => [row.id, row]));
    return AutomationDefinitionDetailsResponseSchema.parse({
        automations: page.automations.map(row => byId.get(row.id)), nextCursor: page.nextCursor,
    });
}

export function createWorkflowAutomationDetailFixture(params: Readonly<{
    id: string; revision: number; triggerId?: string; workflowDefinitionId?: string; definition?: WorkflowDefinitionV1;
}>): AutomationDefinitionDetail {
    return AutomationDefinitionDetailSchema.parse({ id: params.id, name: 'Daily review', description: null, enabled: true,
        workflowDefinitionId: params.workflowDefinitionId ?? null, scopeSessionId: null, targetType: null, existingSessionId: null,
        templateVersion: params.revision, lastRunAt: null, createdAt: 1, updatedAt: 1,
        executionRecipe: { v: 2, templateVersion: params.revision, workflow: { t: 'plain', v: {
            workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
            ...(params.definition ? { inlineDefinition: params.definition } : {}),
        } }, triggerEvidence: null },
        // Current Home reads include the exact projection, even before any occurrence exists.
        scheduleOccurrences: [],
        assignments: [{ machineId: 'machine-1', enabled: true, priority: 0, updatedAt: 1 }],
        triggers: params.triggerId ? [{ id: params.triggerId, kind: 'schedule', enabled: true, revision: 1,
            schedule: { kind: 'interval', everyMs: 86400000, scheduleExpr: null, timezone: null },
            createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null }] : [],
    });
}

/** Automation HTTP persistence beneath real Workflow admission, trigger policy and codecs. */
export function createWorkflowAutomationHttpBoundary(): {
    creates: Array<ReturnType<typeof AutomationDefinitionCreateRequestSchema.parse>>;
    reconciles: Array<Readonly<{ automationId: string; input: ReturnType<typeof AutomationDefinitionReconcileRequestSchema.parse> }>>;
    patches: Array<Readonly<{ automationId: string; input: ReturnType<typeof AutomationDefinitionPatchRequestSchema.parse> }>>;
    rows: Map<string, AutomationDefinitionDetail>;
    respondWith(response: ((method: string, input: unknown) => Response | undefined) | undefined): void;
    clear(): void;
    handle(url: URL, init?: RequestInit): Promise<Response | undefined>;
} {
    const rows = new Map<string, AutomationDefinitionDetail>();
    const creates: Array<ReturnType<typeof AutomationDefinitionCreateRequestSchema.parse>> = [];
    const reconciles: Array<Readonly<{ automationId: string; input: ReturnType<typeof AutomationDefinitionReconcileRequestSchema.parse> }>> = [];
    const patches: Array<Readonly<{ automationId: string; input: ReturnType<typeof AutomationDefinitionPatchRequestSchema.parse> }>> = [];
    let respond: ((method: string, input: unknown) => Response | undefined) | undefined;
    return {
        creates, reconciles, patches, rows,
        respondWith(response: typeof respond) { respond = response; },
        clear() { rows.clear(); creates.length = 0; reconciles.length = 0; patches.length = 0; respond = undefined; },
        async handle(url: URL, init?: RequestInit): Promise<Response | undefined> {
            const method = init?.method ?? 'GET';
            if (url.pathname === '/v3/automations/query' && method === 'POST') {
                const input: unknown = JSON.parse(String(init?.body));
                // No Plugin is installed here, so an Event's own declaration has no fields to name.
                const successor = AutomationTriggerSuccessorRequestSchema.safeParse(input);
                if (successor.success) return Response.json({ triggerId: successor.data.successorTriggerId });
                if (input && typeof input === 'object' && 'triggerEventDeclarations' in input) return Response.json({
                    triggerEvents: AutomationTriggerEventDeclarationsRequestSchema.parse(input).triggerEventDeclarations
                        .map(({ eventRef }) => ({ event: eventRef, payloadSchema: null })) });
                return Response.json(input && typeof input === 'object' && 'details' in input && input.details === true
                    ? selectWorkflowAutomationDetailsFixture([...rows.values()], input)
                    : selectWorkflowAutomationListFixture([...rows.values()], input));
            }
            const id = /^\/v3\/automations\/([^/]+)$/.exec(url.pathname)?.[1];
            if (url.pathname !== '/v3/automations' && !id) return undefined;
            if (method === 'GET') {
                if (id) return rows.has(id) ? Response.json(rows.get(id)) : Response.json({ error: 'not-found' }, { status: 404 });
                return Response.json(selectWorkflowAutomationListFixture([...rows.values()], Object.fromEntries(url.searchParams)));
            }
            if (method === 'DELETE' && id) {
                if (!rows.delete(id)) return Response.json({ error: 'not-found' }, { status: 404 });
                return Response.json(AutomationDeleteResponseSchema.parse({ ok: true }));
            }
            if (method === 'PATCH' && id) {
                const input = AutomationDefinitionPatchRequestSchema.parse(JSON.parse(String(init?.body)));
                patches.push({ automationId: id, input });
                const failure = respond?.(method, input);
                if (failure) return failure;
                const current = rows.get(id);
                if (!current) return Response.json({ error: 'automation_not_found' }, { status: 404 });
                if (current.templateVersion !== input.expectedTemplateVersion) {
                    return Response.json({ error: 'automation_template_version_conflict' }, { status: 409 });
                }
                if (input.executionRecipe && input.executionRecipe.templateVersion !== current.templateVersion + 1) {
                    return Response.json({ error: 'invalid_template' }, { status: 400 });
                }
                const { expectedTemplateVersion: _expected, assignments, ...patch } = input;
                const detail = AutomationDefinitionDetailSchema.parse({ ...current, ...patch,
                    templateVersion: input.executionRecipe?.templateVersion ?? current.templateVersion,
                    ...(input.executionRecipe?.v === 2 && input.executionRecipe.managedTarget !== undefined
                        ? { managedTarget: input.executionRecipe.managedTarget } : {}),
                    assignments: assignments?.map(row => ({ ...row, enabled: row.enabled ?? true, priority: row.priority ?? 0, updatedAt: 1 }))
                        ?? current.assignments,
                });
                rows.set(id, detail);
                return Response.json(detail);
            }
            if (method === 'POST' && !id) {
                const created = AutomationDefinitionCreateRequestSchema.parse(JSON.parse(String(init?.body)));
                creates.push(created);
                const failure = respond?.(method, created);
                if (failure) return failure;
                if (!created.executionRecipe && !created.observationOnly) throw new Error('Expected a Workflow or an observation-only Automation');
                const detail = AutomationDefinitionDetailSchema.parse({ id: created.automationId,
                    name: created.name, description: created.description ?? null, enabled: created.enabled,
                    workflowDefinitionId: created.workflowDefinitionId ?? null, scopeSessionId: created.scopeSessionId ?? null,
                    targetType: null, existingSessionId: null, templateVersion: created.executionRecipe?.templateVersion ?? 1,
                    lastRunAt: null, createdAt: 1, updatedAt: 1,
                    ...(created.executionRecipe ? { executionRecipe: created.executionRecipe } : {}),
                    ...(created.observationOnly ? { observationOnly: created.observationOnly } : {}),
                    ...(created.maxConcurrentRuns === undefined ? {} : { maxConcurrentRuns: created.maxConcurrentRuns }),
                    scheduleOccurrences: [],
                    ...(created.executionRecipe?.v === 2 && created.executionRecipe.managedTarget !== undefined
                        ? { managedTarget: created.executionRecipe.managedTarget } : {}),
                    assignments: (created.assignments ?? []).map(row => ({ ...row, enabled: row.enabled ?? true, priority: row.priority ?? 0, updatedAt: 1 })),
                    triggers: created.triggers.map(row => createWorkflowAutomationTriggerDetailFixture(created.automationId, row)),
                });
                rows.set(detail.id, detail);
                return Response.json(detail);
            }
            if (method === 'PUT' && id) {
                const input = AutomationDefinitionReconcileRequestSchema.parse(JSON.parse(String(init?.body)));
                reconciles.push({ automationId: id, input });
                const failure = respond?.(method, input);
                if (failure) return failure;
                const current = rows.get(id);
                if (!current) return Response.json({ error: 'not-found' }, { status: 404 });
                if (current.templateVersion !== input.expectedTemplateVersion) return Response.json({ error: 'version-conflict' }, { status: 409 });
                const templateVersion = current.templateVersion + 1;
                // A trigger-only reconcile advances the stored recipe's revision and retains its content.
                const executionRecipe = input.executionRecipe
                    ?? (current.executionRecipe ? { ...current.executionRecipe, templateVersion } : undefined);
                const detail = AutomationDefinitionDetailSchema.parse({ ...current, name: input.name, description: input.description,
                    enabled: input.enabled,
                    ...(input.maxConcurrentRuns === undefined ? {} : { maxConcurrentRuns: input.maxConcurrentRuns }),
                    workflowDefinitionId: input.workflowDefinitionId === undefined ? current.workflowDefinitionId : input.workflowDefinitionId,
                    scopeSessionId: input.scopeSessionId === undefined ? current.scopeSessionId : input.scopeSessionId,
                    templateVersion,
                    ...(current.observationOnly ? { observationOnly: { ...current.observationOnly, templateVersion } } : {}),
                    executionRecipe,
                    ...(input.executionRecipe?.v === 2 && input.executionRecipe.managedTarget !== undefined
                        ? { managedTarget: input.executionRecipe.managedTarget } : {}),
                    assignments: input.assignments.map(row => ({ ...row, enabled: row.enabled ?? true, priority: row.priority ?? 0, updatedAt: 1 })),
                    triggers: input.triggers.map(row => {
                        const saved = current.triggers.find(trigger => trigger.id === row.triggerId);
                        if (row.kind === 'new') return createWorkflowAutomationTriggerDetailFixture(id, row);
                        if (!saved) throw new Error('Automation fixture missing retained trigger');
                        if (row.trigger?.kind === 'pluginEvent' || row.trigger?.kind === 'sessionLifecycle') return createWorkflowAutomationTriggerDetailFixture(id, {
                            triggerId: row.triggerId, trigger: { ...row.trigger, enabled: row.enabled ?? saved.enabled },
                        }, saved.revision + 1);
                        if (saved.kind === 'sessionLifecycle' && row.trigger === undefined && row.enabled !== undefined) {
                            if (row.enabled === saved.enabled && row.triggerDefinitionEnvelope === undefined) return saved;
                            const binding = { v: 1 as const, automationId: id, triggerId: saved.id,
                                triggerRevision: saved.revision, triggerKind: 'sessionLifecycle' as const };
                            const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'plain', binding, envelope: JSON.parse(saved.triggerDefinitionEnvelope ?? 'null'),
                            });
                            if (opened.kind !== 'available') throw new Error('Expected the retained lifecycle trigger definition');
                            const revision = saved.revision + 1;
                            const envelope = row.triggerDefinitionEnvelope ?? sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'plain', binding: { ...binding, triggerRevision: revision }, definition: opened.definition,
                            });
                            return AutomationTriggerDetailSchema.parse({
                                ...saved, revision, enabled: row.enabled, triggerDefinitionEnvelope: JSON.stringify(envelope),
                            });
                        }
                        if (saved.kind === 'pluginEvent' && row.trigger === undefined
                            && row.enabled !== undefined && row.enabled !== saved.enabled) {
                            const revision = saved.revision + 1;
                            const envelope = row.triggerDefinitionEnvelope ?? (() => {
                                const { binding, definition } = readAccountStoredPluginEventTriggerV1(current, saved.id, {
                                    kind: 'available', witness: { mode: 'plain', version: 0, contentKeyFingerprint: null },
                                });
                                return sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                    mode: 'plain', binding: { ...binding, triggerRevision: revision }, definition,
                                });
                            })();
                            return AutomationTriggerDetailSchema.parse({
                                ...saved, revision, enabled: row.enabled, triggerDefinitionEnvelope: JSON.stringify(envelope),
                            });
                        }
                        return AutomationTriggerDetailSchema.parse({ ...saved, ...(row.trigger ?? {}),
                            ...(row.enabled === undefined ? {} : { enabled: row.enabled }),
                            revision: saved.revision + (row.trigger || row.enabled !== undefined ? 1 : 0) });
                    }),
                });
                rows.set(id, detail);
                return Response.json(detail);
            }
            return undefined;
        },
    };
}
