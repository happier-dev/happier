import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { isInternalTaskReferenceV1, type TriageEntryRefV1, type TriageEntryLocatorV1 } from '@happier-dev/triage-protocol/v1';
import { buildTriageEntryAttachmentPresentation } from '../composer/mutationPlan.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import { TriageReadEntryDetailResultV1Schema, TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 } from '../actions/entryDetailProtocol.js';
import { TriageReobserveEntryResultV1Schema, TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 } from '../actions/reobserveEntryProtocol.js';
import { projectTriageSourceWorkflowSubjectV1, resolveTriageSourcePrepareReviewWorkspaceOperationV1, resolveTriageSourceWorkflowSubjectV1 } from '../ui/detail/sourceSurface.js';
import type { TriageAdmittedSourceV1 } from '../actions/listEntries.js';
import { renderSourceQualifiedId } from '../corpus/identity/components.js';
import type { TriageBulkSelectedEntryV1 } from '../ui/list/bulkSelectionEntries.js';
import type { TriageBulkEntrySelectionV1 } from '../ui/list/bulkSessionPlan.js';
import type { TriageStartEntrySessionInputV1 } from '../actions/entrySessionProtocol.js';
import type { TriageReviewWorkspacePreparationV1 } from '../ui/header/newSessionDestination.js';
import type { TriagePrepareReviewWorkspaceOperationV1 } from './entrySessionWorkspace.js';
import { TRIAGE_ENTRY_ABSENT_V1, triageExactReadContentWithheldError } from '../sourceResourceFailure.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import { projectTriageEntrySessionLinkDisplay } from './entrySessionLinks.js';
import { observedReviewWorkspacePreparationFor } from './entrySessionWorkspace.js';
import { readInternalTaskDetailDataV1 } from '../internalTasks/detailData.js';
import { readTriageOwnedTaskProjectV1, type TriageOwnedTaskProjectV1 } from './existingSessionEligibility.js';

export type TriageEntrySessionSourceFactsV1 = SurfaceContext['targetedContributions'] | Readonly<{
    kind: 'admittedSources';
    sources: ReadonlyMap<string, TriageAdmittedSourceV1>;
}>;

function sourceFacts(contributions: TriageEntrySessionSourceFactsV1, entryRef: TriageEntryRefV1) {
    if (contributions && 'kind' in contributions) {
        const source = contributions.sources.get(renderSourceQualifiedId(entryRef.source));
        return {
            workflowSubject: projectTriageSourceWorkflowSubjectV1(source?.descriptor, entryRef.kindId),
            operation: undefined,
            admittedOperation: source?.operations?.prepareReviewWorkspace,
        };
    }
    return { workflowSubject: resolveTriageSourceWorkflowSubjectV1(contributions, entryRef),
        operation: resolveTriageSourcePrepareReviewWorkspaceOperationV1(contributions, entryRef.source),
        admittedOperation: undefined };
}

/** Reproject only facts already carried by this press; this never authorizes a fresh provider effect. */
export function readTriageRetainedEntrySessionFactsV1(
    selected: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: string }>,
    inputs: readonly (Pick<TriageStartEntrySessionInputV1, 'destination'> & Partial<Pick<TriageStartEntrySessionInputV1, 'entryRef' | 'display' | 'delivery'>>)[],
    contributions: TriageEntrySessionSourceFactsV1 | null,
): (TriageBulkSelectedEntryV1 & Pick<TriageBulkEntrySelectionV1, 'workflowSubject'>) | null {
    const key = triageEntryRowKey(selected.entryRef);
    const input = inputs.find((candidate) => (candidate.entryRef !== undefined && triageEntryRowKey(candidate.entryRef) === key)
        || candidate.delivery?.attachments.some((entry) => triageEntryRowKey(entry.entryRef) === key));
    if (input === undefined) return null;
    const attachment = input.delivery?.attachments.find((entry) => triageEntryRowKey(entry.entryRef) === key);
    if (attachment !== undefined && attachment.sourceInstanceId !== selected.sourceInstanceId) return null;
    const display = attachment?.display ?? input.display;
    if (display === undefined) return null;
    const materialization = input.destination.kind === 'new' ? input.destination.materialization : undefined;
    const preparation = materialization?.kind === 'reviewWorkspace' ? materialization.request : undefined;
    if (preparation !== undefined && preparation.instance.instance.sourceInstanceId !== selected.sourceInstanceId) return null;
    const facts = sourceFacts(contributions ?? undefined, selected.entryRef);
    const operation = facts.operation;
    return {
        key, entryRef: selected.entryRef, display,
        sourceInstance: { source: selected.entryRef.source, sourceInstanceId: selected.sourceInstanceId },
        presentation: { label: attachment?.title ?? display.scopeLabel },
        lastKnownLocator: display.locator,
        workflowSubject: facts.workflowSubject,
        ...(operation === undefined || preparation === undefined ? {} : { reviewWorkspace: { operation, preparation } }),
    };
}

