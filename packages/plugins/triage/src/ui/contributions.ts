import type { PluginUiIconTokenV1 } from '@happier-dev/plugin-sdk/ui';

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

export {
  TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1,
  TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1,
  readTriageResourceIntent,
  triageResourceLinks,
} from '@happier-dev/triage-protocol/v1';
