import { readWorkflowPullRequestPolicyV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

type Written = WorkflowDefinitionV1['pullRequests'];
type Policy = ReturnType<typeof readWorkflowPullRequestPolicyV1>;
export type WorkflowPullRequestComment = Policy['comment'];
export type WorkflowPullRequestPictures = Policy['pictures'];

/** A comment choice that is the default is not written down, and a policy that then says nothing goes. "None" stays: it isn't the same as no choice. */
function write(next: NonNullable<Written>): Written {
    const standard = readWorkflowPullRequestPolicyV1(undefined);
    const { comment, pictures, ...rest } = next;
    const written = {
        ...rest,
        ...(comment === undefined || comment === standard.comment ? {} : { comment }),
        ...(pictures === undefined ? {} : { pictures }),
    };
    return Object.keys(written).length === 0 ? undefined : written;
}

/**
 * "Never" posts nothing at all, so it takes the commit status along, and the next choice brings that back as
 * `statusBefore`, what the definition said when "Never" was chosen. A status a file sets beside a comment stays.
 */
export function chooseWorkflowPullRequestComment(written: Written, comment: WorkflowPullRequestComment, statusBefore?: boolean): Written {
    if (comment === 'off') return write({ ...written, status: false, comment });
    const { status, ...rest } = written ?? {};
    const kept = written?.comment === 'off' && status === false ? statusBefore : status;
    return write({ ...rest, ...(kept === undefined ? {} : { status: kept }), comment });
}

export function chooseWorkflowPullRequestPictures(written: Written, pictures: WorkflowPullRequestPictures): Written {
    return write({ ...written, pictures });
}

/** What the preview looks at first: what is written, and the failed tests' pictures where nobody chose any. */
export function tryWorkflowPullRequestChoices(written: Written): NonNullable<Written> {
    return { ...written, pictures: written?.pictures ?? 'failed' };
}

/** What taking over the tried choices would write; null where that is what the definition says already. */
export function keepWorkflowPullRequestChoices(written: Written, tried: Written): Readonly<{ pullRequests: Written }> | null {
    const now = readWorkflowPullRequestPolicyV1(written);
    const next = readWorkflowPullRequestPolicyV1(tried);
    // Without a comment there is no picture to choose, so the one looked at first is nobody's choice.
    const pictures = next.comment === 'off' && written?.pictures === undefined ? undefined : tried?.pictures;
    if (now.comment === next.comment && now.status === next.status && written?.pictures === pictures) return null;
    return { pullRequests: write({ ...tried, pictures }) };
}
