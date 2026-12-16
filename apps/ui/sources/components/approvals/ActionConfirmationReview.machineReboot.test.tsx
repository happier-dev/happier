import * as React from 'react';
import { expect, it } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { prepareApprovalRequest } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks();
const { ActionConfirmationReviewFacts } = await import('./ActionConfirmationReview');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

it('names only admitted Environment dependencies in the mounted Machine reboot review', async () => {
    const homeId = 'srv_reboot_roles';
    const serverId = await homes.addHome({ name: 'Reboot review', serverUrl: 'https://reboot-review.test',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'public-storefront', serverId: homeId,
            owner: { kind: 'account', accountId: 'owner' } });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Storefront production' }, body: '{}' });
        homes.answer(serverId, '/v1/deployments/machine-references', { body: {
            homeId, machineId: 'edge-host', coverage: 'complete', nextCursor: null,
            references: [{ kind: 'deployment_environment', id: environment.id, name: '', deploymentRoles: ['edge'] }],
        } });
        const unrelated = createDeploymentEnvironmentHeaderV1({ id: 'unrelated', serverId: homeId,
            owner: { kind: 'account', accountId: 'owner' } });
        homes.answer(serverId, '/v1/deployments/environments', { select: (_body, request) => ({
            body: { ok: true, nextCursor: null, items: new URL(request.url).searchParams.getAll('environmentIds')[0] === environment.id
                ? [environment] : [unrelated] },
        }) });
        const actionId = 'machines.reboot';
        const input = { serverId, machineId: 'edge-host', expectedInstallationId: 'edge-installation' };
        const { createUiMachineDeploymentReferenceReader } = await import('@/sync/ops/actions/managedMachineReferenceDeps');
        const read = createUiMachineDeploymentReferenceReader(account);
        const prepared = await prepareApprovalRequest({ actionId, input, actionArgs: input,
            context: { surface: 'ui', serverIdentityId: homeId }, deps: {
                machineRebootReferences: ({ cursor, signal }) => read({ homeId, machineId: input.machineId, cursor }, signal),
                machineServiceAction: async () => ({ kind: 'unavailable', reason: 'unavailable' }),
            } });
        if (!prepared || 'errorCode' in prepared) throw new Error('Expected reboot approval preview');
        const screen = await renderScreen(<ActionConfirmationReviewFacts actionId={actionId} actionArgs={prepared.actionArgs}
            preview={prepared.preview} serverId={serverId} testID="review" />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Storefront production'));
            expect(screen.getTextContent()).toContain('machineServices.roles.role.edge');
            expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')
                .map(request => new URL(request.path, request.serverUrl).searchParams.getAll('environmentIds'))).toEqual([[environment.id]]);
        } finally { await screen.unmount(); }
    } finally { account.dispose(); homes.reset(); }
});
