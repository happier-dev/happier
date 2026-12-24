import { resolveDefaultSessionApprovalProfileIdForSource } from '@happier-dev/plugin-sdk/sessions';

/**
 * The approval profile for work a channel message starts. A conversation takes messages only from people its owner
 * allowed, so it follows their approval settings. Anybody can write on a public pull request, so that one stays restricted.
 */
export function resolveChannelApprovalProfileId(
  endpointKind: string | undefined,
  chosen: string | null | undefined,
): string | null | undefined {
  return resolveDefaultSessionApprovalProfileIdForSource({
    sourceKind: endpointKind === 'githubPullRequest' ? 'external_channel' : 'interactive',
    defaultApprovalProfileId: chosen,
  });
}
