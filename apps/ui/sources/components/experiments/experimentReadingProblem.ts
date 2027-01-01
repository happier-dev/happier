import { WorkflowReadingUnavailableReasonV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { t } from '@/text';
import type { ExperimentReadingProblem } from './experimentViewFromRun';

/** Why there is no number, in the words of what the command did. */
export function describeExperimentReadingProblem(problem: ExperimentReadingProblem): string {
    if (problem.kind === 'other') return t('experiments.readingProblems.other', problem);
    switch (problem.reason) {
        case 'missing_report': return t('experiments.readingProblems.missing');
        case 'malformed_report': return t('experiments.readingProblems.malformed', problem);
        case 'truncated_report': return t('experiments.readingProblems.tooLong');
        case 'command_failed': return t('experiments.readingProblems.failed', problem);
        case 'revision_unavailable': return t('experiments.readingProblems.noVersion');
        default: return t('experiments.readingProblems.unknown');
    }
}

/** The same words for a code found in a saved value; a code nobody knows is never shown itself. */
export function describeRecordedReadingCode(code: string): string {
    const reason = WorkflowReadingUnavailableReasonV1Schema.safeParse(code);
    return reason.success ? describeExperimentReadingProblem({ kind: 'unreadable', reason: reason.data, wrote: null })
        : t('workflows.input.unreadableAnswer');
}
