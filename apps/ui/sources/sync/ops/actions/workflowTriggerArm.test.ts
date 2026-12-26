import { afterEach, expect, it, vi } from 'vitest';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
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

it('says while saving that a step continues a Session the new computer will not have', async () => {
    const accountId = 'arm-owner';
    const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://trigger-arm.example', accountId, serverIdentityId: homeId,
        currentAccount: true, accountEncryptionMode: 'e2ee', credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(17), 'base64url') } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const readArmedRunContentRoot = async () => new Uint8Array(32);
        const prepareArm = createUiWorkflowTriggerPrepareArm({ account, readArmedRunContentRoot,
            runStorage: { execute: async () => { throw new Error('read_after_the_check'); } }, prepareBrokerArm: async () => null });
        const arm = (conversation: { kind: 'fresh' } | { kind: 'existing_session'; sessionId: string; machineId: string }) => prepareArm({
            automationId: 'auto_00000000000000000000000000', templateVersion: 1, armingCustody: 'device', resources: [],
            presetTarget: { homeId, presetId: 'preset-1' }, workflowCopy: { children: {} }, context: { inlineDefinition: { version: 1, inputs: [], defaults: {
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'follow-up', document: { text: 'Continue', references: [], attachments: [] }, input: [],
                    execution: { conversation }, result: { kind: 'text' } }] } } });
        await expect(arm({ kind: 'existing_session', sessionId: 'session-elsewhere', machineId: 'laptop' })).rejects.toMatchObject({
            code: 'workflow_conversation_unavailable', details: { reason: 'machine_mismatch', expected: { ids: ['session-elsewhere'] } } });
        await expect(arm({ kind: 'fresh' })).rejects.not.toMatchObject({ code: 'workflow_conversation_unavailable' });

        // Nobody pressed Save, and a library Workflow inside comes without its version: nobody knows who saved it.
        const renew = createUiWorkflowTriggerPrepareArm({ account, readArmedRunContentRoot, observedPreset: { renewal: true },
            runStorage: { execute: async () => { throw new Error('read_after_the_check'); } }, prepareBrokerArm: async () => null });
        await expect(renew({ automationId: 'auto_00000000000000000000000000', templateVersion: 1, armingCustody: 'device', resources: [],
            presetTarget: { homeId, presetId: 'preset-1' }, context: {}, workflowCopy: { children: {
                '11111111-1111-4111-8111-111111111111': { definition: createWorkflowDefinitionFixture() } } } })).resolves.toBeNull();
    } finally {
        account.dispose();
    }
});
