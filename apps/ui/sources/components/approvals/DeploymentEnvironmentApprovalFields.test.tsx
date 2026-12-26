import * as React from 'react';
import { DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { expect, it, vi } from 'vitest';
import { act, renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ApprovalFieldsRequest } from './ActionApprovalFieldsCard';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { describeApprovalActionFields } = await import('./approvalFieldValues');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

it('names the Project and the new Environment an Agent asks to create, keeping the Project id in Technical details', async () => {
  await homes.reset();
  const projectSourceId = 'project-c28f3e62-5386-86f9-bec4-62449a7c2533';
  const serverId = await homes.addHome({ name: 'Deploy', serverUrl: 'https://approval-create.test', accountId: 'alice',
    serverIdentityId: `srv_${'6'.repeat(32)}`, currentAccount: true });
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: { ok: true, canManage: true, source: {
    id: projectSourceId, revision: 1, name: 'storefront', owner: { kind: 'account', accountId: 'alice' }, audience: [],
    createdByAccountId: 'alice', defaultRef: 'main' } } });
  const request = { actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, actionArgs: { serverId, projectSourceId,
    contentArtifactId: 'staging-content', contentHeaderVersion: 1, contentBodyVersion: 1,
    requestKey: 'create-staging', protection: 'nonProduction', purpose: 'standard',
    deployerMode: 'managers', controllerMachineId: 'machine-a', intendedPlatform: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    preview: { deploymentReview: { environmentName: 'Staging',
      creationDefaults: { values: { controllerMachineId: 'machine-a', retainPreviousDeployments: 0 },
        sources: { controllerMachineId: 'project' } } } } } satisfies ApprovalFieldsRequest;
  const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="card" collapsed serverId={serverId} request={request}
    presentation={describeApprovalActionFields(request)} />);
  try {
    await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('storefront'); });
    // Folded: what is created, and where, is the decision itself.
    const text = screen.getTextContent();
    expect(text).toContain(t('projects.deployments.review.environment'));
    expect(text.split('Staging')).toHaveLength(2);
    expect(text).not.toContain(projectSourceId);
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});
