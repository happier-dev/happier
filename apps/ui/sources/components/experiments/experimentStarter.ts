import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { getBuiltinWorkflowCatalogV1, type BuiltinWorkflowCatalogEntryV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { localizeWorkflowBuiltinDefinition } from '@/components/workflows/presentation/workflowBuiltinInputPresentation';

export function findExperimentStarter(): BuiltinWorkflowCatalogEntryV1 | undefined {
    return getBuiltinWorkflowCatalogV1().find((entry) => entry.id === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN);
}

function writeProgram({ inputs, blocks, alwaysAtEnd, onRunFailure }: WorkflowDefinitionV1): string {
    // JSON first: a draft can hold fields that are undefined.
    return createCanonicalJsonSigningInput(JSON.parse(JSON.stringify({ inputs, blocks, alwaysAtEnd: alwaysAtEnd ?? null, onRunFailure: onRunFailure ?? null })));
}

/**
 * Whether this step is a question the experiment asks in its own words: as a bare result it would ask for an ID or a code.
 */
export function isExperimentQuestion(definition: Pick<WorkflowDefinitionV1, 'starterOrigin'> | null | undefined, blockId: string | undefined): boolean {
    return definition?.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN
        && (blockId === 'ask-me' || blockId === 'visitor-answer' || blockId === 'visitor-answer-next');
}

/**
 * Whether this is the experiments starter as it ships. A copy keeps the starter's origin after its steps or inputs were
 * changed; the experiment window knows nothing of those, so only the unchanged starter opens it.
 */
export function isUnchangedExperimentStarter(definition: WorkflowDefinitionV1 | undefined): boolean {
    if (definition?.starterOrigin !== IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) return false;
    const starter = findExperimentStarter();
    if (starter === undefined) return false;
    const program = writeProgram(definition);
    return program === writeProgram(starter.definition) || program === writeProgram(localizeWorkflowBuiltinDefinition(starter.id, starter.definition));
}
