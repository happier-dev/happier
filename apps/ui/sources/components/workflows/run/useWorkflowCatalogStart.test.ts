import { afterEach, describe, expect, it } from 'vitest';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { createPullRequestReviewWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { workflowBuiltinTranslations } from '@/text/translations/workflowBuiltinTranslations';

import { workflowBuiltinStepCopyId } from '../presentation/workflowBuiltinInputPresentation';
import { readWorkflowCatalogEntry } from './useWorkflowCatalogStart';

const catalog = getBuiltinWorkflowCatalogV1();
const steps = (definition: Parameters<typeof workflowDefinitionInvocationBlocksV1>[0]) =>
    walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition));

const namedSteps = (definition: Parameters<typeof steps>[0]) =>
    steps(definition).flatMap<Readonly<{ id: string; name?: string }>>(step => step.kind === 'parallel' ? [step, ...step.branches] : [step]);

describe('built-in Workflow catalog step names', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('opens the German review definition with translated branch and action names', async () => {
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        const builtin = catalog.find(entry => entry.id === 'builtin:review-and-converge')!;
        const definition = readWorkflowCatalogEntry(builtin).definition;

        expect(steps(definition).map(({ id, name }) => [id, name])).toEqual([
            ['review-composition', 'Die ausgewählten Prüfschritte ausführen'],
            ['review-steps', 'Die Änderungen prüfen'],
            ['review', 'Die Änderungen prüfen'],
            ['review-habit', 'Die Änderungen prüfen'],
        ]);
    });

    it('provides each catalog step with a name in every locale', () => {
        for (const [locale, translations] of Object.entries(workflowBuiltinTranslations)) {
            for (const builtin of catalog) {
                const copy: Readonly<Record<string, string>> = translations.previewSteps[builtin.id];
                const definitions = builtin.id === 'builtin:review-pull-request'
                    ? [builtin.definition, createPullRequestReviewWorkflowV1()]
                    : [builtin.definition];
                const missing = definitions.flatMap(namedSteps).filter(step => !copy[workflowBuiltinStepCopyId(builtin.id, step.id)]?.trim()).map(step => step.id);
                expect(missing, `${locale}: ${builtin.id}`).toEqual([]);
            }
        }
    });
});
