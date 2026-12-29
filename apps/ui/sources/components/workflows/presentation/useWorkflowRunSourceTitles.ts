import * as React from 'react';
import type { WorkflowRunPrivateMetadataV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { retainShallow } from '@/sync/domains/state/structuralSharing';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowInlineLabelsById } from '../triggers/useWorkflowTriggerSetsById';
import { useWorkflowReferenceTitles } from './workflowReferenceOptions';

type WorkflowRunSource = Readonly<{
    summary?: Pick<WorkflowRunSummaryV1, 'sourceArtifactId' | 'origin'> | null;
    metadata?: WorkflowRunPrivateMetadataV1 | null;
    automation?: Readonly<{ automationId: string }> | null;
}>;

export function readWorkflowRunSourceId({ summary, automation }: WorkflowRunSource): string | undefined {
    return summary?.sourceArtifactId
        ?? (summary?.origin.kind === 'automation' ? summary.origin.automationId : automation?.automationId);
}

const EMPTY_IDS: readonly string[] = Object.freeze([]);

/** Batch the same saved and inline Workflow references for Runs and their History entries. */
export function useWorkflowRunSourceTitles(
    rows: readonly WorkflowRunSource[],
    demanded: boolean,
    lifetime?: ServerAccountScopeLifetime | null,
): (row: WorkflowRunSource) => string | null {
    const savedIdsRef = React.useRef(EMPTY_IDS);
    const inlineIdsRef = React.useRef(EMPTY_IDS);
    const { savedIds, inlineIds } = React.useMemo(() => {
        if (!demanded) return { savedIds: EMPTY_IDS, inlineIds: EMPTY_IDS };
        const saved = new Set<string>();
        const inline = new Set<string>();
        for (const row of rows) {
            if (row.metadata?.kind === 'repository_source_refusal' && row.metadata.file !== null) continue;
            const id = readWorkflowRunSourceId(row);
            if (id) (row.summary?.sourceArtifactId ? saved : inline).add(id);
        }
        return {
            savedIds: savedIdsRef.current = retainShallow(savedIdsRef.current, [...saved]),
            inlineIds: inlineIdsRef.current = retainShallow(inlineIdsRef.current, [...inline]),
        };
    }, [demanded, rows]);
    const readSaved = useWorkflowReferenceTitles(savedIds, demanded, lifetime);
    const inlineTitles = useWorkflowInlineLabelsById(inlineIds, { demanded, accountLifetime: lifetime });
    return React.useCallback((row: WorkflowRunSource) => {
        const id = readWorkflowRunSourceId(row);
        return id ? row.summary?.sourceArtifactId ? readSaved(id) : inlineTitles.get(id) ?? null : null;
    }, [readSaved, inlineTitles]);
}
