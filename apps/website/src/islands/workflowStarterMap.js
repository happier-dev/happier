import { mountReadOnlyWorkflowMap } from '../../../ui/sources/components/workflows/flow/readOnlyWorkflowMapBrowser';
import { WORKFLOW_STARTER_MAPS } from '../r11/generated/workflow-starter-maps.js';

export function mountWorkflowStarterMap(root, key) {
  return mountReadOnlyWorkflowMap(root, WORKFLOW_STARTER_MAPS[key]);
}
