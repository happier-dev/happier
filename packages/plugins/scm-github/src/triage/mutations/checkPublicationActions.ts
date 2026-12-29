import { admitGithubEntryInvocation } from '../admission.js';
import type { GithubTriageInvocationContext } from '../invocation.js';
import { publishGithubCheckComment } from './comments.js';
import {
  GithubCheckCommentInputV1Schema, GithubCheckStatusInputV1Schema,
  type GithubCheckCommentResultV1, type GithubCheckStatusResultV1,
} from './contracts.js';
import { publishGithubPullRequestStatus } from './previewStatus.js';

const invalidInput = { kind: 'failed', failure: { class: 'unsupportedContract', code: 'github_mutation_input_invalid' } } as const;

export async function publishGithubCheckStatusAction(input: unknown,
  context: GithubTriageInvocationContext): Promise<GithubCheckStatusResultV1> {
  const parsed = GithubCheckStatusInputV1Schema.safeParse(input);
  if (!parsed.success) return invalidInput;
  const { expectedHeadSha, state, description, targetUrl, context: statusContext } = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...parsed.data, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  return publishGithubPullRequestStatus({ localRef: admitted.localRef, route: admitted.route, expectedHeadSha },
    { state, description, targetUrl, context: statusContext }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function publishGithubCheckCommentAction(input: unknown,
  context: GithubTriageInvocationContext): Promise<GithubCheckCommentResultV1> {
  const parsed = GithubCheckCommentInputV1Schema.safeParse(input);
  if (!parsed.success) return invalidInput;
  const admitted = await admitGithubEntryInvocation({ ...parsed.data, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  return publishGithubCheckComment({ ...parsed.data, localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}
