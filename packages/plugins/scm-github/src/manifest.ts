import { activateAccount } from './activate.js';
import { githubPlugin } from './definition.js';

export {
  GITHUB_BRAND_RESOURCE_ID,
  GITHUB_SECURITY_ALERT_ACTION_IDS_V1,
  GITHUB_TRIAGE_ACTION_IDS_V1,
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_DETAIL_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_DETAIL_RENDERER_ID_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
  GITHUB_TRIAGE_SETTINGS_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_SETTINGS_PAGE_ID_V1,
  GITHUB_TRIAGE_SETTINGS_RENDERER_ID_V1,
} from './definition.js';

export const GITHUB_PLUGIN: Omit<typeof githubPlugin, 'activateAccount'> & {
  activateAccount: typeof activateAccount;
} = { ...githubPlugin, activateAccount };

export const PLUGIN_MANIFEST = GITHUB_PLUGIN.manifest;

/**
 * The executable half of the declared Account Collections. The host projects
 * this against the parsed manifest declarations before a candidate may load,
 * so it must travel with the manifest rather than be derived by consumers.
 */
export const collectionMigrations = GITHUB_PLUGIN.collectionMigrations;
