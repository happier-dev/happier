import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { getTranslationValue } from '@/text';

const CHECK_RESULT = 'Check the result: ';

function readStepName(names: Readonly<Record<string, unknown>>, name: string): string {
    const own = Object.hasOwn(names, name) ? names[name] : undefined;
    if (typeof own === 'string') return own;
    const pattern = names[`${CHECK_RESULT}{step}`];
    return name.startsWith(CHECK_RESULT) && typeof pattern === 'string'
        ? pattern.replace('{step}', () => readStepName(names, name.slice(CHECK_RESULT.length))) : name;
}

/**
 * An example as its card draws it, with step names in the App's language. The Workflow made from it keeps the
 * authored names: they are stored, and Agents read them.
 */
export function localizeWorkflowStarterSteps(definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
    const names = getTranslationValue('workflowStarterSteps');
    if (typeof names !== 'object' || names === null) return definition;
    const visit = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(visit);
        if (typeof value !== 'object' || value === null) return value;
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
            key === 'name' && typeof entry === 'string' ? readStepName(names as Readonly<Record<string, unknown>>, entry) : visit(entry)]));
    };
    // Only names change, so the drawn copy keeps the definition's shape.
    return { ...definition, ...visit({ blocks: definition.blocks, onRunFailure: definition.onRunFailure, alwaysAtEnd: definition.alwaysAtEnd }) as
        Pick<WorkflowDefinitionV1, 'blocks' | 'onRunFailure' | 'alwaysAtEnd'> };
}
