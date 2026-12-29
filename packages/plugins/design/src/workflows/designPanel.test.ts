import { expect, it } from 'vitest';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES as workflowPromptBudget } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { materializeWorkflowStepInput } from '../../../../../apps/cli/src/daemon/workflows/input.js';
import { designPanelStartAction } from '../actions/designPanelActions.js';
import { createPricingHeroResult } from '../testkit/designResults.js';
import { normalizePluginWorkflowContributionV1 } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_PANEL_WORKFLOW } from './designPanel.js';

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
