import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import { settleAtMostOnceProviderWrite } from '@happier-dev/triage-sources/runtime';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

import { decodeGithubJsonResponse } from '../../observations/githubApiClient.js';
import { classifyGithubResponseFailure, classifyGithubTransportFailure, isGithubSuccessStatus,
  isGithubWriteResponseAmbiguous } from '../errors.js';
import type { GithubGetDependenciesV1, GithubPullRequestFactsV1 } from '../get.js';
import { readGithubRepositoryIdFromCollisionScope } from '../identity.js';
import { buildGithubApiUrl, type GithubRepositoryRouteV1 } from '../locator.js';
import { toTriageFailure } from '../mapping/protocol.js';
import { readValidatedGithubFollowUpPage } from '../scan/link.js';
import { GITHUB_MAX_PAGE_SIZE_V1, type GithubTriageEntryLocalRefV1 } from '../types.js';
import type { GithubCheckStatusInputV1, GithubPullRequestPreviewStatusInputV1, GithubPullRequestPreviewStatusResultV1 } from './contracts.js';
import { admitGithubPublicationHead, canPublishAtGithubPullRequestState,
  type GithubPublicationHeadOptions, type GithubPublicationTarget } from './publicationHead.js';

type Status = Readonly<{ id: string; context: string; state: string; description: string | null; targetUrl: string | null }>;
type StatusRead = Readonly<{ ok: true; status: Status | null }> | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>;
type StatusDispatch = Readonly<{ kind: 'sent'; failure?: TriageSourceFailureV1 }>
  | Readonly<{ kind: 'rejected'; failure: TriageSourceFailureV1 }>;
type Publication = Pick<GithubPullRequestPreviewStatusInputV1,
  'serverId' | 'environmentId' | 'templateEnvironmentId' | 'targetLinkId' | 'deploymentId' | 'expectedHeadSha' | 'status' | 'targetUrl'> & Readonly<{ domainFailed?: true | undefined }>;
type CommitStatusFact = Pick<GithubCheckStatusInputV1, 'context' | 'state' | 'description' | 'targetUrl'>;

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function status(value: unknown): Status | null {
  if (!record(value) || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 1
    || typeof value.context !== 'string' || typeof value.state !== 'string'
    || value.description !== null && typeof value.description !== 'string'
    || value.target_url !== null && typeof value.target_url !== 'string') return null;
  return { id: String(value.id), context: value.context, state: value.state,
    description: value.description, targetUrl: value.target_url };
}

/** GitHub contexts are case-insensitive; lowercase hex preserves the full canonical digest. */
function previewContext(templateEnvironmentId: string, templateTargetLinkId: string): string {
  const digest = computeCanonicalDomainSeparatedDigest('happier.github.preview-status.v1', [templateEnvironmentId, templateTargetLinkId]);
  return `happier/preview/${Buffer.from(digest, 'base64url').toString('hex')}`;
}

const FACTS = {
  pending: { state: 'pending', description: 'Preview deployment pending' },
  ready: { state: 'success', description: 'Preview ready' },
  failed: { state: 'failure', description: 'Preview deployment failed' },
  removed: { state: 'success', description: 'Preview removed' },
} as const;

function publicationFact(input: Publication): Pick<CommitStatusFact, 'state' | 'description'> {
  if (input.status === 'failed' && input.domainFailed) return { state: 'failure', description: 'Preview address failed' };
  return input.status === 'ready' && input.targetUrl === null
    ? { state: 'success', description: 'Preview deployed' }
    : FACTS[input.status];
}

function previewStatusFact(input: Publication & Readonly<{ templateTargetLinkId: string }>): CommitStatusFact {
  return { ...publicationFact(input), targetUrl: input.targetUrl,
    context: previewContext(input.templateEnvironmentId, input.templateTargetLinkId) };
}