export type TriageEntrySessionFactsV1 = TriageBulkSelectedEntryV1 & Pick<TriageBulkEntrySelectionV1, 'workflowSubject'> & Readonly<{
    ownedTaskProject?: TriageOwnedTaskProjectV1;
    admittedReviewWorkspace?: Readonly<{
        operation: TriagePrepareReviewWorkspaceOperationV1;
        preparation: TriageReviewWorkspacePreparationV1;
    }>;
}>;

/** Exact get and durable source facts shared by bulk and configured Action callers. */
export async function readTriageEntrySessionFactsV1(
    host: Pick<PluginUiHostApi, 'executeAction'>,
    selected: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: string; lastKnownLocator?: TriageEntryLocatorV1 }>,
    contributions: TriageEntrySessionSourceFactsV1,
    signal: AbortSignal,
    viewerAccountId?: string,
): Promise<TriageEntrySessionFactsV1 | TriageNewSessionFailureV1 | null> {
    const [rawObserved, rawDetail] = await Promise.all([
        host.executeAction(
            { pluginId: 'happier.triage', localId: TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 }, { v: 1, ...selected }, { signal },
        ),
        host.executeAction(
            { pluginId: 'happier.triage', localId: TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 },
            { v: 1, entryRef: selected.entryRef, sourceInstanceId: selected.sourceInstanceId }, { signal },
        ),
    ]);
    if (signal.aborted) return null;
    const observed = TriageReobserveEntryResultV1Schema.parse(rawObserved);
    if (observed.kind === 'present_content_withheld') throw triageExactReadContentWithheldError(observed.reason);
    if (observed.kind === 'unavailable') return projectTriageNewSessionFailureV1(observed.failure) ?? null;
    if (observed.kind !== 'observed') return null;
    const present = observed.observation.outcome;
    if (present.kind === 'unresolved') return projectTriageNewSessionFailureV1(present.failure) ?? null;
    if (present.kind === 'absent') return { codes: [TRIAGE_ENTRY_ABSENT_V1.code] };
    if (present.kind !== 'present') return null;
    const detail = TriageReadEntryDetailResultV1Schema.parse(rawDetail);
    if (detail.kind !== 'read') return null;
    const observation = observed.observation;
    const facts = sourceFacts(contributions, selected.entryRef);
    const operation = facts.operation;
    const preparation = observedReviewWorkspacePreparationFor(detail.instance, selected.entryRef, observation);
    const ownedTaskProject = isInternalTaskReferenceV1(selected.entryRef)
        ? readTriageOwnedTaskProjectV1(selected.entryRef, readInternalTaskDetailDataV1(observed.detailData), viewerAccountId)
        : undefined;
    return {
        key: triageEntryRowKey(selected.entryRef), entryRef: selected.entryRef,
        sourceInstance: { source: selected.entryRef.source, sourceInstanceId: selected.sourceInstanceId },
        display: projectTriageEntrySessionLinkDisplay(present),
        presentation: buildTriageEntryAttachmentPresentation({ entryRef: selected.entryRef, title: present.snapshot.title, scopeLabel: present.snapshot.scopeLabel }),
        lastKnownLocator: present.locator,
        ...(isInternalTaskReferenceV1(selected.entryRef) && present.snapshot.version !== undefined
            ? { taskVersion: present.snapshot.version } : {}),
        linkedSessionIds: detail.linkedSessions.map((link) => link.sessionId),
        ...(observed.investigationDefaults === undefined ? {} : { investigationDefaults: observed.investigationDefaults }),
        workflowSubject: facts.workflowSubject,
        ...(present.repository === undefined ? {} : { repository: present.repository }),
        ...(ownedTaskProject === undefined ? {} : { ownedTaskProject }),
        ...(facts.admittedOperation === undefined || preparation === undefined ? {} : {
            admittedReviewWorkspace: { operation: facts.admittedOperation, preparation },
        }),
        ...(preparation === undefined ? {} : operation === undefined ? { reviewWorkspacePreparation: {
            entryRef: preparation.entryRef, lastKnownLocator: preparation.lastKnownLocator, observed: preparation.observed,
        } } : { reviewWorkspace: { operation, preparation } }),
    };
}
