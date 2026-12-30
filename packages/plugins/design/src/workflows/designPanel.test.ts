import { expect, it } from 'vitest';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES as workflowPromptBudget } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { materializeWorkflowStepInput } from '../../../../../apps/cli/src/daemon/workflows/input.js';
import { designPanelStartAction } from '../actions/designPanelActions.js';
import { createPricingHeroResult } from '../testkit/designResults.js';
import { normalizePluginWorkflowContributionV1 } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { inlineDesignCascade, retainDesignLockedStylesheet } from '../artifacts/designCode.js';
import { DESIGN_PANEL_IMPROVE_JUDGE_ID, DESIGN_PANEL_PREPARE_DRAFT_ID } from './designPanelResults.js';
import { DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PANEL_WORKFLOW } from './designPanel.js';

it('binds parallel candidates to different visual directions using the resolved slot and count', () => {
    const { definition } = normalizePluginWorkflowContributionV1(DESIGN_PANEL_WORKFLOW, DESIGN_PLUGIN_ID);
    const variants = definition.blocks.find(block => block.id === 'variants');
    if (variants?.kind !== 'loop') throw new Error('Expected the variants loop');
    expect(variants.repetition).toMatchObject({ execution: 'parallel' });
    const draft = variants.body.find(block => block.id === 'draft');
    if (draft?.kind !== 'step') throw new Error('Expected the draft step');
    expect(draft.input).toContainEqual({ kind: 'item', field: 'index' });
    expect(draft.input).toContainEqual({ kind: 'item', field: 'count' });
    expect(draft.document.text).toContain('Editorial Typographic');
    expect(draft.document.text).toContain('Atmospheric Glass');
});

it('preserves the selected drawing mode at the prompt boundary or refuses the whole request', async () => {
    const seed = createPricingHeroResult();
    const frame = seed.frames.f1!;
    const target = { ref: { serverId: 'home', artifactId: 'pricing' }, revision: { headerVersion: 1, bodyVersion: 1 },
        frames: [{ frameId: frame.frameId, frameRevision: frame.frameRevision }] };
    const resolution = DESIGN_PANEL_WORKFLOW.definition.blocks.find(block => block.id === 'variants');
    const draft = resolution?.kind === 'loop' ? resolution.body.find(block => block.id === 'draft') : undefined;
    if (draft?.kind !== 'step') throw new Error('Expected the draft step');
    type Inputs = Parameters<typeof materializeWorkflowStepInput>[0]['runtime']['inputs'];
    let inputs: Inputs | undefined;
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' },
        accountScope: { serverId: 'home', accountId: 'person' },
        signal: new AbortController().signal,
        services: { actions: { async execute(id: string, value: { inputs: Inputs }) {
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            inputs = value.inputs;
            return { kind: 'started' };
        } } },
    } as unknown as PluginAccountActionContext;
    const materialize = async (quotes: number) => {
        await designPanelStartAction.run({ brief: 'Explain the plans ' + '"'.repeat(quotes),
            mode: 'approaches', target, engines: ['agent:happier.agent.codex/codex'] }, context);
        return materializeWorkflowStepInput({
            document: { text: draft.document.text, references: draft.document.references ?? [], attachments: draft.document.attachments ?? [] },
            references: draft.input,
            runtime: {
                inputs: inputs!,
                item: { index: 0, position: 1, count: 1, value: null },
                resolveResult: async () => ({ work: JSON.parse(JSON.stringify(seed)) }),
                resolveWorkspace: async () => { throw new Error('Drawing unexpectedly opened a workspace'); },
            },
        });
    };
    let fits = 0;
    let refuses = workflowPromptBudget;
    while (refuses - fits > 1) {
        const size = Math.floor((fits + refuses) / 2);
        try {
            await materialize(size);
            fits = size;
        } catch (error) {
            expect(error).toMatchObject({ code: 'workflow_input_too_large' });
            refuses = size;
        }
    }
    const last = await materialize(fits);
    expect(last.values).toContainEqual(expect.objectContaining({ brief: 'Explain the plans ' + '"'.repeat(fits) }));
    expect(last.values.some(value => value === 'approaches'
        || (typeof value === 'object' && value !== null && 'mode' in value && value.mode === 'approaches'))).toBe(true);
    await expect(materialize(refuses)).rejects.toMatchObject({ code: 'workflow_input_too_large' });
});

it('retains the locked selector scope once and fits the complete Improve judgment', async () => {
    const seed = createPricingHeroResult();
    const frame = seed.frames.f1!;
    const element = { kind: 'element', namespace: 'html', tag: 'section', attributes: {}, styles: {} } as const;
    const ids = Array.from({ length: 64 }, (_, index) => `card-${index}`);
    const authorRules = ids.map((_, index) => `.wrap > .c${index} { padding: ${index + 1}px }`);
    const layerTree = {
        roots: ['wrap', 'elsewhere'],
        nodes: {
            ...Object.fromEntries(ids.map((id, index) => [id, {
                ...element, children: [], attributes: { class: `c${index}` },
            }])),
            wrap: { ...element, children: ids, attributes: { class: 'wrap', 'data-design-lock': 'full' } },
            elsewhere: { ...element, children: ['unlocked'], attributes: { class: 'wrap' } },
            unlocked: { ...element, children: [], attributes: { class: 'c0' } },
        },
    };
    const stylesheet = authorRules.join('\n') + '\n@media (max-width: 500px) { .c0 { color: red } }';
    const original = { ...frame, layerTree, stylesheet };
    const scoped = { ...original, stylesheet: retainDesignLockedStylesheet(original) };
    const protectedStyles = inlineDesignCascade(scoped);
    expect(protectedStyles.get('card-0')).toEqual({ padding: '1px' });
    expect(protectedStyles.get('card-63')).toEqual({ padding: '64px' });
    expect(protectedStyles.get('unlocked')).toEqual({});
    expect(scoped.stylesheet).toContain('@media (max-width: 500px)');
    expect(scoped.stylesheet.match(/="card-0"/gu)).toHaveLength(2);
    expect(retainDesignLockedStylesheet(scoped)).toEqual(scoped.stylesheet);

    const draft = { ...seed, frames: { ...seed.frames, f1: scoped } };
    const best = { ...seed, frames: { ...seed.frames, f1: original } };
    const { definition } = normalizePluginWorkflowContributionV1(DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PLUGIN_ID);
    const loop = definition.blocks.find(block => block.kind === 'loop');
    const judge = loop?.kind === 'loop' ? loop.body.find(block => block.id === DESIGN_PANEL_IMPROVE_JUDGE_ID) : undefined;
    if (judge?.kind !== 'step') throw new Error('Expected the Improve judge');
    const materialized = await materializeWorkflowStepInput({
        document: { text: judge.document.text, references: judge.document.references ?? [], attachments: judge.document.attachments ?? [] },
        references: judge.input,
        runtime: {
            inputs: { request: { brief: 'Explain the plans' } },
            resolveResult: async producer => {
                if (producer.blockId === 'improveBest') return { source: { frameId: 'f1' }, best: { scene: best } };
                if (producer.blockId === DESIGN_PANEL_PREPARE_DRAFT_ID) return { draft };
                return {};
            },
            resolveWorkspace: async () => { throw new Error('Judge unexpectedly opened a workspace'); },
        },
    });
    expect(materialized.values).toContainEqual(draft);
});
