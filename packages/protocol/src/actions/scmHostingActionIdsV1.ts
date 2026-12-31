import { SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from './actionIds.js';
import type { ScmHostingOperationV1 } from '../plugins/contributions/scmHostingProviders.js';
import type { ParsedPluginManifestV2 } from '../plugins/manifest/v2.js';

/** Remote effects exercised by the existing local SCM operation owners. */
const SCM_HOSTING_OPERATION_ROOT_ACTION_IDS_V1 = {
  listPullRequests: ['scm.pullRequest.list', 'scm.pullRequest.openOrReuse', SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, 'scm.pullRequest.runStacked'],
  getPullRequest: ['scm.pullRequest.get', 'scm.pullRequest.openOrReuse', SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, 'scm.pullRequest.checkout',
    'scm.pullRequest.prepareWorktree', 'scm.pullRequest.runStacked'],
  createPullRequest: ['scm.pullRequest.openOrReuse', SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1, 'scm.pullRequest.runStacked'],
  resolvePullRequestCheckoutReference: ['scm.pullRequest.checkout', 'scm.pullRequest.prepareWorktree'],
  describePublishTargets: ['scm.hostingRepository.describePublishTargets'],
  createRepository: ['scm.hostingRepository.publish'],
  getRepository: ['scm.hostingRepository.get', 'scm.hostingRepository.publish', 'scm.pullRequest.list'],
  describeCloneTargets: ['scm.repository.clone'],
} as const satisfies Readonly<Record<ScmHostingOperationV1, readonly string[]>>;

/** The Actions above that work at a hosting provider as part of what they do, such as a stacked pull request. */
export function isScmHostingOperationRootActionV1(actionId: string): boolean {
  return Object.values(SCM_HOSTING_OPERATION_ROOT_ACTION_IDS_V1).some(ids => (ids as readonly string[]).includes(actionId));
}

/** Stored manifest authority is parsed once by its owner; this only reads its declared mapping. */
export function isScmHostingOperationActionForRootV1(
  rootActionId: string,
  actionIdentity: Readonly<{ pluginId: string; localId: string }>,
  manifest: Readonly<{ id: string; contributes: Pick<ParsedPluginManifestV2['contributes'], 'scmHostingProviders'> }>,
): boolean {
  if (manifest.id !== actionIdentity.pluginId) return false;
  return (manifest.contributes.scmHostingProviders ?? []).some(provider =>
    Object.entries(provider.operationActions ?? {}).some(([operation, localId]) =>
      localId === actionIdentity.localId
      && (SCM_HOSTING_OPERATION_ROOT_ACTION_IDS_V1[operation as ScmHostingOperationV1] as readonly string[])
        .includes(rootActionId)));
}
