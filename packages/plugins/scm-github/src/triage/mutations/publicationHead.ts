import { readGithubPullRequest, type GithubGetDependenciesV1, type GithubPullRequestFactsV1 } from '../get.js';
import type { GithubRepositoryRouteV1 } from '../locator.js';
import { toTriageFailure } from '../mapping/protocol.js';
import { createGithubRepositoryReader } from '../repositories.js';
import type { GithubTriageEntryLocalRefV1 } from '../types.js';

export type GithubPublicationTarget = Readonly<{
  localRef: GithubTriageEntryLocalRefV1;
  route: GithubRepositoryRouteV1;
  expectedHeadSha: string;
}>;

export type GithubPublicationHeadOptions<IdentityRefusal extends string> = Readonly<{
  identity?: Readonly<{ pullRequestId: string; refusal: IdentityRefusal }>;
  allowClosed?: boolean;
}>;

export function canPublishAtGithubPullRequestState(state: GithubPullRequestFactsV1['state'], allowClosed?: boolean): boolean {
  return allowClosed === true || state === 'open';
}

/** A publication takes one current PR decision at the point of effect. */
export async function admitGithubPublicationHead<IdentityRefusal extends string = never>(
  input: GithubPublicationTarget,
  dependencies: GithubGetDependenciesV1,
  options?: GithubPublicationHeadOptions<IdentityRefusal>,
) {
  dependencies.signal.throwIfAborted();
  const current = await readGithubPullRequest(input.localRef, input.route, createGithubRepositoryReader(dependencies), dependencies);
  if (current.observation.kind === 'unresolved') return { kind: 'failed' as const, failure: toTriageFailure(current.observation.failure) };
  if (current.facts === null) return { kind: 'failed' as const,
    failure: { class: 'unknown' as const, code: 'github_entry_not_observed' } };
  if (options?.identity && current.facts.pullRequestId !== options.identity.pullRequestId) {
    return { kind: 'refused' as const, reason: options.identity.refusal };
  }
  if (current.facts.headRevision !== input.expectedHeadSha) return { kind: 'refused' as const, reason: 'head_advanced' as const };
  if (!canPublishAtGithubPullRequestState(current.facts.state, options?.allowClosed)) {
    return { kind: 'refused' as const, reason: 'state_changed' as const };
  }
  return { kind: 'admitted' as const, facts: current.facts };
}