function matchesStatus(value: Status, fact: CommitStatusFact): boolean {
  return value.context.toLowerCase() === fact.context.toLowerCase()
    && value.state === fact.state && value.description === fact.description && value.targetUrl === fact.targetUrl;
}

/** Publication is a refreshable provider projection, independent of app readiness. */
export async function readGithubPullRequestPreviewPublication(input: Publication & Readonly<{
  localRef: GithubTriageEntryLocalRefV1; route: GithubRepositoryRouteV1; templateTargetLinkId: string;
}>, dependencies: GithubGetDependenciesV1): Promise<Readonly<{ kind: 'current' }> | Readonly<{ kind: 'unpublished' }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>> {
  const fact = previewStatusFact(input);
  const read = await readLatestStatus({ ...input, context: fact.context }, dependencies);
  return read.ok ? { kind: read.status !== null && matchesStatus(read.status, fact) ? 'current' : 'unpublished' }
    : { kind: 'unavailable', failure: read.failure };
}

/** The provider's newest-first collection is read only for this exact owned context. */
async function readLatestStatus(input: GithubPublicationTarget & Pick<CommitStatusFact, 'context'>,
  dependencies: GithubGetDependenciesV1): Promise<StatusRead> {
  const invalid = (code: string): StatusRead => ({ ok: false, failure: { class: 'unsupportedContract', code,
    ...(dependencies.client.requestId === undefined ? {} : { requestId: dependencies.client.requestId }) } });
  const context = input.context.toLowerCase();
  let next: string | null = `${buildGithubApiUrl(['repos', input.route.owner, input.route.name, 'commits', input.expectedHeadSha, 'statuses'])}?per_page=${GITHUB_MAX_PAGE_SIZE_V1}`;
  while (next !== null) {
    dependencies.signal.throwIfAborted();
    const requestedUrl: string = next;
    let response;
    try { response = await dependencies.client.request({ url: requestedUrl }); }
    catch (error) { return { ok: false, failure: toTriageFailure(classifyGithubTransportFailure(error, dependencies.client.requestId)) }; }
    if (!isGithubSuccessStatus(response.status)) return { ok: false,
      failure: toTriageFailure(classifyGithubResponseFailure(response, dependencies.now())) };
    let body: unknown;
    try { body = decodeGithubJsonResponse(response); }
    catch { return invalid('github_preview_status_envelope_invalid'); }
    if (!Array.isArray(body)) return invalid('github_preview_status_envelope_invalid');
    for (const value of body) {
      if (!record(value) || typeof value.context !== 'string' || value.context.toLowerCase() !== context) continue;
      const parsed = status(value);
      return parsed === null ? invalid('github_preview_status_envelope_invalid')
        : { ok: true, status: parsed };
    }
    const page = readValidatedGithubFollowUpPage(response.headers, requestedUrl,
      readGithubRepositoryIdFromCollisionScope(input.localRef.collisionScope));
    if (page.kind === 'invalid') return invalid('github_preview_status_link_invalid');
    next = page.kind === 'next' ? page.url : null;
  }
  return { ok: true, status: null };
}

export function canPublishGithubPreviewStatus(status: Publication['status'], state: GithubPullRequestFactsV1['state']): boolean {
  return canPublishAtGithubPullRequestState(state, status === 'removed');
}

/** Project the admitted deployment's own status context and receipt result. */
export async function publishGithubPullRequestPreviewStatus(input: Publication & Readonly<{
  localRef: GithubTriageEntryLocalRefV1; route: GithubRepositoryRouteV1; templateTargetLinkId: string; pullRequestId: string;
}>, dependencies: GithubGetDependenciesV1): Promise<GithubPullRequestPreviewStatusResultV1> {
  const result = await publishGithubPullRequestStatus(input, previewStatusFact(input), dependencies, {
    identity: { pullRequestId: input.pullRequestId, refusal: 'preview_context_changed' },
    allowClosed: input.status === 'removed',
  });
  if (result.kind !== 'applied') return result;
  return { kind: 'applied', publication: {
    serverId: input.serverId, environmentId: input.environmentId, templateEnvironmentId: input.templateEnvironmentId,
    targetLinkId: input.targetLinkId, deploymentId: input.deploymentId, expectedHeadSha: input.expectedHeadSha,
    status: input.status, targetUrl: input.targetUrl,
    context: result.publication.context, providerStatusId: result.publication.providerStatusId,
  } };
}

