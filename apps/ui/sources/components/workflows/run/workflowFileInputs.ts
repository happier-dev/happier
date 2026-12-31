import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

const ROOT = '$root';

/** One edition of one file. */
export const workflowRunFileKey = (artifactId: string, bodyVersion: number) => JSON.stringify([artifactId, bodyVersion]);

/** The Run's own inputs one file read takes its edition from, also through the Workflows it calls. */
export function readWorkflowFileInputNames(
    definition: WorkflowDefinitionV1,
    children: Readonly<Record<string, WorkflowDefinitionV1>> | undefined,
    read: Readonly<{ sourceKey: string; blockId: string }>,
): readonly string[] {
    const sources = [[ROOT, definition] as const, ...Object.entries(children ?? {})]
        .map(([key, source]) => ({ key, blocks: walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(source)) }));
    const upToRun = (sourceKey: string, names: readonly string[]): readonly string[] => names.length === 0 || sourceKey === ROOT ? names
        : sources.flatMap(({ key, blocks }) => blocks.flatMap(block => {
            if (block.kind !== 'workflow' || block.workflowRef !== sourceKey) return [];
            return upToRun(key, names.flatMap(name => inputNames(block.input[name])));
        }));
    const block = sources.find(({ key }) => key === read.sourceKey)?.blocks.find(candidate => candidate.id === read.blockId);
    return block?.kind === 'action' ? [...new Set(upToRun(read.sourceKey, [...inputNames(block.input.artifactId), ...inputNames(block.input.revision)]))] : [];
}

const inputNames = (value: Readonly<{ kind: string; name?: unknown }> | undefined): string[] =>
    value?.kind === 'input' && typeof value.name === 'string' ? [value.name] : [];
