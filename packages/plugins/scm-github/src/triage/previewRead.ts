import { withActionFailureDiagnostic, readActionOutputDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { admitGithubEntryInvocation } from './admission.js';
import { GithubPreviewInputV1Schema, type GithubPreviewResultV1 } from './detail/contracts.js';
import { readGithubNativePreviews, readGithubPreviewEnvironments } from './previewEnvironments.js';
import { applyDeploymentPreviewHeadV1, deploymentPreviewHeadNeedsRedeployV1 } from '@happier-dev/plugin-sdk/protocol';
import { readGithubPullRequest } from './get.js';
import { createGithubRepositoryReader } from './repositories.js';
import { classifyGithubPreviewReadFailure, readGithubPreviewDeployment, readGithubPreviewPublicationStatus, readGithubStillServingPreview } from './mutations/previewStatusAdmission.js';
import type { GithubTriageInvocationContext } from './invocation.js';
import { canPublishGithubPreviewStatus, readGithubPullRequestPreviewPublication } from './mutations/previewStatus.js';
import { GithubPullRequestPreviewStatusInputV1Schema } from './mutations/contracts.js';

const unavailable = (code: string, requestId?: string, cause?: unknown): GithubPreviewResultV1 => {
  const result: GithubPreviewResultV1 = { kind: 'unavailable', failure: classifyGithubPreviewReadFailure(code, requestId, cause) };
  return code === 'deployment_unavailable' ? withActionFailureDiagnostic(result, { phase: 'deployment.github.preview.read',
    causeKind: cause === undefined ? 'not_found' : 'native_failure', error: cause }) : result;
};

/** One public read; the list query selects this PR before private readiness is opened. */
export async function readGithubPreview(input: unknown, context: GithubTriageInvocationContext): Promise<GithubPreviewResultV1> {
  const parsed = GithubPreviewInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable('github_detail_input_invalid', context.requestId);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return { kind: 'unavailable', failure: admitted.failure };
  try {
    const dependencies = { client: admitted.client, now: Date.now, signal: context.signal };
    const current = await readGithubPullRequest(admitted.localRef, admitted.route,
      createGithubRepositoryReader(dependencies), dependencies);
    if (current.observation.kind === 'unresolved') return { kind: 'unavailable', failure: current.observation.failure };
    if (current.observation.kind !== 'present' || current.facts === null) return unavailable('github_entry_not_observed', context.requestId);
    const { state: pullRequestState, headRevision: headSha, pullRequestId } = current.facts;
    if (headSha === null || pullRequestId === null) return unavailable('github_entry_not_observed', context.requestId);
    const environments = request.environmentIds !== undefined
      ? { ok: true as const, items: request.environmentIds.map(id => ({ id })), nativePreviewAvailable: request.nativePreviewAvailable }
      : await readGithubPreviewEnvironments(request.serverId, admitted.route, pullRequestId, context,
        current.facts.state === 'open' ? true : undefined);
    if (!environments.ok) return unavailable(environments.error, context.requestId, environments);
    const recordDiagnostic: NonNullable<Parameters<typeof withActionFailureDiagnostic>[2]> = diagnostic =>
      context.services.logger?.warn('Deployment preview unavailable', diagnostic);
    const headBranch = current.overview?.headBranch;
    const providerRead = environments.nativePreviewAvailable && current.facts.state === 'open' && headBranch
      ? readGithubNativePreviews(request.serverId, admitted.route, pullRequestId, {
        pullRequestNumber: current.facts.number, headBranch, headSha,
      }, context).catch(error => {
        context.signal.throwIfAborted();
        return withActionFailureDiagnostic({ ok: false as const, error: 'deployment_unavailable' },
          { phase: 'deployment.github.preview.read', causeKind: 'native_failure', error }, recordDiagnostic);
      })
      : undefined;
    const [provider, previews] = await Promise.all([providerRead, Promise.all(environments.items.map(async ({ id: environmentId }) => {
      try {
        const preview = await readGithubPreviewDeployment({ serverId: request.serverId, environmentId }, admitted, context);
        if (preview.kind !== 'deployment') {
          const result = { kind: 'unavailable' as const, environmentId,
            ...(preview.controller ? { controller: preview.controller } : {}),
            failure: preview.kind === 'failed' ? preview.failure : classifyGithubPreviewReadFailure(preview.reason, context.requestId) };
          return readActionOutputDiagnostic(preview) ? withActionFailureDiagnostic(result,
            { phase: 'deployment.github.preview.read', causeKind: 'native_failure', error: preview },
            recordDiagnostic) : result;
        }
        const { operation } = preview.deployment;
        const { state, targetUrl } = applyDeploymentPreviewHeadV1({ ...preview, operation }, headSha);
        // Until the newest push deploys, the commit that is live keeps its address.
        const serving = state === 'outdated' && preview.targetUrl !== null
          ? { sha: preview.servingSha, targetUrl: preview.targetUrl } : await readGithubStillServingPreview(preview, context);
        const stalePublication = deploymentPreviewHeadNeedsRedeployV1(preview.servingSha, headSha);
        const status = stalePublication ? null : readGithubPreviewPublicationStatus(preview);
        let publication;
        if (status !== null) {
          const publicationInput = GithubPullRequestPreviewStatusInputV1Schema.safeParse({
            v: request.v, instance: request.instance, localRef: admitted.localRef, routingToken: request.routingToken, serverId: request.serverId,
            environmentId, templateEnvironmentId: preview.provenance.templateEnvironmentId,
            targetLinkId: preview.deployment.targetLinkId, deploymentId: preview.deployment.id,
            expectedHeadSha: headSha, status, targetUrl });
          // The commit can serve the PR even when GitHub's exact revision cannot be offered for a status write.
          if (publicationInput.success) {
            const observed = await readGithubPullRequestPreviewPublication({ ...publicationInput.data,
              localRef: admitted.localRef, route: admitted.route, templateTargetLinkId: preview.provenance.runtimeTargetLinkId,
              domainFailed: preview.provenance.domainFailed }, dependencies);
            if (observed.kind === 'current') publication = observed;
            else if (canPublishGithubPreviewStatus(status, pullRequestState)) publication = { ...observed, input: publicationInput.data };
          }
        }
        return { kind: 'preview' as const, operation, state, environmentId, deploymentId: preview.deployment.id,
          ...(preview.controller ? { controller: preview.controller } : {}),
          servingSha: preview.servingSha, targetUrl, ...(serving ? { serving } : {}),
          ...(preview.machineId ? { machineId: preview.machineId } : {}),
          ...(preview.health ? { health: preview.health } : {}),
          ...(preview.services ? { services: preview.services } : {}),
          ...(publication ? { publication } : {}) };
      } catch (error) { context.signal.throwIfAborted(); return withActionFailureDiagnostic({ kind: 'unavailable' as const, environmentId,
        failure: classifyGithubPreviewReadFailure('deployment_unavailable', context.requestId, error) },
        { phase: 'deployment.github.preview.read', causeKind: 'native_failure', error },
        recordDiagnostic); }
    }))]);
    const providerPreviews = provider?.ok ? provider.links.flatMap(link => {
      if (!('result' in link) || link.result.kind !== 'batch') return [];
      const match = link.result.results.find(row => row.key === pullRequestId)?.result;
      return match?.kind === 'matched' ? [match] : [];
    }) : [];
    const providerGitAccess = provider?.ok ? provider.links.flatMap(link =>
      'result' in link && link.result.kind === 'needs_git_access' ? [{ ...link, result: link.result }] : []) : [];
    const providerFailures: NonNullable<Extract<GithubPreviewResultV1, { kind: 'preview' }>['providerFailures']>[number][] =
      provider?.ok ? provider.links.flatMap(link => 'failure' in link ? [{
      targetLinkId: link.targetLinkId,
      failure: classifyGithubPreviewReadFailure(link.failure.errorCode, link.failure.requestId ?? context.requestId, link.failure),
    }] : []) : [];
    if (provider && !provider.ok) {
      const requestId = 'requestId' in provider && typeof provider.requestId === 'string' ? provider.requestId : context.requestId;
      if (previews.length === 0) return unavailable(provider.error, requestId, provider);
      providerFailures.push({ failure: classifyGithubPreviewReadFailure(provider.error, requestId, provider) });
    }
    const result: GithubPreviewResultV1 = { kind: 'preview', headSha, pullRequestId, previews,
      ...(providerPreviews.length ? { providerPreviews } : {}), ...(providerFailures.length ? { providerFailures } : {}),
      ...(providerGitAccess.length ? { providerGitAccess } : {}) };
    const unavailablePreview = previews.find(preview => readActionOutputDiagnostic(preview));
    return unavailablePreview ? withActionFailureDiagnostic(result,
      { phase: 'deployment.github.preview.read', causeKind: 'native_failure', error: unavailablePreview }) : result;
  } catch (error) { context.signal.throwIfAborted(); return unavailable('deployment_unavailable', context.requestId, error); }
}
