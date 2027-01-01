import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { serializeActionSpec } from '@happier-dev/protocol/actions/actionCatalog';
import { isWorkflowRunReadingActionIdV1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { createDailyHealthDigestWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { findWorkflowActionSpec, listWorkflowStepActionSpecs, projectWorkflowHostActionSpecs } from './workflowActionCatalog';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { createPluginLocalizedTextResolver, createPluginUiTranslationRuntime } from '@/sync/domains/plugins/ui/i18n';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

describe('workflow executing-machine Action catalog', () => {
    it('offers only the public secret-request fields when editing a Workflow Action', () => {
        const step = findWorkflowActionSpec(SECRET_REQUEST_ACTION_ID_V1, [], { authored: true });
        expect(step).not.toBeNull();
        expect(resolveEffectiveActionInputFields(step!, {}).map(field => field.path)).toEqual(['purpose', 'delivery.variable']);
    });

    it('reads the saved Discussion collection field without Machine discovery', () => {
        const actionId = 'workflow.discussion.round.project';
        const discovery = listWorkflowStepActionSpecs(null, null, undefined, []);
        expect(findWorkflowActionSpec(actionId, discovery)).toBeNull();
        expect(findWorkflowActionSpec(actionId, discovery, { authored: true })?.inputHints?.fields)
            .toEqual(expect.arrayContaining([expect.objectContaining({ path: 'collections', widget: 'json', required: true })]));
        expect(findWorkflowActionSpec('example.tools/actions/missing', discovery, { authored: true })).toBeNull();
    });

    it('offers bundled Actions from the daemon producer local-id shape', () => {
        // READY206 projection, produced by registry/projection/v2.ts buildActionsById:
        // the record key is qualified; the declaration id stays local (including slashes).
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: {
            'happier.channels/binding/list-v1': {
                id: 'binding/list-v1', pluginId: 'happier.channels', occurrenceId: 'channels-runtime',
                title: 'List conversation bindings', scopes: ['global'], surfaces: ['agent'],
                execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
            },
        } });
        expect(listWorkflowStepActionSpecs(projection).find(spec => spec.id === 'happier.channels/actions/binding/list-v1'))
            .toMatchObject({ title: 'List conversation bindings', plugin: { id: 'happier.channels' } });
    });
    it('offers every Daily health digest Action while excluding Run composition controls', () => {
        const specs = listWorkflowStepActionSpecs();
        walkWorkflowBlocks(createDailyHealthDigestWorkflowV1().blocks).forEach(block => {
            if (block.kind !== 'action') return;
            expect(specs.find(spec => spec.id === block.actionId), block.actionId).toBeDefined();
        });
        const summary = specs.find(spec => spec.id === 'workflow.run.summaries');
        expect(summary?.inputHints?.fields.some(field => field.path === 'automationIds')).toBe(true);
        expect(specs.some(spec => spec.id === 'workflow.run.start')).toBe(false);
        expect(specs.some(spec => spec.id === 'workflow.run.cancel')).toBe(false);
    });
    it('retains a typed unavailable host Action beside healthy choices when its schema contains an undefined node', () => {
        const healthy = getActionSpec('review.start');
        // Malformed declaration boundary: reproduces the live undefined _zod child.
        const inputSchema = z.object({ value: undefined });
        const broken = { ...getActionSpec('teams.archive'), inputSchema,
            get inputHints() { zodSchemaToJsonSchemaObject(inputSchema); return undefined; } };
        // Console is the diagnostic boundary; the real lazy schema/projector still throws.
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const result = projectWorkflowHostActionSpecs([healthy, broken, getActionSpec('notifications.notify_me')]);
            expect(result.map(spec => spec.id)).toEqual([healthy.id, broken.id, 'notifications.notify_me']);
            expect(result[1]).toMatchObject({ projectionError: 'action_schema_unrepresentable' });
            expect(result[1]?.inputHints).toBeUndefined();
            expect(warning).not.toHaveBeenCalled();
        } finally { warning.mockRestore(); }
    });

    it('retains a typed unavailable contributed Action beside healthy host and plugin choices', () => {
        const action = { id: 'healthy', pluginId: 'example.tools', occurrenceId: 'occurrence-a',
            title: 'Healthy', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true };
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: {
            'example.tools/healthy': action, 'example.tools/broken': { ...action, id: 'broken' },
        } });
        const inputSchema = z.lazy(() => { throw new Error('Malformed declaration schema'); });
        Object.defineProperty(projection.actionsById['example.tools/broken'], 'inputHints', {
            get() { zodSchemaToJsonSchemaObject(inputSchema); return undefined; },
        });
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const result = listWorkflowStepActionSpecs(projection);
            expect(result.some(spec => spec.id === 'review.start')).toBe(true);
            expect(result.some(spec => spec.id === 'example.tools/actions/healthy')).toBe(true);
            expect(result.find(spec => spec.id === 'example.tools/actions/broken'))
                .toMatchObject({ projectionError: 'action_schema_unrepresentable', title: 'Healthy' });
            expect(warning).not.toHaveBeenCalled();
        } finally { warning.mockRestore(); }
    });
    it('resolves contributed Action titles and form prompts through the demanded locale Resources', async () => {
        const pluginId = 'example.tools';
        const presentation: PluginUiProjectionModel = { ...EMPTY_PLUGIN_UI_PROJECTION, translationsByPluginId: {
            [pluginId]: { id: `translations:${pluginId}`, pluginId, contributionKind: 'translations', locales: ['en', 'fr'],
                resourceIdsByLocale: { en: 'copy-en', fr: 'copy-fr' } },
        } };
        const runtime = createPluginUiTranslationRuntime({ projection: presentation, readResourceBytes: async (_projection, _plugin, resourceId) => (
            new TextEncoder().encode(JSON.stringify(resourceId === 'copy-fr'
                ? { title: 'Résumer', prompt: 'Quel sujet ?' } : { title: 'Summarize', prompt: 'Which topic?' }))
        ) });
        await runtime.demand(pluginId, 'fr');
        const action = { id: 'summarize', pluginId, occurrenceId: 'occurrence-a',
            title: { key: 'title', fallback: 'Summarize' }, scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true,
            inputHints: { fields: [{ path: 'topic', title: 'Topic', prompt: { key: 'prompt', fallback: 'Which topic?' }, widget: 'text' }] } };
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: { [`${action.pluginId}/${action.id}`]: action } });
        const specs = listWorkflowStepActionSpecs(projection, presentation,
            createPluginLocalizedTextResolver({ projection: presentation, runtime, locale: 'fr' }));
        expect(specs.find(spec => spec.id === `${pluginId}/actions/summarize`)).toMatchObject({
            title: 'Résumer', inputHints: { fields: [{ prompt: 'Quel sujet ?' }] },
        });
        runtime.dispose();
    });

    it('carries the shared trigger-list union fields into Action steps, where any one selector is enough', () => {
        const step = listWorkflowStepActionSpecs().find(spec => spec.id === 'workflow.trigger.list');
        expect(step).toBeDefined();
        const input = { workflow: 'builtin:keep-going' };
        const fields = resolveEffectiveActionInputFields(step!, input);
        expect(fields.find(field => field.path === 'workflow'))
            .toMatchObject({ required: false, optionsSourceId: 'workflows.references.available' });
        const candidate = Object.fromEntries(fields.flatMap(field => field.path in input
            ? [[field.path, input[field.path as keyof typeof input]]] : []));
        expect(getActionSpec('workflow.trigger.list').inputSchema.parse(candidate)).toEqual(input);
        expect(resolveEffectiveActionInputFields(step!, { scope: 'account_all' })
            .find(field => field.path === 'workflow')?.required).toBe(false);
    });
    it('localizes declared host setup prompts and titles without rewriting plugin-authored ones', async () => {
        const previousLanguage = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        try {
            const action = { id: 'select', pluginId: 'example.tools', occurrenceId: 'occurrence-a',
                title: 'Select', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
                dangerLevel: 'safe', available: true,
                inputHints: { fields: [{ path: 'project', title: 'Plugin project', prompt: 'Which project?', widget: 'text' }] } };
            const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: { [`${action.pluginId}/${action.id}`]: action } });
            const specs = listWorkflowStepActionSpecs(projection);
            expect(specs.find(spec => spec.id === 'projects.context.update')?.inputHints?.fields.find(field => field.path === 'target'))
                .toMatchObject({ title: 'Projet', prompt: t('widgetAdd.prompts.project') });
            expect(specs.find(spec => spec.id === 'example.tools/actions/select')?.inputHints?.fields[0])
                .toMatchObject({ title: 'Plugin project', prompt: 'Which project?' });
        } finally {
            setPreferredLanguageFromSettings(previousLanguage);
        }
    });
    it('offers host Actions by their execution-placement metadata, excluding client UI and composition controls', () => {
        const specs = listWorkflowStepActionSpecs();
        const eligible = listActionSpecs().filter((spec) => spec.id === REVIEW_SETTLE_ROUND_ACTION_ID_V1
            || spec.id === WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1
            || spec.surfaces.agent && spec.executionPlacement !== 'client'
            && (!spec.id.startsWith('workflow.run.') || isWorkflowRunReadingActionIdV1(spec.id)));
        expect(specs.map((spec) => spec.id).sort()).toEqual(eligible.map((spec) => spec.id).sort());
        expect(specs.slice(0, 2).map(spec => spec.id)).toEqual(['notifications.notify_me', 'review.start']);
        expect(specs.some((spec) => spec.id === 'notifications.notify_me')).toBe(true);
        expect(specs.some((spec) => spec.id === 'session.terminals.open')).toBe(false);
        expect(specs.find((spec) => spec.id === 'artifact.create')?.title).toBe('Create a document');
        expect(specs.find((spec) => spec.id === 'session.role.set')?.title).toBe('Set a Session’s role');
        expect(specs.filter((spec) => spec.title === 'Action').map((spec) => spec.id),
            'Every offered Action needs a human catalog title').toEqual([]);
    });

    it('includes daemon plugin Actions with canonical qualified ids and excludes unavailable/client-only Actions', () => {
        const action = { id: 'summarize', pluginId: 'example.tools', occurrenceId: 'occurrence-a',
            title: 'Summarize', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true,
            inputHints: { fields: [{ path: 'topic', title: 'Topic', widget: 'text', required: true }] } };
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, actionsById: {
            'example.tools/summarize': action,
            'example.tools/missing': { ...action, id: 'missing', available: false },
            'example.tools/ui-only': { ...action, id: 'ui-only', surfaces: ['ui'] },
            'example.tools/client-only': { ...action, id: 'client-only',
                execution: { target: 'client', client: { artifactId: 'client', exportName: 'activate' }, platforms: ['web'] } },
        } });
        const specs = listWorkflowStepActionSpecs(projection);
        expect(specs.find((spec) => spec.id === 'example.tools/actions/summarize')).toMatchObject({
            title: 'Summarize', plugin: { id: 'example.tools' }, inputHints: { fields: [{ path: 'topic', required: true }] },
        });
        expect(specs.some((spec) => ['example.tools/actions/missing', 'example.tools/actions/ui-only',
            'example.tools/actions/client-only'].includes(spec.id))).toBe(false);
        expect(specs.some((spec) => spec.id === 'review.start')).toBe(true);
        expect(specs.filter(spec => spec.id.startsWith('workflow.run.')).map(spec => spec.id)).toEqual(['workflow.run.list', 'workflow.run.summaries']);
    });
    it('describes an Action with the line written for people, not the text agents receive', () => {
        const spec = getActionSpec('session.handoff');
        const [offered] = projectWorkflowHostActionSpecs([spec], new Set([spec.id]));
        expect(offered?.description).toBe(t('actionPresentation.descriptions.session_handoff'));
        expect(offered?.description).not.toBe(spec.description);
    });

    it('leaves an Action without a line for people undescribed', () => {
        const spec = getActionSpec('session.title.set');
        expect(projectWorkflowHostActionSpecs([spec], new Set([spec.id]))[0]?.description).toBeUndefined();
    });

    it('offers before and after an Action from the host catalog\'s own eligibility when no discovery is mounted', () => {
        const hookable = (id: string) => { const spec = getActionSpec(id as Parameters<typeof getActionSpec>[0]);
            return spec.sideEffectClass !== 'none' && spec.sideEffectClass !== 'read'; };
        const before = listWorkflowStepActionSpecs(null, null, undefined, undefined, 'before');
        const after = listWorkflowStepActionSpecs(null, null, undefined, undefined, 'after');
        expect(before.length).toBeGreaterThan(0);
        expect(before.every(spec => hookable(spec.id))).toBe(true);
        expect(listActionSpecs().filter(spec => spec.sideEffectClass === 'read').some(spec => before.some(entry => entry.id === spec.id))).toBe(false);
        // Completion changes when After runs, not which hookable Actions can be authored (PROGRAM R25).
        expect(after.map(spec => spec.id)).toEqual(before.map(spec => spec.id));
    });
    it('names each before/after Action\'s declared primary operand and no kind for an Action without one', () => {
        const before = listWorkflowStepActionSpecs(null, null, undefined, undefined, 'before');
        // B1 e414f7ee433: session.stop is about a Session, machines.services.control about a Machine.
        expect(before.find(spec => spec.id === 'session.stop')?.operand).toEqual({ kind: { kind: 'session' } });
        expect(before.find(spec => spec.id === 'machines.services.control')?.operand).toEqual({ kind: { kind: 'machine' } });
        const undeclared = before.filter(spec => serializeActionSpec(getActionSpec(spec.id as Parameters<typeof getActionSpec>[0]), { includeOutputSchema: false }).automation?.primarySubject === undefined);
        expect(undeclared.length).toBeGreaterThan(0);
        expect(undeclared.every(spec => spec.operand === undefined)).toBe(true);
    });

    it('skips unopened form projection for picker listings and hydrates one form on demand via findWorkflowActionSpec, preserving malformed refusal', () => {
        const hostBase = getActionSpec('review.start');
        let hostHintReads = 0;
        const instrumentedHost = {
            ...hostBase,
            get inputHints() {
                hostHintReads += 1;
                return hostBase.inputHints;
            },
        };
        const brokenSchema = z.object({ value: undefined });
        const brokenHost = {
            ...getActionSpec('teams.archive'),
            inputSchema: brokenSchema,
            get inputHints() {
                zodSchemaToJsonSchemaObject(brokenSchema);
                return undefined;
            },
        };

        // Presentation-only host projection must not evaluate inputHints/schema projection eagerly.
        const presentationHost = projectWorkflowHostActionSpecs(
            [instrumentedHost, brokenHost],
            new Set([instrumentedHost.id, brokenHost.id]),
            'workflowStep',
            undefined,
            { includeForms: false },
        );
        expect(presentationHost.map((spec) => spec.id)).toEqual([instrumentedHost.id, brokenHost.id]);
        expect(hostHintReads).toBe(0);

        // Trigger offerability without discovery must also omit unused inputHints when reading automation metadata.
        const triggerHost = projectWorkflowHostActionSpecs(
            [instrumentedHost],
            undefined,
            'before',
            undefined,
            { includeForms: false },
        );
        expect(triggerHost.map((spec) => spec.id)).toEqual([instrumentedHost.id]);
        expect(hostHintReads).toBe(0);

        // Contributed plugin actions must also avoid touching lazy inputHints until one Action is opened.
        let healthyPluginHintReads = 0;
        let brokenPluginHintReads = 0;
        const actionBase = {
            id: 'healthy', pluginId: 'example.tools', occurrenceId: 'occurrence-a',
            title: 'Healthy', scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' },
            dangerLevel: 'safe', available: true,
        };
        const projection = PluginProjectionV2Schema.parse({
            v: 2, generation: 1, familiesById: {},
            actionsById: {
                'example.tools/healthy': actionBase,
                'example.tools/broken': { ...actionBase, id: 'broken', title: 'Broken' },
            },
        });
        Object.defineProperty(projection.actionsById['example.tools/healthy'], 'inputHints', {
            configurable: true,
            get() {
                healthyPluginHintReads += 1;
                return { fields: [{ path: 'topic', title: 'Topic', widget: 'text', required: true }] };
            },
        });
        const brokenPluginSchema = z.lazy(() => { throw new Error('Malformed plugin schema'); });
        Object.defineProperty(projection.actionsById['example.tools/broken'], 'inputHints', {
            configurable: true,
            get() {
                brokenPluginHintReads += 1;
                zodSchemaToJsonSchemaObject(brokenPluginSchema);
                return undefined;
            },
        });

        const pickerCatalog = listWorkflowStepActionSpecs(
            projection,
            null,
            undefined,
            undefined,
            'workflowStep',
            { includeForms: false },
        );
        expect(pickerCatalog.some((spec) => spec.id === 'example.tools/actions/healthy')).toBe(true);
        expect(pickerCatalog.some((spec) => spec.id === 'example.tools/actions/broken')).toBe(true);
        expect(healthyPluginHintReads).toBe(0);
        expect(brokenPluginHintReads).toBe(0);

        // Opening one healthy plugin action hydrates only that action's form.
        const hydratedHealthy = findWorkflowActionSpec('example.tools/actions/healthy', pickerCatalog);
        expect(hydratedHealthy?.inputHints?.fields).toEqual(
            expect.arrayContaining([expect.objectContaining({ path: 'topic', required: true })]),
        );
        expect(healthyPluginHintReads).toBe(1);
        expect(brokenPluginHintReads).toBe(0);

        // Acting on a malformed plugin action still surfaces its typed projectionError.
        const hydratedBroken = findWorkflowActionSpec('example.tools/actions/broken', pickerCatalog);
        expect(hydratedBroken).toMatchObject({
            id: 'example.tools/actions/broken',
            title: 'Broken',
            projectionError: 'action_schema_unrepresentable',
        });
        expect(hydratedBroken?.inputHints).toBeUndefined();
        expect(brokenPluginHintReads).toBe(1);

        // Acting on a malformed host action through findWorkflowActionSpec also surfaces its projectionError.
        const hydratedBrokenHost = findWorkflowActionSpec(brokenHost.id, presentationHost);
        expect(hydratedBrokenHost).toMatchObject({
            id: brokenHost.id,
            projectionError: 'action_schema_unrepresentable',
        });

        // Passing selected without discovery for trigger purposes still preserves automation and operand metadata.
        const selectedTriggerHost = projectWorkflowHostActionSpecs(
            [getActionSpec('session.stop')],
            new Set(['session.stop']),
            'before',
            undefined,
            { includeForms: false },
        );
        expect(selectedTriggerHost).toHaveLength(1);
        expect(selectedTriggerHost[0]?.automation?.before).toBe(true);
        expect(selectedTriggerHost[0]?.operand).toEqual({ kind: { kind: 'session' } });
    });
});
