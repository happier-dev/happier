import { afterEach, describe, expect, it } from 'vitest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t, tLoose } from '@/text';
import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { localizeWorkflowStarterSteps } from '@/sync/domains/workflows/localizeWorkflowStarterSteps';

describe('localizeWorkflowStarterSteps', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('serves the Overview action, starter heading and first step in each other supported language', async () => {
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'ask-once')!;
        const firstWords = () => {
            const overview = t('projects.pages.overview');
            return [
                overview,
                t('projects.dashboard.actions', { name: overview }),
                tLoose(starter.titleKey),
                tLoose(starter.descriptionKey),
                localizeWorkflowStarterSteps(starter.definition).blocks[0]?.name,
            ];
        };
        const english = firstWords();
        for (const language of SUPPORTED_LANGUAGE_CODES.filter(code => code !== 'en')) {
            await preloadTranslationsForSettings(language);
            setPreferredLanguageFromSettings(language);
            firstWords().forEach((words, index) => {
                expect(words, language).toBeTruthy();
                expect(words, language).not.toEqual(english[index]);
            });
        }
    });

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
