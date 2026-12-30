import type { PluginUiIconTokenV1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiResourceIntentV1 } from '@happier-dev/plugin-sdk/protocol';

/**
 * The declared icon of the `entries` Composer control.
 *
 * `change-open` is the mark the plugin's own surfaces and rail use for PRs &
 * Issues, so the composer control reads as the same place. It lives here
 * rather than beside the compact renderer because the manifest declares it:
 * importing it from a `.tsx` module would drag React into the daemon manifest
 * graph and close an import cycle through `TRIAGE_DISPLAY_NAME`.
 */
export const TRIAGE_ENTRIES_CONTROL_ICON_V1: PluginUiIconTokenV1 = 'change-open';

export const TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1 = 'resource-details';
export const TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 = 'discussion-task-details';

const GITHUB_REPOSITORY_URL_PREFIX = 'https://github\\.com/[^/?#]+/[^/?#]+';
const GITHUB_ENTRY_URL_TAIL = '/[1-9][0-9]*(?:/[^?#]*)?(?:\\?[^#]*)?(?:#.*)?$';
const TRIAGE_RESOURCE_LINK_SPECS = [
  { kind: 'pullRequest' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/pull${GITHUB_ENTRY_URL_TAIL}` },
  { kind: 'issue' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/issues${GITHUB_ENTRY_URL_TAIL}` },
  { kind: 'securityAlert' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/security/(?:dependabot|code-scanning)${GITHUB_ENTRY_URL_TAIL}` },
].map((spec) => ({ ...spec, pattern: new RegExp(spec.urlPattern) }));

/** Provider URL offers; immutable entry identity remains the source's exact lookup. */
export function triageResourceLinks(destination: string) {
  return TRIAGE_RESOURCE_LINK_SPECS.map(({ kind, urlPattern }) => ({ kind, urlPattern, destination }));
}

/** The declared offers also recover an existing destination's URL discriminator. */
export function readTriageResourceIntent(url: string): PluginUiResourceIntentV1 | undefined {
  for (const spec of TRIAGE_RESOURCE_LINK_SPECS) {
    if (spec.pattern.test(url)) return { kind: spec.kind, url };
  }
  return undefined;
}
