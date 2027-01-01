import { resolveWorkflowDefinitionRefV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkflowResolvedRepositoryDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import type { WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';

/** A called Workflow that is missing, private or broken. A failed connection isn't one: it keeps its own error. */
export class WorkflowFlowChildUnreadableError extends WorkflowActionError {
    constructor(readonly workflowRef: string, readonly stepName: string | null) {
        super({ message: 'Workflow source unavailable', rawCode: 'source_unavailable' });
    }
}

/** Read-only editor previews use current references; Run maps receive accepted frozen children instead. */
export async function readWorkflowFlowChildren(
    definition: WorkflowDefinitionV1,
    options: Omit<NonNullable<Parameters<typeof resolveWorkflowDefinitionRefV1>[1]>, 'readPluginWorkflows' | 'readArtifact'> & Readonly<{
        readArtifact?: (id: string, signal?: AbortSignal) => Promise<Readonly<{ definition: WorkflowDefinitionV1 }> | null>;
        readPluginWorkflows?: (workflow: string) => Promise<readonly WorkflowPluginSourceV1[]>;
        /** A repository's files are read by a surface that knows their checkout. */
        readRepository?: (workflow: string) => Promise<WorkflowResolvedRepositoryDefinitionV1 | null>;
        previousChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
        changedDefinitionIds?: ReadonlySet<string>;
        pluginSourcesChanged?: boolean;
    }> = {},
): Promise<Readonly<Record<string, WorkflowDefinitionV1>>> {
    const children: Record<string, WorkflowDefinitionV1> = {};
    const visited = new Set<string>();
    const visit = async (current: WorkflowDefinitionV1): Promise<void> => {
        options.signal?.throwIfAborted();
        const reads: Promise<WorkflowDefinitionV1>[] = [];
        for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(current))) {
            if (block.kind !== 'workflow' || visited.has(block.workflowRef)) continue;
            const workflowRef = block.workflowRef;
            visited.add(workflowRef);
            reads.push((async () => {
                const ref = parseWorkflowDefinitionRefV1(workflowRef);
                let child = options.previousChildren?.[workflowRef];
                if (!child || (ref?.kind === 'artifact' && (options.changedDefinitionIds === undefined || options.changedDefinitionIds.has(ref.artifactId)))
                    || (ref?.kind === 'plugin' && options.pluginSourcesChanged !== false)) {
                    const resolved = await resolveWorkflowDefinitionRefV1(workflowRef, { ...options,
                        readRepository: ref => options.readRepository?.(ref) ?? Promise.resolve(null),
                        readPluginWorkflows: () => options.readPluginWorkflows?.(workflowRef) ?? Promise.resolve([]),
                    });
                    if (resolved === null) throw new WorkflowFlowChildUnreadableError(workflowRef, block.name ?? null);
                    child = resolved.definition;
                }
                children[workflowRef] = child;
                return child;
            })());
        }
        const siblings = await Promise.all(reads);
        await Promise.all(siblings.map(visit));
    };
    await visit(definition);
    return children;
}
