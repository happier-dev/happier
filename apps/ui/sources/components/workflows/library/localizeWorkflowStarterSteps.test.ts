import { afterEach, describe, expect, it } from 'vitest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { localizeWorkflowStarterSteps } from './localizeWorkflowStarterSteps';

describe('localizeWorkflowStarterSteps', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('draws every step of every example in the App language', async () => {
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        const english = WORKFLOW_STARTER_EXAMPLES_V1.flatMap(example => {
            const authored = new Map(projectWorkflowFlow(example.definition).nodes.map(node => [node.nodeId, node.label]));
            return projectWorkflowFlow(localizeWorkflowStarterSteps(example.definition)).nodes
                .filter(node => example.definition.blocks.length > 0 && node.label === authored.get(node.nodeId))
                .map(node => `${example.key}: ${node.label}`);
        });
        // Conditions and lanes the App already words itself read the same in both projections.
        expect(english.filter(line => / (the|this|and|is|a|if|check|read|review) /iu.test(line))).toEqual([]);
    });
});
