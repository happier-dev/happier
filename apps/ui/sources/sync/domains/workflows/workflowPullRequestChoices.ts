import { readWorkflowPullRequestPolicyV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

type Written = WorkflowDefinitionV1['pullRequests'];
type Policy = ReturnType<typeof readWorkflowPullRequestPolicyV1>;
export type WorkflowPullRequestComment = Policy['comment'];
export type WorkflowPullRequestPictures = Policy['pictures'];

/** A choice that is the default is not written down, and a policy that then says nothing goes. */
function write(next: NonNullable<Written>): Written {
    const standard = readWorkflowPullRequestPolicyV1(undefined);
    const { comment, pictures, ...rest } = next;
    const written = {
        ...rest,
        ...(comment === undefined || comment === standard.comment ? {} : { comment }),
        ...(pictures === undefined || pictures === standard.pictures ? {} : { pictures }),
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
