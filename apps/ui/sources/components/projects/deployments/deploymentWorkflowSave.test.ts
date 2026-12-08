import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { WORKFLOW_OPERATION_PROBLEM_COPY_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { standardCleanup } from '@/dev/testkit';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { createDeploymentActions } = await import('./deploymentActions');
const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
const { t } = await import('@/text');

describe('Deployment Workflow save refusal', () => {
    afterEach(() => standardCleanup());

    it('carries the save owner’s legacy recovery refusal into Workflow presentation', async () => {
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Deployment Workflow refusal',
            serverUrl: 'https://deployment-workflow-refusal.test', serverIdentityId: `srv_${'9'.repeat(32)}`,
            accountId: 'owner', currentAccount: true });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(serverId);
        // Historical Move shape: positional recovery after an if cannot be upgraded automatically.
        // Keep this incident vector independent of the starter being migrated by O-DEPLOY.
        const document = { text: 'Review the operation', references: [], attachments: [] };
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
            { kind: 'if', id: 'reviewedWriters', when: { kind: 'exists', value: { kind: 'literal', value: true } },
                then: [{ kind: 'wait', id: 'review', document }], otherwise: [] },
            { kind: 'wait', id: 'operationRecovery', runWhen: 'failure', document },
        ] });
        try {
            const controlId = '00000000-0000-4000-8000-000000000002';
            const control = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
                blocks: [{ kind: 'wait', id: 'review', document }] });
            await expect(createDeploymentActions(account.accountLifetime, 'source-app')
                .saveWorkflow(controlId, control, 'Review data move')).resolves.toMatchObject({ definitionId: controlId });
            const error = await createDeploymentActions(account.accountLifetime, 'source-app')
                .saveWorkflow('00000000-0000-4000-8000-000000000001', definition, 'Move data').catch((failure: unknown) => failure);
            expect(error).toMatchObject({ code: 'invalid_input' });
            expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
                code: 'invalid_input', message: t(WORKFLOW_OPERATION_PROBLEM_COPY_V1.invalid_input.key),
                repair: 'none', accessibilitySemantics: 'alert',
            });
            expect(error).toMatchObject({ rawDetails: { issues: [{
                code: 'legacy_run_when_requires_manual_migration', blockId: 'operationRecovery',
                path: '/blocks/1/runWhen', severity: 'error',
            }] } });
            expect(homes.artifacts(serverId).list().map(artifact => artifact.id)).toEqual([controlId]);
        } finally { account.dispose(); }
    });
});
