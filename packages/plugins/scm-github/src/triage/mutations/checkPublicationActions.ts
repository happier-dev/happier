import { admitGithubEntryInvocation } from '../admission.js';
import { uploadGithubPicture } from '../../observations/githubApiClient.js';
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
  const { expectedHeadSha, state, description, targetUrl, context: statusContext, comment, onlyIfPending } = parsed.data;
  if (state === 'pending' && (comment || onlyIfPending) || onlyIfPending && targetUrl === null) return invalidInput;
  const admitted = await admitGithubEntryInvocation({ ...parsed.data, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  const target = { localRef: admitted.localRef, route: admitted.route, expectedHeadSha };
  const host = { client: admitted.client, now: Date.now, signal: admitted.signal };
  const status = await publishGithubPullRequestStatus(target, { state, description, targetUrl, context: statusContext },
    host, undefined, {
      preserveTerminalRunStatus: true,
      ...(onlyIfPending ? { missingPendingResult: { kind: 'absent' as const } } : {}),
    });
  if (!comment || status.kind === 'refused') return status;
  return { kind: 'combined', status, comment: await publishGithubCheckComment({ ...target, ...comment }, host,
    picture => uploadGithubPicture(context, parsed.data.instance.binding.account, picture)) };
}

export async function publishGithubCheckCommentAction(input: unknown,
  context: GithubTriageInvocationContext): Promise<GithubCheckCommentResultV1> {
  const parsed = GithubCheckCommentInputV1Schema.safeParse(input);
  if (!parsed.success) return invalidInput;
  const admitted = await admitGithubEntryInvocation({ ...parsed.data, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'failed', failure: admitted.failure };
  return publishGithubCheckComment({ ...parsed.data, localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
    picture => uploadGithubPicture(context, parsed.data.instance.binding.account, picture));
}
