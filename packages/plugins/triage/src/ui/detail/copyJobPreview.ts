import type { TriageCopyJobInputV1, TriageCopyJobResultV1 } from '../../actions/tasksProtocol.js';

type PreviewText = (key: string, fallback: string, values?: Record<string, string>) => string;

type PreviewOptions<ReviewedReport> = Readonly<{
    input: TriageCopyJobInputV1;
    placeLabel: string;
    placeUrl?: string;
    result?: TriageCopyJobResultV1;
    homeReadsPrivateCopy: boolean;
    reportBack?: ReviewedReport;
}>;

/** Render and submit the same reviewed operands. Report back keeps the caller's reviewed destination and edition. */
export function projectTriageCopyJobPreviewV1<ReviewedReport>(
    options: PreviewOptions<ReviewedReport>,
    text: PreviewText,
) {
    const { input, placeLabel, placeUrl, result, homeReadsPrivateCopy, reportBack } = options;
    const unknownParts = result?.kind === 'copied' ? result.items
        .flatMap(({ taskId, outcome }) => outcome.kind === 'unknown' ? [{
            taskId, expectedVersion: outcome.expectedVersion, placeLabel, ...(placeUrl === undefined ? {} : { placeUrl }),
        }] : []) : [];
    return {
        label: text('plugins.triage.tasks.copyJob', 'Copy job to tracker'),
        issues: [
            ...('draft' in input ? [{ fields: input.jobFields }] : []),
            ...(input.items ?? []),
        ],
        destination: placeLabel,
        unknownParts,
        visibleTo: text('plugins.triage.tasks.draft.visibleInPlace', 'Visible to everyone who can read {place}', { place: placeLabel }),
        homeAccess: homeReadsPrivateCopy
            ? text('plugins.triage.tasks.copyJob.homeAccess', 'This Home can read the private material copied there.')
            : undefined,
        reportBack,
        input,
    };
}
