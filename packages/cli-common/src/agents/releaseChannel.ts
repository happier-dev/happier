/** The vendor dist-tag used by both acquisition and the update inventory. */
export const AGENT_RUNTIME_NPM_STABLE_TAG = 'latest';

export function readRuntimeGitHubReleaseTag(release: unknown): string | null {
  if (!release || typeof release !== 'object' || !('tag_name' in release)) return null;
  const tag = release.tag_name;
  return typeof tag === 'string' && !/[\r\n]/.test(tag) ? tag.trim() || null : null;
}
