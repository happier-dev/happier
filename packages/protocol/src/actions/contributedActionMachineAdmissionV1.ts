import {
  ANALYTICS_VIEW_MACHINE_ADMISSION_V1,
  ANALYTICS_VIEWS_PLUGIN_ID,
} from '../artifacts/artifactActionIdsV1.js';
import { DESIGN_REPO_LIST_LOCAL_IDS_V1, DESIGN_SCREENSHOT_ACTION_REF_V1 } from '../artifacts/artifactDesignBuildActionIdsV1.js';
import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { readDatabaseActionMachineAdmissionV1 } from './databaseActionMetadata.js';
import { DOCUMENT_PREVIEWS_PLUGIN_ID, readDocumentPreviewsActionMachineAdmissionV1 } from './documentPreviewsActionMetadata.js';
import { OFFICE_EDITOR_PLUGIN_ID, readOfficeEditorActionMachineAdmissionV1 } from './officeEditorActionMetadata.js';

const DESIGN_FULL_USE_ACTIONS: ReadonlySet<string> = new Set([
  DESIGN_SCREENSHOT_ACTION_REF_V1.localId,
  'repo/read',
  DESIGN_REPO_LIST_LOCAL_IDS_V1.onCheckout,
  'lint',
  'sources/extract',
  'repo/save',
  'repo/create',
  'assets/import',
]);

export function isOwnSessionReviewCountActionV1(action: PluginContributionIdentityV1): boolean {
  return action.localId === 'count'
    && (action.pluginId === 'happier.review.deepsec' || action.pluginId === 'happier.review.clawpatch');
}

/**
 * Signed Home admission's one reader of a contributed Action's declared Machine role.
 * Each owning declaration decides its own Actions; an undeclared Action returns
 * undefined and keeps the `action.invoke` wrapper's Manage policy.
 */
export function readContributedActionMachineAdmissionV1(
  action: PluginContributionIdentityV1,
): 'use' | 'use_on_full' | undefined {
  if (action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID) {
    return Object.hasOwn(ANALYTICS_VIEW_MACHINE_ADMISSION_V1, action.localId)
      ? ANALYTICS_VIEW_MACHINE_ADMISSION_V1[action.localId]
      : undefined;
  }
  if (action.pluginId === DESIGN_SCREENSHOT_ACTION_REF_V1.pluginId) {
    return DESIGN_FULL_USE_ACTIONS.has(action.localId) ? 'use_on_full' : undefined;
  }
  return readOfficeEditorActionMachineAdmissionV1(action)
    ?? readDocumentPreviewsActionMachineAdmissionV1(action)
    ?? readDatabaseActionMachineAdmissionV1(formatQualifiedPluginActionId(action));
}

/** The Office page Actions admitted for Use on a Full Machine. */
export function isFullUseOfficeActionV1(action: PluginContributionIdentityV1): boolean {
  return (action.pluginId === OFFICE_EDITOR_PLUGIN_ID || action.pluginId === DOCUMENT_PREVIEWS_PLUGIN_ID)
    && readContributedActionMachineAdmissionV1(action) === 'use';
}
