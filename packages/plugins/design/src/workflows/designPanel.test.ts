import { expect, it } from 'vitest';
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
