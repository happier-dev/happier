import { describe, expect, it, onTestFinished } from 'vitest';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import { resolveWorkflowConditionHeadline, resolveWorkflowConditionProse } from './workflowConditionPresentation';
import { formatWorkflowValueReference } from './workflowValuePresentation';

function builtinOpinionCondition(id: string) {
    const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === id)!.definition;
    const branch = findWorkflowBlock(definition, 'second-opinion-disagreed');
    if (branch?.kind !== 'if') throw new Error('Expected the second-opinion branch');
    const comparison = branch.when.kind === 'all'
        ? branch.when.conditions.find(condition => condition.kind === 'compare')
        : branch.when;
    if (comparison?.kind !== 'compare') throw new Error('Expected a verdict comparison');
    return { definition, authored: branch.when, comparison };
}

describe('second-opinion condition prose', () => {
    it.each([
        { language: 'en', phrases: ['agrees', "doesn't agree", 'disagrees', "doesn't disagree", 'is uncertain', "isn't uncertain"] },
        { language: 'de', phrases: ['stimmt zu', 'stimmt nicht zu', 'widerspricht', 'widerspricht nicht', 'ist unsicher', 'ist nicht unsicher'] },
    ] as const)('reads verdict comparisons with the same result token in $language', async ({ language, phrases }) => {
        const previousLanguage = getPreferredLanguage();
        onTestFinished(() => setPreferredLanguageFromSettings(previousLanguage));
        await preloadTranslationsForSettings(language);
        setPreferredLanguageFromSettings(language);

        for (const id of ['builtin:open-a-pull-request', 'builtin:keep-going']) {
            const { definition, authored, comparison } = builtinOpinionCondition(id);
            const source = formatWorkflowValueReference(definition, comparison.left);
            const headline = resolveWorkflowConditionHeadline(definition, comparison);
            expect.soft(headline.sentence).toBe(`${source} ${phrases[1]}`);
            expect(headline.references).toContainEqual(comparison.left);
            expect.soft(resolveWorkflowConditionProse(definition, authored).sentence).toContain(`${source} ${phrases[1]}`);
        }

        const { definition, comparison } = builtinOpinionCondition('builtin:open-a-pull-request');
        const source = formatWorkflowValueReference(definition, comparison.left);
        const cases = [
            ['eq', 'agree'], ['neq', 'agree'], ['eq', 'disagree'], ['neq', 'disagree'],
            ['eq', 'uncertain'], ['neq', 'uncertain'],
        ] as const;
        for (const [index, [operator, value]] of cases.entries()) {
            const condition = { ...comparison, operator, right: { kind: 'literal', value } } satisfies WorkflowCondition;
            expect.soft(resolveWorkflowConditionHeadline(definition, condition)).toEqual({
                sentence: `${source} ${phrases[index]}`, references: [comparison.left, condition.right],
            });
        }
    });

    it('keeps the ordinary comparison when a step declares a different verdict enum', () => {
        const { definition, comparison } = builtinOpinionCondition('builtin:open-a-pull-request');
        const draft = { blocks: definition.blocks.map(block => block.kind === 'step' && block.id === 'second-opinion'
            ? { ...block, result: { kind: 'json' as const, schema: { type: 'object' as const, properties: {
                verdict: { type: 'string' as const, enum: ['agree', 'reject', 'abstain'] },
            } } } }
            : block) };
        const source = formatWorkflowValueReference(draft, comparison.left);
        expect(resolveWorkflowConditionHeadline(draft, comparison)).toEqual({
            sentence: `${source} is not agree`, references: [comparison.left, comparison.right],
        });
    });
});
