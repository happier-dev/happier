import { afterEach, expect, it, vi } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readArmedWorkflowCopyV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const harness = createHomeGovernanceHarness();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
installHomeGovernanceBoundaries(harness);

const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiWorkflowTriggerPrepareArm } = await import('./workflowTriggerArm');

afterEach(async () => {
    standardCleanup();
    await harness.reset();
});

it.each(['root', 'retained child'] as const)('says while saving that a step in the %s continues a Session the new computer will not have', async (location) => {
    const accountId = 'arm-owner';
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://trigger-arm.example', accountId, serverIdentityId: homeId,
        currentAccount: true, accountEncryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const readArmedRunContentRoot = async () => new Uint8Array(32);
        const censusReached = new Error('read_after_the_check');
        const prepareArm = createUiWorkflowTriggerPrepareArm({ account, readArmedRunContentRoot,
            runStorage: { execute: async () => { throw censusReached; } }, prepareBrokerArm: async () => null });
        const arm = async (conversation: { kind: 'fresh' } | { kind: 'existing_session'; sessionId: string; machineId: string }) => {
            const stepWorkflow: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'follow-up', document: { text: 'Continue', references: [], attachments: [] }, input: [],
                    execution: { conversation }, result: { kind: 'text' } }] };
            const definition: WorkflowDefinitionV1 = location === 'root' ? stepWorkflow : {
                version: 1, inputs: [], defaults: {},
                blocks: [{ kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {} }],
            };
            const retained = await readArmedWorkflowCopyV1({ definition, readChild: async () => ({ definition: stepWorkflow }) });
            if (!retained.ok) throw new Error('Could not retain the Workflow fixture', { cause: retained.error });
            return prepareArm({
                automationId: 'auto_00000000000000000000000000', templateVersion: 1, armingCustody: 'device', resources: [],
                presetTarget: { homeId, presetId: 'preset-1' }, workflowCopy: retained.copy,
                context: { executionTarget: { kind: 'detached_run' }, inlineDefinition: definition },
            });
        };
        await expect(arm({ kind: 'existing_session', sessionId: 'session-elsewhere', machineId: 'laptop' })).rejects.toMatchObject({
            code: 'workflow_conversation_unavailable', details: { reason: 'machine_mismatch', expected: { ids: ['session-elsewhere'] } } });
        await expect(arm({ kind: 'fresh' })).rejects.toBe(censusReached);
    } finally {
        account.dispose();
    }
});
