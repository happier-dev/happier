import * as React from 'react';
import { expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { databaseActionMetadata } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { prepareApprovalRequest } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DatabaseWriteStatementInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installApprovalCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
});
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { confirmActionReview } = await import('./ActionConfirmationReview');
const { presentActionApproval } = await import('./actionApprovalPresentation');
const { ModalProvider } = await import('@/modal');

it('names the database and exact Environment before confirming a Production Console write', async () => {
    const homeId = 'srv_sql_review';
    const serverId = await homes.addHome({ name: 'SQL review', serverUrl: 'https://sql-review.test',
        serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = { ...detail.environment, id: 'opaque-environment', serverId: homeId };
        const content = { ...detail.content, name: 'Storefront Production' };
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
        homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
        const sql = 'UPDATE orders SET status = $1';
        const privateValue = 'fixture-private-value';
        const input = {
            action: parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!,
            input: DatabaseWriteStatementInputV1Schema.parse({ operation: 'statement.run', mode: 'write', executionMode: 'transaction',
                target: { kind: 'deployment_service', environment: { serverId: homeId, projectSourceId: environment.projectSourceId,
                    environmentId: environment.id }, deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'pg', database: 'checkout_orders' },
                statements: [{ sql, parameters: [{ type: 'text', value: privateValue }] }] }),
        };
        const actionId = ACTION_INVOKE_ACTION_ID_V1;
        const prepared = await prepareApprovalRequest({ actionId, input, actionArgs: input, context: { surface: 'ui' }, deps: {},
            forCarriedReview: true, carriedContributedSecretInputPaths: databaseActionMetadata[DATABASE_STATEMENT_RUN_ACTION_ID_V1]
                .secretInputPaths?.map(path => `input.${path}`) });
        if (!prepared || 'errorCode' in prepared) throw new Error('Expected the receiving executor’s Console review');
        const presentation = presentActionApproval({ actionId, actionArgs: prepared.actionArgs, preview: prepared.preview, kind: 'confirmation' });
        const screen = await renderScreen(<ModalProvider />);
        const answer = confirmActionReview({ actionId, actionArgs: prepared.actionArgs, preview: prepared.preview,
            title: presentation.title ?? '', summary: presentation.summary, summaryPlacement: 'host',
            confirmLabel: presentation.confirmLabel ?? '', irreversible: false, serverId });
        try {
            await waitForHomeGovernance(() => {
                const visible = screen.getTextContent();
                expect(visible).toContain('checkout_orders');
                expect(visible).toContain('Storefront Production');
                expect(visible).not.toContain(environment.id);
                expect(visible).not.toContain(privateValue);
            });
            await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
            await expect(answer).resolves.toBe(false);
        } finally {
            if (screen.findByTestId('actions.confirmation-review.decision-reject')) {
                await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
            }
            await screen.unmount();
        }
    } finally {
        account.dispose();
        await homes.reset();
    }
});
