import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';

export const DOCUMENT_PREVIEWS_PLUGIN_ID = 'happier.document-previews';
export const OFFICE_ACTION_IDS = { inspect: 'office/inspect', edit: 'office/edit', settle: 'office/settle' } as const;

const fullUseActions: ReadonlySet<string> = new Set(Object.values(OFFICE_ACTION_IDS));

export function readDocumentPreviewsActionMachineAdmissionV1(
  action: PluginContributionIdentityV1,
): 'use' | undefined {
  return action.pluginId === DOCUMENT_PREVIEWS_PLUGIN_ID && fullUseActions.has(action.localId) ? 'use' : undefined;
}
