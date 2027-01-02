import {
  ANALYTICS_VIEW_MACHINE_ADMISSION_V1,
  ANALYTICS_VIEWS_PLUGIN_ID,
} from '../artifacts/artifactActionIdsV1.js';
import { DESIGN_SCREENSHOT_ACTION_REF_V1 } from '../artifacts/artifactDesignBuildActionIdsV1.js';
import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { readDatabaseActionMachineAdmissionV1 } from './databaseActionMetadata.js';
import { DOCUMENT_PREVIEWS_PLUGIN_ID, readDocumentPreviewsActionMachineAdmissionV1 } from './documentPreviewsActionMetadata.js';
import { OFFICE_EDITOR_PLUGIN_ID, readOfficeEditorActionMachineAdmissionV1 } from './officeEditorActionMetadata.js';

export function isDesignScreenshotActionV1(action: PluginContributionIdentityV1): boolean {
  return action.pluginId === DESIGN_SCREENSHOT_ACTION_REF_V1.pluginId
    && action.localId === DESIGN_SCREENSHOT_ACTION_REF_V1.localId;
}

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
): 'use' | undefined {
  if (action.pluginId === ANALYTICS_VIEWS_PLUGIN_ID) {
    return Object.hasOwn(ANALYTICS_VIEW_MACHINE_ADMISSION_V1, action.localId)
      ? ANALYTICS_VIEW_MACHINE_ADMISSION_V1[action.localId]
      : undefined;
  }
  if (isDesignScreenshotActionV1(action)) return 'use';
  return readOfficeEditorActionMachineAdmissionV1(action)
    ?? readDocumentPreviewsActionMachineAdmissionV1(action)
    ?? readDatabaseActionMachineAdmissionV1(formatQualifiedPluginActionId(action));
}

/** The Office page Actions admitted for Use on a Full Machine. */
export function isFullUseOfficeActionV1(action: PluginContributionIdentityV1): boolean {
  return (action.pluginId === OFFICE_EDITOR_PLUGIN_ID || action.pluginId === DOCUMENT_PREVIEWS_PLUGIN_ID)
    && readContributedActionMachineAdmissionV1(action) === 'use';
}
