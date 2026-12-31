import { describe, expect, it, onTestFinished } from 'vitest';

import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { workflowBuiltinTranslations } from '@/text/translations/workflowBuiltinTranslations';

import { formatWorkflowValueReference } from './workflowValuePresentation';
import { listWorkflowPersonInputs, localizeWorkflowBuiltinDefinition, resolveWorkflowInputTitle } from './workflowBuiltinInputPresentation';

describe('built-in workflow input presentation', () => {
    it('renders the collaboration copy from the built-in input declarations', () => {
        const panel = resolveBuiltinWorkflowDefinitionV1('plan-with-a-panel')!.definition;
        const opinions = resolveBuiltinWorkflowDefinitionV1('fresh-opinions')!.definition;
        expect(resolveWorkflowInputTitle(panel.inputs.find(input => input.name === 'engines')!)).toBe('Planners');
        expect(resolveWorkflowInputTitle(opinions.inputs.find(input => input.name === 'synthesis')!)).toBe('Summarize the answers');
    });

    it('reads the same German input title in the Pull Request editor reference and its launch form', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');

        const builtin = resolveBuiltinWorkflowDefinitionV1('open-a-pull-request')!;
        const definition = localizeWorkflowBuiltinDefinition('builtin:open-a-pull-request', builtin.definition);
        const title = definition.inputs.find(input => input.name === 'title')!;
        expect(resolveWorkflowInputTitle(title)).toBe('Titel des Pull-Requests');
        expect(formatWorkflowValueReference(definition, { kind: 'input', name: title.name }))
            .toContain('Titel des Pull-Requests');
    });

    it('names the built-in Review steps condition in German without adding an input to Start', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');

        const builtin = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!;
        const definition = localizeWorkflowBuiltinDefinition('builtin:review-and-converge', builtin.definition);
        const block = definition.blocks[0]!;
        if (block.kind !== 'if' || block.when.kind !== 'exists') throw new Error('Review composition condition required');

        expect(formatWorkflowValueReference(definition, block.when.value)).toContain('Schritte');
        expect(listWorkflowPersonInputs(definition.inputs).map(input => input.name)).not.toContain('steps');
        expect(resolveWorkflowInputTitle({
            name: 'steps', required: false, valueType: 'json', presentation: { title: 'Release checklist' },
        })).toBe('Release checklist');
    });

    it('names every step of the experiments starter in every language, also inside its rounds', async () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')!;
        const readNames = (shown: typeof definition) => new Map([...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(shown))]
            .flatMap(block => [block, ...(block.kind === 'parallel' ? block.branches : [])]).map(({ id, name }) => [id, name]));
        const ids = [...readNames(definition).keys()];
        expect(ids).toContain('visitor-reading-retry');
        for (const [language, { previewSteps }] of Object.entries(workflowBuiltinTranslations)) {
            const names: Readonly<Record<string, string>> = previewSteps['builtin:improve-through-experiments'];
            expect(ids.filter(id => !names[id]?.trim()), language).toEqual([]);
        }
        await preloadTranslationsForSettings('de');
        expect(readNames(localizeWorkflowBuiltinDefinition('builtin:improve-through-experiments', definition, 'de')))
            .toEqual(new Map(ids.map(id => [id, (workflowBuiltinTranslations.de.previewSteps['builtin:improve-through-experiments'] as Readonly<Record<string, string>>)[id]])));
    });

    it('shows an authored text input even when its name matches the JSON replay binding', () => {
        const inputs = [{ name: 'previousRoundContext', valueType: 'string' as const, required: false }];
        expect(listWorkflowPersonInputs(inputs)).toEqual(inputs);
    });

    it('never asks a person for an input the host binds, for any built-in', () => {
        const hostBound = ['triggerId', 'diffFingerprint', 'previousRoundContext'];
        for (const id of ['keep-going', 'review-and-converge', 'plan-with-a-panel', 'open-a-pull-request']) {
            const inputs = resolveBuiltinWorkflowDefinitionV1(id)!.definition.inputs;
            const asked = listWorkflowPersonInputs(inputs).map((input) => input.name);
            expect(asked.filter((name) => hostBound.includes(name)), id).toEqual([]);
            // Whatever Start needs a person for stays asked.
            expect(asked, id).toEqual(expect.arrayContaining(inputs
                .filter((input) => input.required && input.default === undefined && input.defaultFrom === undefined).map((input) => input.name)));
        }
        // A required input stays askable whatever its name: a form never hides what it needs to start.
        const required = [{ name: 'triggerId', valueType: 'string' as const, required: true }];
        expect(listWorkflowPersonInputs(required)).toEqual(required);
    });

    it('never offers a structured value it cannot present, unless Start needs it (FIN-DESIGN-ACCEPT-9 X2)', () => {
        const optional = { name: 'steps', valueType: 'json' as const, required: false };
        const requiredWithDefault = { name: 'reviewers', valueType: 'json' as const, required: true, default: [] };
        const requiredWithoutDefault = { name: 'reviewers', valueType: 'json' as const, required: true };
        const presented = { name: 'reviewSession', valueType: 'json' as const, required: false, inputType: { hostType: 'session' as const } };
        const titled = { name: 'targets', valueType: 'json' as const, required: false, presentation: { title: 'Targets' } };
        expect(listWorkflowPersonInputs([optional, requiredWithDefault])).toEqual([]);
        expect(listWorkflowPersonInputs([requiredWithoutDefault, presented, titled])).toEqual([requiredWithoutDefault, presented, titled]);
        // Review changes asks for its Reviewers (required, no default) and leaves its Steps to Agents and saved definitions.
        const review = listWorkflowPersonInputs(resolveBuiltinWorkflowDefinitionV1('review-and-converge')!.definition.inputs).map((input) => input.name);
        expect(review).toContain('reviewers');
        expect(review).not.toContain('steps');
    });
});
