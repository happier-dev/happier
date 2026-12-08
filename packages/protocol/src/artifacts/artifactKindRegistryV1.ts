import * as identities from './artifactKindV1.js';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '../approvals/approvalArtifactKindV1.js';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '../bots/templates/botTemplateV1.js';
import { WORK_BOARD_ARTIFACT_KIND_V1 } from '../boards/workBoardArtifactV1.js';
import { HOME_HUB_ARTIFACT_KIND_V1 } from '../home/homeHubArtifactV1.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '../projects/projectSetupV1.js';
import { MEMORY_DOC_ARTIFACT_KIND_V1 } from '../prompts/library/memoryDocV1.js';
import { roleArtifactSharingAdapterV1 } from '../prompts/roles/roleArtifactSharingV1.js';
import { launchProfileArtifactSharingAdapterV1 } from '../launchProfiles/launchProfileArtifactV1.js';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '../widgets/widgetSurfaceArtifactV1.js';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { WIDGET_LAYOUT_FRAGMENT_ARTIFACT_KIND_V1 } from '../widgets/widgetLayoutFragmentArtifactV1.js';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, USAGE_NOTICE_ARTIFACT_KIND_V1 } from '../activity/accountNoticeArtifactKindsV1.js';
import * as deployments from './deploymentArtifactKindsV1.js';

/** Built-in stored identities. Bundled plugin declarations supply contributed identities. */
export const ARTIFACT_KIND_REGISTRY_V1: readonly string[] = Object.freeze([
  ...Object.entries({ ...identities, ...deployments }).flatMap(([name, value]) =>
    /_ARTIFACT_KIND_V\d+$/u.test(name) && typeof value === 'string' ? [value] : []),
  ...Object.values(APPROVAL_ARTIFACT_KINDS_V1), BOT_TEMPLATE_ARTIFACT_KIND_V1, WORK_BOARD_ARTIFACT_KIND_V1,
  HOME_HUB_ARTIFACT_KIND_V1, PROJECT_SETUP_ARTIFACT_KIND_V1, MEMORY_DOC_ARTIFACT_KIND_V1,
  roleArtifactSharingAdapterV1.kind, launchProfileArtifactSharingAdapterV1.kind,
  WIDGET_SURFACE_ARTIFACT_KIND_V1, WIDGET_DEFINITION_ARTIFACT_KIND_V1, WIDGET_LAYOUT_FRAGMENT_ARTIFACT_KIND_V1,
  ACCOUNT_NOTICE_ARTIFACT_KIND_V1, USAGE_NOTICE_ARTIFACT_KIND_V1,
]);
