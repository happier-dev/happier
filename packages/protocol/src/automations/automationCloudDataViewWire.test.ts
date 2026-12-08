import { expect, it } from 'vitest';

import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionReconcileRequestSchema } from './automationApiV3.js';

it('carries a revision-pinned hosted Data View through Cloud Automation definition writes', () => {
  const cloudDataView = { dataViewId: 'view-one', revision: 3 };
  const request = {
    automationId: 'fbd3d978-0c53-47f9-a708-86bf36fe27b4', name: 'Checkout conversion alert', enabled: true,
    executionRecipe: { v: 2, templateVersion: 0, workflow: { t: 'plain', v: {
      workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
    } }, triggerEvidence: null },
    cloudDataView, assignments: [], triggers: [],
  } as const;

  expect(AutomationDefinitionCreateRequestSchema.parse(request).cloudDataView).toEqual(cloudDataView);
  expect(AutomationDefinitionReconcileRequestSchema.parse({
    expectedTemplateVersion: 1, name: request.name, description: null, enabled: true,
    assignments: [], triggers: [], removedTriggers: [], cloudDataView,
  }).cloudDataView).toEqual(cloudDataView);
  expect(AutomationDefinitionCreateRequestSchema.safeParse({
    ...request, cloudDataView: { ...cloudDataView, revision: 0 },
  }).success).toBe(false);
});
