import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { TriggerTargetV1Schema } from '@happier-dev/protocol/workflows/triggers/triggerTargetSchemaV1';
import { AutomationTriggerDefinitionBindingV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationActionTriggerSchema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readPluginEventAutomationFilterDraft } from '@/components/automations/editor/pluginEventAutomationFilterBuilder';

import { t } from '@/text';
import { formatTriggerSummary } from './formatTriggerSummary';
import {
    buildTriggerDefinition,
    buildInitialTriggerDefinition,
    buildTriggerExecutionTarget,
    buildTriggerTarget,
    projectSessionTriggerWorkflowInputFields,
    buildSessionTriggerWorkflowInputs,
    createDefaultWhen,
    readSessionAttentionFilterOptions,
    readSessionAttentionKindFilter,
    readSessionNumericThresholdFilter,
    readScheduleWhen,
    readTriggerThen,
    readTriggerWhen,
    readWorkflowTriggerSetForm,
    SESSION_TRIGGER_WHEN_KINDS,
    setSessionAttentionKindFilter,
    setSessionNumericThresholdFilter,
} from './sessionTriggerForm';

const selection = { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };

describe('session trigger form', () => {
    it('keeps schedule-derived periods unset at save while preserving explicitly supplied periods', () => {
        const schedule = { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: 'Europe/Amsterdam' } as const;
        const when = readScheduleWhen(schedule);
        const declarations = [{ name: 'period', valueType: 'json', required: true,
            defaultFrom: { kind: 'previous_calendar_month' } }] as const;
        const alternate = { startDate: '2025-02-01', endDate: '2025-02-28' };
        const read = (values: Readonly<Record<string, typeof alternate>>, manual = false, rawTextValues?: Record<string, string>) =>
            projectSessionTriggerWorkflowInputFields({ when, schedules: [schedule], inputs: declarations, values, manual, rawTextValues });
        const automatic = read({});
        expect(automatic[0]).toMatchObject({ blocking: false, value: undefined });
        expect(buildSessionTriggerWorkflowInputs({ when, fields: automatic, declarations: [...declarations], retainedInputs: {} })).toEqual({});
        const manual = read({}, true);
        expect(manual[0]).toMatchObject({ blocking: true, errorCode: 'missing_required_input' });
        expect(read({ period: alternate }, true)[0]).toMatchObject({ blocking: false, value: alternate });
        const explicit = read({ period: alternate });
        expect(buildSessionTriggerWorkflowInputs({ when, fields: explicit, declarations: [...declarations], retainedInputs: {} }))
            .toEqual({ period: alternate });
        expect(read({}, false, { period: '{' })[0]).toMatchObject({ blocking: true, errorCode: 'invalid_input' });
    });

    it.each([
        { kind: 'once', scheduledAt: Date.UTC(2032, 0, 1, 0, 30) },
        { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: null },
    ] as const)('requires a value or a Workflow fallback for a zoneless $kind', (schedule) => {
        const when = readScheduleWhen(schedule);
        const base = { name: 'period', valueType: 'json', required: true } as const;
        const read = (timeZone?: string) => projectSessionTriggerWorkflowInputFields({
            when,
            schedules: [schedule],
            inputs: [{ ...base, defaultFrom: { kind: 'previous_calendar_month', timeZone } }],
            values: {},
        })[0];
        expect(read()).toMatchObject({ value: undefined, blocking: true, errorCode: 'missing_required_input' });
        expect(read('America/Los_Angeles')).toMatchObject({ value: undefined, blocking: false, errorCode: null });
    });

    it('preserves a saved PR watch deadline while changing unrelated fields', () => {
        const deadline = { kind: 'once' as const, scheduledAt: 1_800_000_000_000 };
        const pullRequest = { repository: 'happier-dev/happier', number: 42 };
        const when = readTriggerWhen({ kind: 'ciFailed', pullRequest, id: AutomationTriggerIdSchema.parse('saved-watch'),
            sourceSessionId: 'watch-session', revision: 0, enabled: true, createdAt: 1, updatedAt: 1,
            watch: { deadline, nextRunAt: deadline.scheduledAt, remainingOccurrences: 1 } });
        if (!when) throw new Error('Expected the saved PR watch');
        expect(buildTriggerDefinition({ when, enabled: false, sessionId: 'watch-session' }))
            .toEqual({ kind: 'ciFailed', enabled: false, pullRequest, deadline });
    });
    it('keeps saved Action reach out of the editable definition', () => {
        const definition = AutomationActionTriggerSchema.parse({
            kind: 'action', phase: 'before', actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], mode: 'wait',
            subject: { kind: 'environment', serverId: 'home', environmentId: 'deployment' },
        });
        const when = readTriggerWhen({ ...definition, id: AutomationTriggerIdSchema.parse('saved-deploy'),
            revision: 0, enabled: true, createdAt: 1, updatedAt: 1, reachesOthers: true });
        if (!when) throw new Error('Expected the saved Action When');
        expect(buildTriggerDefinition({ when, enabled: true, sessionId: null })).toEqual({ ...definition, enabled: true });
    });
    it('keeps an unfinished lifecycle filter unsaveable in both existing and new Sessions', () => {
        const when = { kind: 'turnEnds' as const, filterInvalid: true as const };
        expect(buildTriggerDefinition({ when, enabled: true, sessionId: null })).toBeNull();
        expect(buildInitialTriggerDefinition({ when, enabled: true })).toBeNull();
    });
    // P01 U2: watched scope is independent of the Session retaining the habit.
    it.each([
        undefined,
        { kind: 'session' as const, serverId: 'portable-home', sessionId: 'watched-session' },
        { kind: 'project' as const, serverId: 'portable-home', projectKey: 'project-one' },
        { kind: 'machine' as const, serverId: 'portable-home', machineId: 'machine-one' },
    ])('writes the chosen Session event scope without substituting the lifetime Session: %j', subject => {
        expect(buildTriggerDefinition({ when: { kind: 'needsYou', ...(subject ? { subject } : {}), nextTimeOnly: true },
            enabled: true, sessionId: 'habit-session' })).toEqual({ kind: 'sessionLifecycle', enabled: true,
            ...(subject ? { subject } : {}), events: ['userActionRequired'], policy: { kind: 'firstMatch' } });
    });

    it('authors a turn-start event from the canonical lifecycle group', () => {
        expect(buildTriggerDefinition({ when: { kind: 'turnStarts' }, enabled: true, sessionId: null }))
            .toEqual({ kind: 'sessionLifecycle', enabled: true, events: ['parentTurnStarted'], policy: { kind: 'everyMatch' } });
    });
    it('preserves the authored occurrence budget when preparing a Session birth trigger', () => {
        expect(buildInitialTriggerDefinition({ when: { kind: 'needsYou', policy: { kind: 'nextMatches', count: 3 } }, enabled: true }))
            .toEqual({ kind: 'sessionLifecycle', enabled: true, events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 3 } });
    });

    it('preserves a retained next-matches policy while changing an unrelated field', () => {
        const when = readTriggerWhen({ kind: 'sessionLifecycle', enabled: true,
            events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 3 } });
        expect(when).toEqual({ kind: 'needsYou', policy: { kind: 'nextMatches', count: 3 } });
        if (!when) throw new Error('Expected the saved Session event');
        expect(buildTriggerDefinition({ when,
            enabled: false, sessionId: null })).toEqual({ kind: 'sessionLifecycle', enabled: false,
            events: ['userActionRequired'], policy: { kind: 'nextMatches', count: 3 } });
    });

    it('keeps the shared lifecycle filter when an existing habit is edited', () => {
        const authored = readPluginEventAutomationFilterDraft([
            { id: 'profile', field: '/launchProfileId', op: 'in', valueText: '["review-profile","work-profile"]' },
            { id: 'changes', field: '/changedFiles', op: 'eq', valueText: 'true' },
        ]);
        if (!authored.valid || !authored.filter) throw new Error('Expected the shared Event filter');
        const trigger = { kind: 'sessionLifecycle' as const, enabled: true,
            events: ['parentTurnCompleted' as const], policy: { kind: 'everyMatch' as const }, filter: authored.filter };
        const when = readTriggerWhen(trigger);
        expect(when).toMatchObject({ kind: 'turnEnds', filter: authored.filter });
        if (!when) throw new Error('Expected the saved lifecycle habit');
        expect(buildTriggerDefinition({ when, enabled: false, sessionId: null }))
            .toEqual({ ...trigger, enabled: false });
        expect(buildInitialTriggerDefinition({ when, enabled: true }))
            .toEqual(trigger);
    });

    it('preserves saved event membership when an unrelated field changes', () => {
        const when = readTriggerWhen({ kind: 'sessionLifecycle', enabled: true,
            events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } });
        if (!when) throw new Error('Expected the saved Session event');
        expect(buildTriggerDefinition({ when, enabled: false, sessionId: null })).toEqual({
            kind: 'sessionLifecycle', enabled: false, events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' },
        });
    });

    it('keeps an exact turn incomplete until its watched subject is an exact Session', () => {
        const bound = { kind: 'turnEnds' as const, sourceTurnId: 'turn-one' };
        for (const subject of [undefined,
            { kind: 'project' as const, serverId: 'portable-home', projectKey: 'project-one' },
            { kind: 'machine' as const, serverId: 'portable-home', machineId: 'machine-one' }]) {
            expect(buildTriggerDefinition({ when: { ...bound, ...(subject ? { subject } : {}) },
                enabled: true, sessionId: 'habit-session' })).toBeNull();
        }
        const subject = { kind: 'session' as const, serverId: 'portable-home', sessionId: 'watched-session' };
        expect(buildTriggerDefinition({ when: { ...bound, subject }, enabled: true, sessionId: 'habit-session' }))
            .toMatchObject({ subject, policy: { kind: 'currentTurn', sourceTurnId: 'turn-one' } });
    });

    it.each([
        { phase: 'before', mode: 'wait', onFailure: 'ask',
            subject: { kind: 'machine', serverId: 'home-one', machineId: 'machine-one' } },
        { phase: 'before', mode: 'notify' },
        { phase: 'after' },
    ])('round-trips an opened $phase Action attachment without changing its subject or failure policy', config => {
        const when = AutomationActionTriggerSchema.parse({ kind: 'action',
            actionIds: ['machines.command.run'], ...config });
        // The Account trigger owner has already opened the private Action definition.
        // Its form projection contains authored facts, not the server's sealed envelope.
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'action-attachment', revision: 1,
            enabled: true, health: 'available', scopeSessionId: null,
            target: { kind: 'workflow', ref: '00000000-0000-4000-8000-000000000001' },
            triggers: [{ id: '00000000-0000-4000-8000-000000000002', revision: 1,
                enabled: true, createdAt: 1, updatedAt: 1, ...when }] });
        const form = readWorkflowTriggerSetForm(set, set.triggers[0]!.id);
        expect(form?.when).toEqual(when);
        if (!form) throw new Error('Expected an editable Action attachment');
        expect(buildTriggerDefinition({ when: form.when, enabled: false, sessionId: null }))
            .toEqual({ ...when, enabled: false });
    });
    it('resolves relative schedules at save time and refuses invalid dates or delays', async () => {
        const { resolveOnceSchedule } = await import('./triggerSchedule');
        const draft = { date: '', time: '', relative: 'in 20 min' };
        expect(resolveOnceSchedule(draft, 1_000)).toBe(1_201_000);
        expect(resolveOnceSchedule(draft, 61_000)).toBe(1_261_000);
        for (const relative of ['in 0 min', 'in -2 min', 'tomorrow-ish', 'in Infinity hours']) {
            expect(resolveOnceSchedule({ ...draft, relative }, 1_000)).toBeNull();
        }
        expect(resolveOnceSchedule({ date: '2030-02-31', time: '09:00', relative: '' }, 1_000)).toBeNull();
    });
    it('reopens and preserves the exact Run lifecycle source when editing a managed rule', async () => {
        const { AutomationTriggerDetailSchema} = await import('@happier-dev/protocol/automations/automationTriggerProjectionV1');
        const source = { kind: 'execution_run', machineId: 'source-machine', runId: 'run-exact', sessionId: 'source-session' } as const;
        const trigger = AutomationTriggerDetailSchema.parse({ kind: 'runLifecycle', id: 'run-trigger', revision: 1,
            enabled: true, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null, source, condition: 'terminal',
            remainingOccurrences: 1, status: { state: 'waiting', runId: null } });
        const when = readTriggerWhen(trigger);
        expect(when).toEqual({ kind: 'runLifecycle', source, condition: 'terminal' });
        if (when === null) throw new Error('Expected the saved Run condition');
        expect(buildTriggerDefinition({ when, enabled: false, sessionId: null })).toEqual({
            kind: 'runLifecycle', source, condition: 'terminal', enabled: false,
        });
        expect(buildTriggerExecutionTarget({ kind: 'doAction', actionId: 'machines.managed.delete', input: {} },
            { kind: 'detached_run' })).toEqual({ kind: 'detached_run' });
    });
    it('retains observation-only Event intent when reopening its saved trigger', () => {
        const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: 'automation',
            triggerId: '00000000-0000-4000-8000-000000000001', triggerRevision: 1, triggerKind: 'pluginEvent',
            eventRef: { pluginId: 'example.events', localId: 'deployment-review' }, sourceSelectorId: '00000000-0000-4000-8000-000000000002' });
        const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            definition: { v: 1, sourceInstanceId: 'repository:42', sourceConfig: {}, displayLabel: 'Repository',
                filter: null, maximumObservationAgeMs: null } });
        const set = WorkflowTriggerSetV1Schema.parse({ automationId: 'automation', revision: 1, enabled: true,
            health: 'available', scopeSessionId: null, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
            triggers: [{ kind: 'pluginEvent', id: '00000000-0000-4000-8000-000000000001', revision: 1,
            enabled: true, createdAt: 1, updatedAt: 1, eventRef: { pluginId: 'example.events', localId: 'deployment-review' },
            sourceSelectorId: '00000000-0000-4000-8000-000000000002', sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
            triggerDefinitionEnvelope: JSON.stringify(envelope) }] });
        const trigger = set.triggers[0]!;
        if (trigger.kind !== 'pluginEvent') throw new Error('Expected saved Event');
        expect(readTriggerWhen(trigger, { kind: 'observationOnly' })).toEqual({ kind: 'pluginEvent', value: null,
            eventRef: trigger.eventRef, observationOnly: { kind: 'observationOnly' } });
        const form = readWorkflowTriggerSetForm(set, trigger.id);
        expect(form).toEqual({ kind: 'observationOnly', enabled: true, when: { kind: 'pluginEvent', value: null,
            eventRef: trigger.eventRef, observationOnly: { kind: 'observationOnly' } } });
        expect(form).not.toHaveProperty('then');
        expect(readWorkflowTriggerSetForm({ ...set, enabled: false }, trigger.id)).toMatchObject({ enabled: false });
        expect(readWorkflowTriggerSetForm({ ...set, health: 'source_unavailable' }, trigger.id)).toBeNull();
    });
    it.each(['prComment', 'ciFailed'] as const)('binds declared JSON prUpdate from %s occurrence rather than requiring a constant', kind => {
        const inputs = [{ name: 'prUpdate', valueType: 'json' as const, required: true },
            { name: 'request', valueType: 'string' as const, required: true }];
        const when = { kind, pullRequest: { repository: 'acme/widgets', number: 42 } };
        const fields = projectSessionTriggerWorkflowInputFields({ when, inputs, values: { request: 'Analyse this update' } });
        expect(fields.map(field => field.definition.name)).toEqual(['request']);
        expect(fields.some(field => field.blocking)).toBe(false);
        expect(buildSessionTriggerWorkflowInputs({ when, fields, declarations: inputs,
            retainedInputs: { prUpdate: { manualSeed: true }, request: 'Old request' } }))
            .toEqual({ request: 'Analyse this update', prUpdate: { manualSeed: true } });
        expect(buildSessionTriggerWorkflowInputs({ when, fields, declarations: inputs.slice(1),
            retainedInputs: { prUpdate: { undeclared: true } } })).toEqual({ request: 'Analyse this update' });
        expect(inputs).toHaveLength(2);
    });
    it('keeps the testers of a Review habit when its trigger form saves something else', () => {
        const inputs = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!.definition.inputs;
        const when = { kind: 'turnEnds' as const, events: ['parentTurnCompleted' as const] };
        const saved = { reviewers: [{ kind: 'engine', engineId: 'coderabbit' }], testers: [{ kind: 'agent' }],
            tryIt: { app: { url: 'http://localhost:5173/' }, targets: [] } };
        const fields = projectSessionTriggerWorkflowInputFields({ when, inputs, values: { ...saved, focus: 'Only the new page' } });
        expect(buildSessionTriggerWorkflowInputs({ when, fields, declarations: inputs, retainedInputs: saved }))
            .toMatchObject({ ...saved, focus: 'Only the new page' });
    });
    it('keeps non-PR required inputs and incompatible prUpdate declarations in the normal repair form', () => {
        const inputs = [{ name: 'prUpdate', valueType: 'json' as const, required: true }];
        const scheduled = projectSessionTriggerWorkflowInputFields({ when: { kind: 'schedule', schedule: null,
            expression: '0 9 * * *', timezone: null }, inputs, values: {} });
        expect(scheduled).toMatchObject([{ definition: inputs[0], blocking: true, errorCode: 'missing_required_input' }]);
        const incompatible = projectSessionTriggerWorkflowInputFields({ when: { kind: 'prComment',
            pullRequest: { repository: 'acme/widgets', number: 42 } }, inputs: [{ ...inputs[0]!, valueType: 'string' }], values: {} });
        expect(incompatible).toMatchObject([{ blocking: true, errorCode: 'missing_required_input' }]);
    });

    it('leaves the lifecycle source to the occurrence while preserving an explicit or manual source', () => {
        const when = { kind: 'turnEnds' } as const;
        const originSession = { serverId: 'srv_trigger_test_home', sessionId: 'form-session' };
        const explicitSession = { serverId: 'srv_trigger_test_home', sessionId: 'chosen-session' };
        const declarations = [{ name: 'sourceSession', valueType: 'json', required: true,
            inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }] as const;
        const project = (values: Readonly<Record<string, typeof originSession>>, manual = false) => {
            const fields = projectSessionTriggerWorkflowInputFields({ when, inputs: declarations, values, originSession, manual });
            expect(fields.some(field => field.blocking)).toBe(false);
            return buildSessionTriggerWorkflowInputs({ when, fields, declarations, retainedInputs: values });
        };
        expect(project({})).toEqual({});
        expect(project({ sourceSession: explicitSession })).toEqual({ sourceSession: explicitSession });
        expect(project({}, true)).toEqual({ sourceSession: originSession });
    });

    it.each(['session', 'account'] as const)('authors the selected Agent on a new %s prompt trigger', (scope) => {
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.agents', localId: 'reviewer' } };
        const then = { kind: 'sendPrompt' as const, prompt: 'Review the changes', selection: { agentTarget } };
        const target = buildTriggerTarget(then, scope);
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        expect(validateWorkflowDefinition(target.definition).valid).toBe(true);
        expect(target.definition.defaults).toMatchObject({ agentTarget });
        expect(readTriggerThen(target)).toMatchObject({ sourceDefinition: { defaults: { agentTarget } } });
    });
    it('keeps a new Account prompt incomplete until its contextual Agent is selected', () => {
        expect(buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Review the changes' }, 'account')).toBeNull();
    });
    it('changes a retained step Agent without replacing the default Agent or other settings', () => {
        const created = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Review', selection }, 'account');
        if (created?.kind !== 'inline') throw new Error('expected an inline target');
        const target = { ...created, definition: { ...created.definition, blocks: created.definition.blocks.map(block =>
            block.kind === 'step' ? { ...block, execution: { agentTarget: selection.agentTarget,
                permissionMode: 'read-only' as const } } : block) } };
        const original = readTriggerThen(target);
        expect(buildTriggerTarget(original, 'account')).toEqual(target);
        if (original.kind !== 'sendPrompt') throw new Error('expected a prompt form');
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const changed = buildTriggerTarget({ ...original, selection: { agentTarget } }, 'account');
        if (changed?.kind !== 'inline') throw new Error('expected an inline target');
        const step = changed.definition.blocks[0];
        if (step?.kind !== 'step') throw new Error('expected an Agent step');
        expect(resolveWorkflowStepSelectionV1({ defaults: changed.definition.defaults, step: step.execution,
            purpose: 'authoring' }).selection).toMatchObject({ agentTarget, permissionMode: 'read-only' });
        expect(step.execution?.agentTarget).toEqual(agentTarget);
        expect(changed.definition.defaults.agentTarget).toEqual(selection.agentTarget);
        expect(validateWorkflowDefinition(changed.definition).valid).toBe(true);
    });
    it('keeps an inputless predecessor Session start intact when reviewing its trigger', () => {
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'seed', selection }, 'account');
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        const inputless = { ...target, definition: { ...target.definition,
            blocks: target.definition.blocks.map((block) => block.kind === 'step'
                ? { ...block, inputMode: 'none' as const, document: { ...block.document, text: '' } } : block) } };
        const then = readTriggerThen(inputless);
        expect(then.kind).toBe('kept');
        expect(buildTriggerTarget(then, 'account')).toEqual(inputless);
    });
    it('preserves the exact retained prompt when Save changes only the trigger configuration', () => {
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'seed', selection }, 'account');
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        const retained = { ...target, definition: { ...target.definition,
            blocks: target.definition.blocks.map((block) => block.kind === 'step'
                ? { ...block, document: { ...block.document, text: '  retain this prompt\n' } } : block) } };
        const then = readTriggerThen(retained);
        expect(buildTriggerTarget(then, 'account')).toEqual(retained);
    });
    it.each(['defaults', 'step'] as const)('preserves a retained %s destination across editor scopes, but accepts a deliberate change', async (placement) => {
        const { TriggerTargetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/triggerTargetV1');
        const created = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Review', selection }, 'account');
        if (created?.kind !== 'inline') throw new Error('expected an inline target');
        const conversation = { kind: 'existing_session' as const, sessionId: 'destination', machineId: 'machine' };
        const retained = TriggerTargetV1Schema.parse({ ...created, definition: { ...created.definition,
            ...(placement === 'defaults' ? { defaults: { ...created.definition.defaults, conversation } } : {}),
            blocks: created.definition.blocks.map(block => block.kind === 'step' && placement === 'step'
                ? { ...block, execution: { ...block.execution, conversation } } : block),
        } });
        const then = readTriggerThen(retained);
        if (then.kind !== 'sendPrompt') throw new Error('expected a prompt form');
        expect(TriggerTargetV1Schema.parse(buildTriggerTarget(then, 'session'))).toEqual(retained);
        const changed = TriggerTargetV1Schema.parse(buildTriggerTarget({ ...then,
            runsIn: { kind: 'session', sessionId: 'chosen-destination', machineId: 'other-machine' },
        }, 'account'));
        if (changed.kind !== 'inline') throw new Error('expected an inline target');
        const step = changed.definition.blocks[0];
        expect(resolveWorkflowStepSelectionV1({ defaults: changed.definition.defaults,
            step: step?.kind === 'step' ? step.execution : undefined, purpose: 'authoring' }).selection.conversation)
            .toEqual({ kind: 'existing_session', sessionId: 'chosen-destination', machineId: 'other-machine' });
    });
    it('keeps a retained origin-session prompt when edited from the Account surface', () => {
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Continue here' }, 'session');
        if (!target) throw new Error('expected an inline target');
        expect(buildTriggerTarget(readTriggerThen(target), 'account')).toEqual(target);
    });
    it('writes a configured plugin event through the shared trigger form without requiring a session', async () => {
        const { AutomationTriggerDefinitionInputSchema } = await import('@happier-dev/protocol/automations/automationTriggerDefinition');
        const trigger = AutomationTriggerDefinitionInputSchema.parse({
            kind: 'pluginEvent', enabled: true,
            eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
            sourceInstanceId: 'repository:42', sourceContractVersion: 3,
            sourceConfig: { repository: 'acme/widgets' }, displayLabel: 'acme/widgets',
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-1',
                pluginId: 'acme.github', materializationId: 'github-1',
            } },
            filter: { v: 1, all: [{ field: '/action', op: 'eq', value: 'opened' }] },
            maximumObservationAgeMs: null,
        });
        if (trigger.kind !== 'pluginEvent' || !('sourceInstanceId' in trigger)) throw new Error('expected a configured event');
        expect(buildTriggerDefinition({ when: { kind: 'pluginEvent', value: trigger }, enabled: false, sessionId: null }))
            .toEqual({ ...trigger, enabled: false });
        expect(buildTriggerDefinition({ when: { kind: 'pluginEvent', value: null }, enabled: true, sessionId: null }))
            .toBeNull();
    });
    it('keeps the original prompt step and execution defaults while editing a legacy prompt', () => {
        const created = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Before', selection }, 'account');
        if (created?.kind !== 'inline') throw new Error('expected an inline target');
        const target = { ...created, definition: { ...created.definition,
            defaults: { ...created.definition.defaults, profileId: 'reviewed-profile', permissionMode: 'read-only' },
            blocks: created.definition.blocks.map((block) => ({ ...block, id: 'retained-step' })),
        } };
        const then = readTriggerThen(target);
        if (then.kind !== 'sendPrompt') throw new Error('expected a prompt form');
        const changed = buildTriggerTarget({ ...then, prompt: 'After' }, 'account');
        expect(changed).toMatchObject({ kind: 'inline', definition: {
            defaults: { profileId: 'reviewed-profile', permissionMode: 'read-only', conversation: { kind: 'fresh' } },
            blocks: [{ id: 'retained-step', document: { text: 'After' } }],
        } });
    });
    it.each(['prComment', 'ciFailed'] as const)('keeps %s and its selected pull request through add and edit', (kind) => {
        expect(createDefaultWhen(kind)).toEqual({ kind, pullRequest: null });
        const when = { kind, pullRequest: { repository: 'happier-dev/happier', number: 42 } };
        const trigger = buildTriggerDefinition({ when, enabled: true, sessionId: 'session-1' });
        expect(trigger).toEqual({ kind, enabled: true, pullRequest: when.pullRequest });
        const saved = { ...trigger, id: 'trigger-1' } as unknown as Parameters<typeof readTriggerWhen>[0];
        expect(readTriggerWhen(saved)).toEqual(when);
        expect(buildTriggerDefinition({ when: createDefaultWhen(kind), enabled: true, sessionId: 'session-1' })).toBeNull();
        expect(buildTriggerDefinition({ when, enabled: true, sessionId: null })).toBeNull();
    });
    // Owner 12-14: what a person chose on the trigger wins, so editing anything else must not lose it.
    // `null` is a choice too (their own approval settings), never the same as nothing chosen.
    it.each([['prComment', 'builtin:careful'], ['prComment', null], ['ciFailed', 'builtin:careful'], ['ciFailed', null]] as const)(
        'keeps the approval profile chosen on a saved %s trigger (%s) when the trigger is edited', (kind, defaultApprovalProfileId) => {
            const pullRequest = { repository: 'happier-dev/happier', number: 42 };
            const when = readTriggerWhen({ kind, pullRequest, defaultApprovalProfileId, id: AutomationTriggerIdSchema.parse('saved-watch'),
                sourceSessionId: 'watch-session', revision: 0, enabled: true, createdAt: 1, updatedAt: 1 });
            if (!when) throw new Error('Expected the saved pull request trigger');
            const edited = { kind, enabled: false, pullRequest, defaultApprovalProfileId };
            expect(buildTriggerDefinition({ when, enabled: false, sessionId: 'watch-session' })).toEqual(edited);
            expect(buildInitialTriggerDefinition({ when, enabled: false })).toEqual(edited);
        });
    it('preselects exactly one link without copying its provider into the strict pull-request selection', () => {
        const link = { provider: 'github' as const, repository: 'happier-dev/happier', number: 42 };
        expect(createDefaultWhen('prComment', [link])).toEqual({ kind: 'prComment',
            pullRequest: { repository: link.repository, number: link.number } });
        expect(createDefaultWhen('ciFailed', [link, { ...link, number: 43 }])).toEqual({ kind: 'ciFailed', pullRequest: null });
    });
    it('keeps the chosen recipient of a Notify me channel beside a channel that needs none', () => {
        const mailbox = 'team@example.test';
        const channels = [{ channelId: 'expo_push' }, { channelId: 'happier.channel.email/alerts', destination: {
            connectionId: 'mail', endpoint: { kind: 'direct' as const, audience: 'direct' as const, id: mailbox },
            newThread: { recipients: [mailbox], subject: 'Release' },
        } }];
        const target = buildTriggerTarget({ kind: 'notifyMe', message: 'Released', title: '', channels });
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        const [step] = target.definition.blocks;
        expect(step?.kind === 'action' ? step.input : null).toEqual({ message: { kind: 'literal', value: 'Released' },
            channelDestinations: { kind: 'literal', value: channels } });
        expect(readTriggerThen(target)).toEqual({ kind: 'notifyMe', message: 'Released', title: '', channels });
    });
    it('writes Notify me as one Notify me step: two Send to channels are both kept, none means your notification settings', () => {
        const two = buildTriggerTarget({ kind: 'notifyMe', message: 'The review converged', title: '', channels: [{ channelId: 'discord' }, { channelId: 'push' }] });
        expect(two?.kind).toBe('inline');
        if (two?.kind !== 'inline') return;
        const [step] = two.definition.blocks;
        expect(step).toMatchObject({
            kind: 'action',
            actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'The review converged' }, channels: { kind: 'literal', value: ['discord', 'push'] } },
        });
        expect(readTriggerThen(two)).toEqual({ kind: 'notifyMe', message: 'The review converged', title: '', channels: [{ channelId: 'discord' }, { channelId: 'push' }] });

        const none = buildTriggerTarget({ kind: 'notifyMe', message: 'Done', title: 'Payments', channels: [] });
        if (none?.kind !== 'inline') throw new Error('expected an inline target');
        const [onlyStep] = none.definition.blocks;
        expect(onlyStep?.kind === 'action' ? Object.keys(onlyStep.input).sort() : null).toEqual(['message', 'title']);
    });

    it('writes Send a prompt as one step that continues this session, and reads it back', () => {
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: '  Summarize overnight CI  ' });
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        expect(target.definition.defaults.conversation).toEqual({ kind: 'origin_session' });
        expect(readTriggerThen(target)).toMatchObject({ kind: 'sendPrompt', prompt: 'Summarize overnight CI' });
        // An Account trigger has no session to continue: its prompt starts a new one.
        const account = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Morning digest', selection }, 'account');
        expect(account?.kind === 'inline' ? account.definition.defaults.conversation : null).toEqual({ kind: 'fresh' });
        // An empty prompt is not a target yet.
        expect(buildTriggerTarget({ kind: 'sendPrompt', prompt: '   ' })).toBeNull();
    });

    it('writes Run a workflow as the reference arm', () => {
        expect(buildTriggerTarget({ kind: 'runWorkflow', ref: 'builtin:review-and-converge', inputs: {} }))
            .toEqual({ kind: 'workflow', ref: 'builtin:review-and-converge' });
        expect(buildTriggerTarget({ kind: 'runWorkflow', ref: null, inputs: {} })).toBeNull();
        expect(buildTriggerExecutionTarget({ kind: 'runWorkflow', ref: 'builtin:review-and-converge', inputs: {} }))
            .toEqual({ kind: 'session' });
    });

    it('keeps the trigger context inputs when a workflow reference is reopened for editing', () => {
        const inputs = { apply: 'report', maxRounds: 5, engines: ['codex'] };
        const then = readTriggerThen({ kind: 'workflow', ref: 'builtin:review-and-converge' }, undefined, inputs);
        expect(then).toEqual({ kind: 'runWorkflow', ref: 'builtin:review-and-converge', inputs });
        // Constant inputs belong to the Action request, never the strict target arm.
        expect(buildTriggerTarget(then)).toEqual({ kind: 'workflow', ref: 'builtin:review-and-converge' });
    });

    it('keeps constant inputs for an inline target the popover does not author', () => {
        const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Review' });
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        const keptTarget = { ...target, definition: { ...target.definition,
            inputs: [{ name: 'brief', valueType: 'string' as const, required: true }] } };
        expect(readTriggerThen(keptTarget, undefined, { brief: 'Retained' })).toEqual({
            kind: 'kept', target: keptTarget, inputs: { brief: 'Retained' },
        });
    });

    it('writes each session kind as its chosen lifecycle scope, and a weekly schedule as its cron', () => {
        const subject = { kind: 'session' as const, serverId: 'portable-home', sessionId: 'session-1' };
        expect(buildTriggerDefinition({ when: { kind: 'turnEnds', subject }, enabled: true, sessionId: 'session-1' })).toEqual({
            kind: 'sessionLifecycle', enabled: true, subject,
            events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], policy: { kind: 'everyMatch' },
        });
        expect(buildTriggerDefinition({ when: { kind: 'sessionArchived' }, enabled: false, sessionId: 'session-1' }))
            .toMatchObject({ events: ['sessionArchived'], enabled: false });
        const weekly = buildTriggerDefinition({
            when: { kind: 'schedule', schedule: { repeat: 'weekly', hour: 2, minute: 30, day: 3 }, expression: '', timezone: 'Europe/Zurich' },
            enabled: true,
            sessionId: null,
        });
        expect(weekly).toEqual({ kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '30 2 * * 3', everyMs: null, timezone: 'Europe/Zurich' } });
        // P01 U2: omitted subject means any Session, independently of lifetime.
        expect(buildTriggerDefinition({ when: { kind: 'needsYou' }, enabled: true, sessionId: null }))
            .toMatchObject({ kind: 'sessionLifecycle', events: ['userActionRequired'] });
    });

    it('reads a saved everyMatch lifecycle and custom schedule back as the When they were written with', () => {
        const triggers = WorkflowTriggerSetV1Schema.parse({ automationId: 'habit', revision: 1, enabled: true,
            health: 'available', target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
            triggers: [
                { id: 'archived', revision: 1, kind: 'sessionLifecycle', enabled: true,
                    subject: { kind: 'session', serverId: 'portable-home', sessionId: 'source' }, events: ['sessionArchived'], policy: { kind: 'everyMatch' },
                    createdAt: 1, updatedAt: 1, remainingOccurrences: null,
                    status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: 'opened-definition' },
                { id: 'custom', revision: 1, kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '*/15 * * * *', everyMs: null, timezone: null },
                    createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null },
            ] }).triggers;
        expect(readTriggerWhen(triggers[0]!)).toEqual({ kind: 'sessionArchived',
            subject: { kind: 'session', serverId: 'portable-home', sessionId: 'source' } });
        // A cron that is not a simple schedule keeps its expression.
        expect(readTriggerWhen(triggers[1]!)).toEqual({ kind: 'schedule', schedule: null, expression: '*/15 * * * *', timezone: null });
    });

    it.each([
        [['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], null],
        [['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'], 'viewed-session'],
        [['userActionRequired'], 'viewed-session'],
    ] as const)('keeps a retained lifecycle source %j independent of the editor context %s', async (events, sessionId) => {
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const trigger = WorkflowTriggerSetV1Schema.parse({ automationId: 'habit', revision: 1, enabled: true,
            health: 'available', target: { kind: 'workflow', ref: 'builtin:review-and-converge' },
            triggers: [{ id: 'event', revision: 1, kind: 'sessionLifecycle', enabled: true,
                subject: { kind: 'session', serverId: 'portable-home', sessionId: 'original-source' }, events,
                policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' }, createdAt: 1, updatedAt: 1,
                remainingOccurrences: 1, status: { state: 'waiting', runId: null }, triggerDefinitionEnvelope: 'opened-definition' }] }).triggers[0]!;
        const when = readTriggerWhen(trigger);
        if (!when) throw new Error('Expected editable lifecycle');
        expect(buildTriggerDefinition({ when, enabled: false, sessionId })).toEqual({
            kind: 'sessionLifecycle', enabled: false, subject: { kind: 'session', serverId: 'portable-home', sessionId: 'original-source' },
            events,
            policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' },
        });
    });

    it('keeps every date of a monthly schedule, unless its saved overlap was chosen otherwise', () => {
        const build = (when: NonNullable<ReturnType<typeof readTriggerWhen>>) => buildTriggerDefinition({ when, enabled: true, sessionId: null });
        const saved = (scheduleExpr: string, overlapPolicy?: string) => readTriggerWhen({ kind: 'schedule',
            schedule: { kind: 'cron', scheduleExpr, everyMs: null, timezone: 'Europe/Zurich' }, ...(overlapPolicy ? { overlapPolicy } : {}) } as never)!;
        expect(build(saved('0 9 * * 1#1'))).toMatchObject({ overlapPolicy: 'queue_all', schedule: { scheduleExpr: '0 9 * * 1#1' } });
        expect(build(saved('0 9 * * 5L', 'allow_concurrent'))).toMatchObject({ overlapPolicy: 'allow_concurrent' });
        expect(build(saved('0 9 * * 5L', 'keep_latest'))).not.toHaveProperty('overlapPolicy');
        expect(build(saved('0 9 * * 1'))).not.toHaveProperty('overlapPolicy');
        expect(build(saved('0 9 * * 1', 'queue_all'))).toMatchObject({ overlapPolicy: 'queue_all' });
    });

    it('reads an hourly cron as the simple Every hour schedule, and writes it back as the same cron', () => {
        const hourly = { kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '54 * * * *', everyMs: null, timezone: null } } as unknown as Parameters<typeof readTriggerWhen>[0];
        const when = readTriggerWhen(hourly);
        expect(when).toMatchObject({ kind: 'schedule', schedule: { repeat: 'hourly', minute: 54 }, expression: '54 * * * *' });
        expect(buildTriggerDefinition({ when: when!, enabled: true, sessionId: null })).toMatchObject({
            kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '54 * * * *' },
        });
    });

    it('keeps an interval schedule ("Every hour") editable: it reads back and is written back as the same interval', () => {
        const hourly = { kind: 'schedule', schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: 'Europe/Zurich' } } as unknown as Parameters<typeof readTriggerWhen>[0];
        const when = readTriggerWhen(hourly);
        expect(when).toEqual({ kind: 'schedule', schedule: null, expression: '', everyMs: 3_600_000, timezone: 'Europe/Zurich' });
        expect(buildTriggerDefinition({ when: when!, enabled: false, sessionId: null })).toEqual({
            kind: 'schedule',
            enabled: false,
            schedule: { kind: 'interval', scheduleExpr: null, everyMs: 3_600_000, timezone: 'Europe/Zurich' },
        });
    });

    it('writes Do an action as one Action step with literal fields, and reads it back', () => {
        const target = buildTriggerTarget({ kind: 'doAction', actionId: 'session.message.send', input: { message: 'Status?', empty: '' } });
        if (target?.kind !== 'inline') throw new Error('expected an inline target');
        expect(target.definition.blocks[0]).toMatchObject({
            kind: 'action', actionId: 'session.message.send', input: { message: { kind: 'literal', value: 'Status?' } },
        });
        // An empty field is not written as a value.
        expect(target.definition.blocks[0]?.kind === 'action' ? Object.keys(target.definition.blocks[0].input) : null).toEqual(['message']);
        expect(readTriggerThen(target)).toEqual({ kind: 'doAction', actionId: 'session.message.send', input: { message: 'Status?' } });
        expect(buildTriggerTarget({ kind: 'doAction', actionId: null, input: {} })).toBeNull();
    });

    it.each(['account', 'session'] as const)('keeps a Do Action condition when only the rest of a %s trigger is edited', scope => {
        const plain = buildTriggerTarget({ kind: 'doAction', actionId: 'session.message.send', input: { message: 'Status?' } }, scope);
        if (plain?.kind !== 'inline') throw new Error('expected an inline target');
        const withStep = (extra: object) => TriggerTargetV1Schema.parse({ ...plain, definition: { ...plain.definition,
            blocks: plain.definition.blocks.map(block => ({ ...block, ...extra })) } });
        const conditional = withStep({ onlyWhen: { kind: 'compare', left: { kind: 'literal', value: 'a' }, operator: 'eq',
            right: { kind: 'literal', value: 'b' } } });
        expect(conditional).toMatchObject({ definition: { blocks: [{ onlyWhen: expect.anything() }] } });
        expect(buildTriggerTarget(readTriggerThen(conditional), scope)).toEqual(conditional);

        const named = withStep({ id: 'ask-status' });
        expect(readTriggerThen(named)).toMatchObject({ kind: 'doAction', input: { message: 'Status?' } });
        expect(buildTriggerTarget(readTriggerThen(named), scope)).toEqual(named);
    });

    it('sends an Account prompt where Runs in says: a new session, a chosen session, or a background run', () => {
        const existing = buildTriggerTarget({ kind: 'sendPrompt', prompt: 'Triage', runsIn: { kind: 'session', sessionId: 's-1', machineId: 'm-1' } }, 'account');
        if (existing?.kind !== 'inline') throw new Error('expected an inline target');
        expect(existing.definition.defaults.conversation).toEqual({ kind: 'existing_session', sessionId: 's-1', machineId: 'm-1' });
        expect(readTriggerThen(existing)).toMatchObject({ runsIn: { kind: 'session', sessionId: 's-1', machineId: 'm-1' } });

        const background = { kind: 'sendPrompt', prompt: 'Triage', runsIn: { kind: 'backgroundRun' }, selection } as const;
        expect(buildTriggerExecutionTarget(background)).toEqual({ kind: 'detached_run' });
        const written = buildTriggerTarget(background, 'account');
        if (written?.kind !== 'inline') throw new Error('expected an inline target');
        expect(readTriggerThen(written, { kind: 'detached_run' })).toMatchObject({ runsIn: { kind: 'backgroundRun' } });
        expect(buildTriggerExecutionTarget({ kind: 'sendPrompt', prompt: 'x' })).toEqual({ kind: 'session' });
    });

    it('binds "When this turn finishes…" to that exact turn, and keeps the binding when read back', () => {
        const subject = { kind: 'session' as const, serverId: 'portable-home', sessionId: 'session-1' };
        const bound = buildTriggerDefinition({ when: { kind: 'turnEnds', subject, sourceTurnId: 'turn-7' }, enabled: true, sessionId: 'session-1' });
        expect(bound).toMatchObject({ kind: 'sessionLifecycle', policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' } });
        const saved = { kind: 'sessionLifecycle', subject, events: ['parentTurnCompleted'], policy: { kind: 'currentTurn', sourceTurnId: 'turn-7' } } as unknown as Parameters<typeof readTriggerWhen>[0];
        expect(readTriggerWhen(saved)).toEqual({ kind: 'turnEnds', subject, events: ['parentTurnCompleted'], sourceTurnId: 'turn-7' });
    });

    it('projects attentionKind filter options from the protocol schema and compiles/clears /attentionKind clauses', () => {
        expect(readSessionAttentionFilterOptions()).toEqual(['any', 'decision', 'approval', 'blocked']);
        expect(readSessionAttentionKindFilter(undefined)).toEqual({ kind: 'any' });

        const blocked = setSessionAttentionKindFilter(undefined, 'blocked');
        expect(blocked).toEqual({
            v: 1,
            all: [{ field: '/attentionKind', op: 'eq', value: 'blocked' }],
        });
        expect(readSessionAttentionKindFilter(blocked)).toEqual({ kind: 'kinds', kinds: ['blocked'] });

        // Both selected kinds share one /attentionKind clause and keep unrelated clauses.
        const withOther = {
            v: 1 as const,
            all: [
                { field: '/attentionKind', op: 'eq' as const, value: 'blocked' },
                { field: '/changedFiles', op: 'eq' as const, value: true },
            ],
        };
        expect(setSessionAttentionKindFilter(withOther, 'decision')).toEqual({
            v: 1,
            all: [
                { field: '/attentionKind', op: 'in', values: ['blocked', 'decision'] },
                { field: '/changedFiles', op: 'eq', value: true },
            ],
        });

        // Selecting 'any' clears /attentionKind and omits empty filters for 100% compatibility.
        expect(setSessionAttentionKindFilter(blocked, 'any')).toBeUndefined();
        expect(setSessionAttentionKindFilter(withOther, 'any')).toEqual({
            v: 1,
            all: [{ field: '/changedFiles', op: 'eq', value: true }],
        });

        // Round-trips through buildTriggerDefinition / readTriggerWhen.
        const built = buildTriggerDefinition({
            when: { kind: 'needsYou', filter: blocked },
            enabled: true,
            sessionId: null,
        });
        expect(built).toEqual({
            kind: 'sessionLifecycle',
            enabled: true,
            events: ['userActionRequired'],
            policy: { kind: 'everyMatch' },
            filter: blocked,
        });
    });

    it('requires an enabled level trigger to have an amount, including at Session creation', () => {
        for (const kind of ['contextNearLimit', 'costThresholdReached'] as const) {
            for (const build of [buildTriggerDefinition, buildInitialTriggerDefinition]) {
                expect(build({ when: { kind }, enabled: true, sessionId: 'session' })).toBeNull();
                expect(build({ when: createDefaultWhen(kind), enabled: true, sessionId: 'session' })).not.toBeNull();
            }
        }
        const when = readTriggerWhen({ kind: 'sessionLifecycle', events: ['userActionRequired'], policy: { kind: 'everyMatch' },
            filter: { v: 1, all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }] } });
        expect(when).toMatchObject({ filter: { all: [{ field: '/contextUsagePercent' }] } });
        if (!when) throw new Error('Expected a readable trigger');
        expect(buildTriggerDefinition({ when, enabled: true, sessionId: 'session' })).toBeNull();
    });

    it('starts a level trigger with a level and names it in the row', () => {
        expect(createDefaultWhen('contextNearLimit')).toEqual({ kind: 'contextNearLimit',
            filter: { v: 1, all: [{ field: '/contextUsagePercent', op: 'gte', value: 80 }] } });
        expect(createDefaultWhen('costThresholdReached')).toEqual({ kind: 'costThresholdReached',
            filter: { v: 1, all: [{ field: '/costUsd', op: 'gte', value: 5 }] } });
        const summary = (events: 'contextNearLimit' | 'costThresholdReached') => {
            const when = createDefaultWhen(events);
            if (!('filter' in when) || !when.filter) throw new Error('Expected a default level filter');
            return formatTriggerSummary({ kind: 'sessionLifecycle', events: [events], filter: when.filter });
        };
        expect(summary('contextNearLimit')).toBe(`${t('workflows.triggers.kind.contextNearLimit')} · 80%`);
        expect(summary('costThresholdReached')).toBe(`${t('workflows.triggers.kind.costThresholdReached')} · $5`);
    });

    it('offers emitted U2 events and keeps all seven saved event definitions editable', () => {
        const u2Kinds = [
            'contextNearLimit',
            'usageLimitOrAuthFailed',
            'sessionIdle',
            'costThresholdReached',
            'sessionPrUpdated',
            'turnTestsFailed',
            'planProposed',
        ] as const;

        expect(SESSION_TRIGGER_WHEN_KINDS.filter((kind) => u2Kinds.some((u2Kind) => u2Kind === kind))).toEqual(u2Kinds);

        for (const kind of u2Kinds) {
            const built = buildTriggerDefinition({
                when: createDefaultWhen(kind),
                enabled: true,
                sessionId: null,
            });
            const defaultWhen = createDefaultWhen(kind);
            expect(built).toEqual({
                kind: 'sessionLifecycle',
                enabled: true,
                events: [kind],
                policy: { kind: 'everyMatch' },
                ...('filter' in defaultWhen ? { filter: defaultWhen.filter } : {}),
            });
            const readBack = readTriggerWhen({
                kind: 'sessionLifecycle',
                events: [kind],
                policy: { kind: 'everyMatch' },
            });
            expect(readBack).toEqual({ kind });
        }

        const ctxFilter = setSessionNumericThresholdFilter(undefined, '/contextUsagePercent', 85);
        expect(ctxFilter).toEqual({
            v: 1,
            all: [{ field: '/contextUsagePercent', op: 'gte', value: 85 }],
        });
        expect(readSessionNumericThresholdFilter(ctxFilter, '/contextUsagePercent')).toBe(85);
        expect(setSessionNumericThresholdFilter(ctxFilter, '/contextUsagePercent', null)).toBeUndefined();

        const costFilter = setSessionNumericThresholdFilter(undefined, '/costUsd', 10);
        expect(costFilter).toEqual({
            v: 1,
            all: [{ field: '/costUsd', op: 'gte', value: 10 }],
        });
        expect(readSessionNumericThresholdFilter(costFilter, '/costUsd')).toBe(10);
    });
});
