import { WorkflowDocumentParseFailureV1Schema } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { RepositoryWorkflowRow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { resolveWorkflowProblemPresentation } from './workflowProblemPresentation';

export function repositoryWorkflowTitle(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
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
