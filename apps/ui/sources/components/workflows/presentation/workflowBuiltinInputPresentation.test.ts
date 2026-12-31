import { describe, expect, it, onTestFinished } from 'vitest';

import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { renderHook } from '@/dev/testkit';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import type { SupportedLanguage } from '@/text/_all';
import { workflowBuiltinTranslations } from '@/text/translations/workflowBuiltinTranslations';

import { resolveWorkflowRunReport } from '../run/workflowRunReport';
import { formatWorkflowRoundLimit } from './workflowContainerSentences';
import { readWorkflowResultRows } from './workflowResultReading';
import { formatWorkflowValueReference } from './workflowValuePresentation';
import { listWorkflowPersonInputs, localizeWorkflowBuiltinDefinition, resolveWorkflowInputTitle, workflowBuiltinStepCopyId } from './workflowBuiltinInputPresentation';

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
        const builtinId = 'builtin:improve-through-experiments';
        const ids = [...readNames(definition).keys()];
        const copyKey = (id: string) => workflowBuiltinStepCopyId(builtinId, id);
        expect(ids).toContain('visitor-reading-retry');
        for (const [language, { previewSteps }] of Object.entries(workflowBuiltinTranslations)) {
            const names: Readonly<Record<string, string>> = previewSteps['builtin:improve-through-experiments'];
            expect(ids.filter(id => !names[copyKey(id)]?.trim()), language).toEqual([]);
        }
        await preloadTranslationsForSettings('de');
        const german: Readonly<Record<string, string>> = workflowBuiltinTranslations.de.previewSteps[builtinId];
        expect(readNames(localizeWorkflowBuiltinDefinition(builtinId, definition, 'de')))
            .toEqual(new Map(ids.map(id => [id, german[copyKey(id)]])));
    });

    it('names the steps of a starter an Agent handed over in German too, and leaves alone what was changed in it', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        const { definition } = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')!;
        const own = JSON.parse(JSON.stringify(definition)) as typeof definition;
        const find = (shown: typeof definition, id: string) => [...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(shown))].find(block => block.id === id)!;
        Object.assign(find(own, 'visitor-pr'), { name: 'Show it to Anna' });
        const wait = find(own, 'visitor-answer-next');
        if (wait.kind !== 'wait') throw new Error('Wait required');
        wait.document.text = 'Ask Anna first.';
        const { useWorkflowRunShownDefinition } = await import('./useWorkflowReferenceDefinition');
        const { getCurrent } = await renderHook(() => useWorkflowRunShownDefinition(own, null));
        const names: Readonly<Record<string, string>> = workflowBuiltinTranslations.de.previewSteps['builtin:improve-through-experiments'];
        expect(find(getCurrent()!, 'visitor-answer').name).toBe(names['visitor-answer']);
        expect(names['visitor-answer']).not.toBe(find(definition, 'visitor-answer').name);
        expect(find(getCurrent()!, 'visitor-pr').name).toBe('Show it to Anna');
        expect(find(getCurrent()!, 'visitor-answer-next')).toMatchObject({ name: names['visitor-answer-next'], document: { text: 'Ask Anna first.' }, choices: wait.choices });
        const { starterOrigin: _, ...foreign } = own;
        expect((await renderHook(() => useWorkflowRunShownDefinition(foreign, null))).getCurrent()).toBe(foreign);
    });

    it('says what the experiments starter waits for in every language', async () => {
        const id = 'builtin:improve-through-experiments' as const;
        const { definition } = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')!;
        const readWaits = (shown: typeof definition) => [...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(shown))]
            .flatMap(block => block.kind === 'wait' ? [[block.id, block.document.text, ...(block.choices ?? []).map(({ label }) => label)]] : []);
        const admitted = readWaits(definition);
        expect(admitted.length).toBeGreaterThan(3);
        for (const table of Object.keys(workflowBuiltinTranslations)) {
            const language = table.replace(/^zh(?=H)/u, 'zh-') as SupportedLanguage;
            await preloadTranslationsForSettings(language);
            const shown = readWaits(localizeWorkflowBuiltinDefinition(id, definition, language));
            if (language === 'en') expect(shown).toEqual(admitted);
            else shown.forEach((words, index) => words.slice(1).forEach((word, at) => expect(word, `${language} ${words[0]}`).not.toBe(admitted[index]![at + 1])));
        }
    });

    it('reads what the experiments starter gives back in German, and keeps the stored value', async () => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslationsForSettings('de');
        setPreferredLanguageFromSettings('de');
        const { definition } = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')!;
        const result = { mode: 'keep_trying', outcome: { kind: 'exhausted', rounds: 3 }, confirmationCommand: 'node measure.mjs', continuationRevision: 'c'.repeat(40) };
        const report = resolveWorkflowRunReport({ definition, result, catalogRef: 'builtin:improve-through-experiments' })!;
        expect(report.value).toEqual(result);
        const titles = Object.fromEntries(Object.entries(report.contract?.kind === 'json' ? report.contract.schema.properties ?? {} : {}).map(([name, { title }]) => [name, title]));
        expect(readWorkflowResultRows(report.shown!, titles)?.map(({ label, text }) => [label, text])).toEqual([
            ['Art', 'Weiter versuchen'], ['Wie es endete', 'Rundenlimit erreicht · 3 Runden'],
            ['Noch einmal gemessen mit', 'node measure.mjs'], ['Behaltener Commit', 'c'.repeat(40)],
        ]);
        // Nothing kept is what the end already says, not a field with a word of the machine.
        const nothing = resolveWorkflowRunReport({ definition, result: { mode: 'keep_trying', keptVersion: { status: 'none' } }, catalogRef: 'builtin:improve-through-experiments' })!;
        expect(readWorkflowResultRows(nothing.shown!, titles)?.map(({ label, text }) => [label, text])).toEqual([['Art', 'Weiter versuchen']]);
        // An ordinary Workflow keeps the names of its own fields.
        expect(resolveWorkflowRunReport({ definition, result, catalogRef: null })).toEqual({ value: result, contract: undefined });
    });

    it('says no number of rounds where nothing limits them', () => {
        const { definition } = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')!;
        const limits = [...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))].flatMap(block => block.kind === 'loop' && block.repetition.kind === 'until'
            ? [formatWorkflowRoundLimit(definition, block.repetition.maxIterations)] : []);
        expect(limits).toContain(null);
        expect(limits.filter(limit => limit?.includes('9007') || limit?.includes('9,007'))).toEqual([]);
        expect(formatWorkflowRoundLimit(definition, 4)).toContain('4');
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
