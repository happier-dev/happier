import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';

export const OFFICE_EDITOR_PLUGIN_ID = 'happier.office-editor';

// Each Action works on the requester's reviewed Workspace file or a draft held for that requester.
const officeEditorMachineAdmission: ReadonlyMap<string, 'use'> = new Map([
  ['open', 'use'],
  ['recovery-read', 'use'],
  ['recovery-discard', 'use'],
]);

export function readOfficeEditorActionMachineAdmissionV1(
  action: PluginContributionIdentityV1,
): 'use' | undefined {
  return action.pluginId === OFFICE_EDITOR_PLUGIN_ID ? officeEditorMachineAdmission.get(action.localId) : undefined;
}
