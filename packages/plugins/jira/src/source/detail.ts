import type { JiraSourceContext } from '../api.js';
import { TriageGetInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { jiraFailure } from '../api.js';
import { projectJiraIssue, projectJiraOverview } from './model.js';
import { openJiraInstance, readExactJiraIssue, jiraViewer } from './operations.js';

import type { JiraDetailResult } from './detailContract.js';
export { JiraDetailResultSchema } from './detailContract.js';
export async function readJiraDetail(raw: unknown, context: JiraSourceContext): Promise<JiraDetailResult> {
    const input = TriageGetInputV1Schema.parse(raw);
    try {
        const { client, configuration } = await openJiraInstance(input.instance, context, input.localRef);
        const [issue, viewer] = await Promise.all([
            readExactJiraIssue(client, configuration, input.localRef.entryId),
            jiraViewer(client),
        ]);
        return { kind: 'detail', observation: projectJiraIssue(issue, client.origin, viewer), ...projectJiraOverview(issue) };
    } catch (error) { return { kind: 'failed', failure: jiraFailure(error) }; }
}
