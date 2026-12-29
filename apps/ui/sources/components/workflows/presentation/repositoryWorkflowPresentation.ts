import { isWorkflowRepositorySourceRefusalCodeV1, workflowRepositoryFileNameV1, type WorkflowRepositorySourceRefusalCodeV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunPrivateMetadataV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDocumentParseFailureV1Schema } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { RepositoryWorkflowRow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { resolveWorkflowProblemPresentation } from './workflowProblemPresentation';

export const repositoryWorkflowTitle = workflowRepositoryFileNameV1;

export function describeRepositoryWorkflowSourceRefusal(code: WorkflowRepositorySourceRefusalCodeV1, file: string): string {
    switch (code) {
        case 'source_unavailable': return t('workflows.triggers.row.sourceFileMissing', { file });
        case 'invalid_input': return t('workflows.triggers.row.sourceFileMistake', { file });
        case 'approval_required': return t('workflows.destination.repository.scheduleReview');
    }
}

export function describeScheduledRepositoryRunRefusal(metadata: WorkflowRunPrivateMetadataV1 | null | undefined, code: unknown) {
    if (metadata?.kind !== 'repository_source_refusal' || !metadata.file || !isWorkflowRepositorySourceRefusalCodeV1(code)) return null;
    return {
        code,
        title: code === 'invalid_input' ? t('workflows.destination.repository.invalid') : describeRepositoryWorkflowSourceRefusal(code, metadata.file),
        message: describeRepositoryWorkflowSourceRefusal(code, metadata.file),
        repair: 'none' as const,
        repairLabel: null,
        accessibilitySemantics: 'alert' as const,
    };
}

export function repositoryWorkflowStatus(row: RepositoryWorkflowRow): string {
    if (row.status === 'invalid') return t('workflows.destination.repository.invalid');
    if (row.status === 'unavailable') return t('common.unavailable');
    return t(`workflows.destination.repository.${row.consent}`);
}

export function resolveRepositoryWorkflowProblem(error: unknown) {
    const problem = resolveWorkflowProblemPresentation(error);
    const details = error instanceof WorkflowActionError ? error.rawDetails : undefined;
    const failure = WorkflowDocumentParseFailureV1Schema.safeParse(details && typeof details === 'object'
        && 'code' in details && 'issues' in details ? {
            ok: false, code: details.code, issues: details.issues,
            ...('yamlLocation' in details ? { yamlLocation: details.yamlLocation } : {}),
        } : details);
    if (!failure.success) return problem;
    const issue = failure.data.issues.find(issue => issue.severity === 'error');
    // The located sentence says "invalid" itself.
    if (!issue && failure.data.yamlLocation !== undefined) return { ...problem, yamlLocation: failure.data.yamlLocation,
        title: t('workflows.interchange.importFailedInvalidYamlAt', failure.data.yamlLocation), message: undefined };
    return { ...problem, yamlLocation: failure.data.yamlLocation, title: t('workflows.destination.repository.invalid'),
        message: issue ? formatWorkflowIssueText(issue) : problem.message };
}
