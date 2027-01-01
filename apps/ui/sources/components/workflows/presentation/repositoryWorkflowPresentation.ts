import { isWorkflowRepositorySourceRefusalCodeV1, parseWorkflowDefinitionRefV1, workflowRepositoryFileNameV1, type WorkflowRepositorySourceRefusalCodeV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowRunPrivateMetadataV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDocumentParseFailureV1Schema } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { readManagedGithubRepositoryEventV1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { RepositoryWorkflowRow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { isMachineUnreachableFailureCode } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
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

export function isPullRequestStartedWorkflowRun(origin: WorkflowRunSummaryV1['origin']): boolean {
    const cause = origin.kind === 'automation' ? origin.cause : undefined;
    return cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
        && readManagedGithubRepositoryEventV1(cause.evidence.eventRef) === 'pull_request';
}

export function describeScheduledRepositoryRunRefusal(metadata: WorkflowRunPrivateMetadataV1 | null | undefined,
    run: Pick<WorkflowRunSummaryV1, 'errorCode' | 'origin'> | null | undefined) {
    const code = run?.errorCode;
    if (metadata?.kind !== 'repository_source_refusal' || !run || !isWorkflowRepositorySourceRefusalCodeV1(code)) return null;
    const { file } = metadata;
    // Its schedule is gone: only a repository file waits for a yes before a Run starts, so that is still said, without a name.
    if (file === null && code !== 'approval_required') return null;
    // A pull request reads the file from its base branch, not from the checkout the person has open.
    const message = file === null ? t('workflows.destination.repository.notApproved')
        : isPullRequestStartedWorkflowRun(run.origin) && code !== 'invalid_input'
        ? t(code === 'source_unavailable' ? 'workflows.destination.repository.pullRequestBaseUnreadable'
            : 'workflows.destination.repository.pullRequestBaseUnapproved', { file })
        // The file that wasn't approved may be one this file calls, so this one is not named for it.
        : code === 'approval_required' ? t('workflows.destination.repository.notApproved')
        : describeRepositoryWorkflowSourceRefusal(code, file);
    return {
        code,
        title: code === 'invalid_input' ? t('workflows.destination.repository.invalid') : message,
        message,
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

export function resolveRepositoryWorkflowProblem(error: unknown, file?: string) {
    const problem = resolveWorkflowProblemPresentation(error);
    if (file && problem.code === 'source_unavailable') {
        return { ...problem, message: describeRepositoryWorkflowSourceRefusal(problem.code, file) };
    }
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

export function isRepositoryWorkflowNameTaken(error: unknown): boolean {
    const details = error instanceof WorkflowActionError && error.code === 'currentness_conflict' ? error.rawDetails : null;
    return details !== null && typeof details === 'object' && 'errorCode' in details && details.errorCode === 'expected_file_absent';
}

/** Why a Save did not write the file. The edits stay in the editor either way. */
export function resolveRepositoryWorkflowSaveProblem(error: unknown, path: string, creating: boolean) {
    const problem: ReturnType<typeof resolveRepositoryWorkflowProblem> & Readonly<{ fileDeleted?: boolean; fileChanged?: boolean }> = resolveRepositoryWorkflowProblem(error);
    if (problem.code !== 'currentness_conflict') return problem;
    if (creating && isRepositoryWorkflowNameTaken(error)) {
        return { ...problem, title: t('reviewTests.nameTaken'), message: undefined };
    }
    const message = t('workflows.save.conflictBody');
    const details = error instanceof WorkflowActionError ? error.rawDetails : undefined;
    return details && typeof details === 'object' && 'errorCode' in details && details.errorCode === 'expected_file_missing'
        ? { ...problem, title: t('workflows.destination.repository.fileDeleted', { file: workflowRepositoryFileNameV1(path) }), message, fileDeleted: true }
        : { ...problem, title: t('workflows.save.conflictTitle'), message, fileChanged: !creating };
}

/** Why a repository file could not be read; a read that got no usable answer says nothing about the file itself. */
export function describeRepositoryWorkflowReadFailure(error: unknown, workflow: string, machine: string | null): string {
    const code = error instanceof WorkflowActionError ? error.rawCode : null;
    if (isMachineUnreachableFailureCode(code)) return t('workflows.triggers.row.sourceComputerOff', { machine });
    const ref = parseWorkflowDefinitionRefV1(workflow);
    const file = ref?.kind === 'repo' ? workflowRepositoryFileNameV1(ref.path) : null;
    if (file !== null && code !== 'approval_required' && isWorkflowRepositorySourceRefusalCodeV1(code)) {
        return describeRepositoryWorkflowSourceRefusal(code, file);
    }
    const problem = resolveRepositoryWorkflowProblem(error);
    return file !== null && problem.code === null && problem.repair === 'retry'
        ? t('workflows.destination.repository.fileNotRead', { file }) : problem.message ?? problem.title;
}
