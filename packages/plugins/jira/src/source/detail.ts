import { invalidJira, jiraFailure, object, string, type JiraClient, type JiraSourceContext } from '../api.js';
import { jiraCommentMatches, projectJiraIssue, projectJiraOverview } from './model.js';
import { openJiraInstance, readExactJiraIssue, jiraViewer } from './operations.js';
import { JiraDetailInputSchema, type JiraDetailInput, type JiraDetailResult } from './detailContract.js';

export { JiraDetailResultSchema } from './detailContract.js';

async function findJiraComment(client: JiraClient, issue: string, viewer: string,
    lookup: NonNullable<JiraDetailInput['commentLookup']>): Promise<'present' | 'absent' | 'unknown'> {
    let startAt = 0;
    let incomplete = false;
    for (;;) {
        const page = object(await client.request(`/rest/api/3/issue/${issue}/comment?startAt=${startAt}`));
        if (page.startAt !== startAt || !Number.isSafeInteger(page.total) || !Array.isArray(page.comments)) {
            throw invalidJira('jira/commentPageInvalid');
        }
        for (const raw of page.comments) {
            const row = object(raw);
            const author = string(object(row.author).accountId);
            if (author !== undefined && author !== viewer) continue;
            const match = jiraCommentMatches(row.body, lookup.body);
            if (match === false) continue;
            if (author === viewer && match === true) return 'present';
            incomplete = true;
        }
        const next = startAt + page.comments.length;
        if (next === Number(page.total)) return incomplete ? 'unknown' : 'absent';
        if (next > Number(page.total) || next <= startAt) throw invalidJira('jira/commentPageInvalid');
        startAt = next;
    }
}

export async function readJiraDetail(raw: unknown, context: JiraSourceContext): Promise<JiraDetailResult> {
    const input = JiraDetailInputSchema.parse(raw);
    try {
        const { client, configuration } = await openJiraInstance(input.instance, context, input.localRef);
        const [issue, viewer] = await Promise.all([
            readExactJiraIssue(client, configuration, input.localRef.entryId),
            jiraViewer(client),
        ]);
        if (input.commentLookup !== undefined) {
            return { kind: 'commentLookup', found: await findJiraComment(client, issue.id, viewer, input.commentLookup) };
        }
        return { kind: 'detail', observation: projectJiraIssue(issue, client.origin, viewer), ...projectJiraOverview(issue) };
    } catch (error) { return { kind: 'failed', failure: jiraFailure(error) }; }
}