/** One commit-status writer for all admitted publication contexts. */
export async function publishGithubPullRequestStatus<IdentityRefusal extends string = never, MissingPending = never>(
  input: GithubPublicationTarget,
  fact: CommitStatusFact,
  dependencies: GithubGetDependenciesV1,
  headOptions?: GithubPublicationHeadOptions<IdentityRefusal>,
  statusOptions?: Readonly<{ preserveTerminalRunStatus: boolean; missingPendingResult?: MissingPending }>,
) {
  const read = () => readLatestStatus({ ...input, context: fact.context }, dependencies);
  const before = await read();
  const current = await admitGithubPublicationHead(input, dependencies, headOptions);
  if (current.kind !== 'admitted') return current;
  if (!before.ok) return { kind: 'failed' as const, failure: before.failure };
  const applied = (observed: Status, published = fact) => ({ kind: 'applied' as const, publication: {
    ...published, expectedHeadSha: input.expectedHeadSha, providerStatusId: observed.id,
  } });
  // Explicit retry first observes the current owned fact; a matching status needs no duplicate write.
  const observed = before.status;
  if (observed !== null) {
    if (matchesStatus(observed, fact)) return applied(observed);
    if (statusOptions?.preserveTerminalRunStatus && fact.state === 'pending' && fact.targetUrl !== null && fact.targetUrl === observed.targetUrl
      && (observed.state === 'success' || observed.state === 'failure' || observed.state === 'error')) {
      return applied(observed, { ...fact, state: observed.state, description: observed.description });
    }
  }
  if (statusOptions?.missingPendingResult !== undefined && (observed?.state !== 'pending' || observed.targetUrl !== fact.targetUrl)) {
    return statusOptions.missingPendingResult;
  }
  const settlement = await settleAtMostOnceProviderWrite<StatusDispatch, Status, TriageSourceFailureV1>({
    dispatch: async () => {
      try {
        const response = await dependencies.client.request({
          url: buildGithubApiUrl(['repos', input.route.owner, input.route.name, 'statuses', input.expectedHeadSha]),
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify({
            state: fact.state, description: fact.description, context: fact.context, target_url: fact.targetUrl,
          })),
        });
        if (!isGithubSuccessStatus(response.status) && !isGithubWriteResponseAmbiguous(response)) {
          return { kind: 'rejected' as const, failure: toTriageFailure(classifyGithubResponseFailure(response, dependencies.now())) };
        }
        return { kind: 'sent' as const };
      } catch (error) {
        return { kind: 'sent' as const, failure: toTriageFailure(classifyGithubTransportFailure(error, dependencies.client.requestId)) };
      }
    },
    mayHaveChanged: result => result.kind === 'sent',
    confirm: async dispatched => {
      const after = await read();
      if (!after.ok) return { kind: 'uncertain' as const, failure: after.failure };
      if (after.status === null || !matchesStatus(after.status, fact) || after.status.id === before.status?.id) {
        return { kind: 'uncertain' as const, ...(dispatched.failure === undefined ? {} : { failure: dispatched.failure }) };
      }
      return { kind: 'applied' as const, observation: after.status };
    },
  });
  if (settlement.kind === 'settled') return settlement.result.kind === 'rejected'
    ? { kind: 'failed' as const, failure: settlement.result.failure } : { kind: 'uncertain' as const };
  if (settlement.kind !== 'applied') return { kind: 'uncertain' as const,
    ...('failure' in settlement && settlement.failure !== undefined ? { failure: settlement.failure } : {}) };
  return applied(settlement.observation);
}
