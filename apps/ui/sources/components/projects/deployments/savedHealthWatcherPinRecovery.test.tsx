import { installationKeyFingerprintsFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { Pressable } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowAutomationTriggerDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { SavedHealthWatcherPinRecovery, useSavedHealthWatcherPin } = await import('./SavedHealthWatcherPinRecovery');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => { standardCleanup(); await homes.reset(); });

it('finishes a failed pin write after closing and retries the same saved check against the newer Environment revision', async () => {
    const accountId = 'health-author';
    const homeId = `srv_${'9'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Author Home', serverUrl: 'https://pin-recovery.test',
        serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId },
        isCurrent: () => true, onRetire: () => ({ dispose() {} }),
    };
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
        serverId: homeId, owner: { kind: 'account', accountId },
    }) });
    const { environment } = detail;
    const watcherId = 'saved-watcher';
    const installationId = 'fixture-installation';
    const { publicKey } = installationKeyPairFixture(new Uint8Array(32).fill(17));
    const watcher = createHydratedPlainMachineFixture({ id: watcherId, accountId,
        machine: { active: true, activeAt: Date.now(), installationId,
            installationMlDsa65PublicKey: encodeBase64(publicKey, 'base64url'), presenceProtocolVersion: 1 } });
    await publishMachineInventoryForTest(lifetime.scope, [watcher]);
    const row = createPlainMachineRowFixture({ id: watcherId, accountId, machine: watcher });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: 'deployment-environment.v1', title: detail.content.name }, body: JSON.stringify(detail.content) });
    } finally { account.dispose(); }
    let revision = environment.revision;
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { select: () => ({
        body: { ok: true, environment: { ...environment, revision }, targetLinks: [] },
    }) });
    const triggerId = AutomationTriggerIdSchema.parse('7d0cd00c-44a7-42e5-863c-c1e35d547eeb');
    const automationId = 'retained-observation';
    const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
    const receipt = WorkflowTriggerWriteResultV1Schema.parse({ triggerId, set: {
        automationId, revision: 1, enabled: true, health: 'available',
        deploymentEnvironment: { serverId: homeId, projectSourceId: environment.projectSourceId, environmentId: environment.id },
        triggers: [createWorkflowAutomationTriggerDetailFixture(automationId, { triggerId, trigger: {
            kind: 'pluginEvent', enabled: true, eventRef, sourceContractVersion: 1,
            sourceInstanceId: 'health:pin-recovery', displayLabel: 'Checkout', filter: null, maximumObservationAgeMs: null,
            sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: environment.id },
                checks: [{ checkId: 'checkout', kind: { pluginId: eventRef.pluginId, localId: 'http' },
                    binding: { kind: 'healthCheck' }, config: { endpoint: 'https://checkout.test/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] },
            observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: watcherId, pluginId: eventRef.pluginId, materializationId: 'saved' } },
        } })],
    } });
    let finishFirst!: () => void;
    const firstWrite = new Promise<void>(resolve => { finishFirst = resolve; });
    const revisions: number[] = [];
    const controller = await answerExternalActionAccountForHome(homes, serverId, { machineId: environment.controllerMachineId,
        actionId: 'deployments.environments.update', tokenEpoch: 0, execute: async raw => {
            const input = DeploymentActionInputSchemasV1['deployments.environments.update'].parse(raw);
            expect(input.patch?.savedHealthWatcherPin).toEqual({ machineId: watcherId, installationId,
                ...installationKeyFingerprintsFixture(publicKey) });
            revisions.push(input.expectedRevision);
            if (revisions.length === 1) {
                await firstWrite;
                return { ok: false, error: 'deployment_conflict' };
            }
            return { ok: true, environmentId: environment.id, revision: revision + 1 };
        } });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async (input, request) => ({
        body: await createMachineReadBatchResponseFixture(input, id => id === watcherId ? row
            : id === controller.machine.id ? controller.projectMachineRow(request.init) : null).json(),
    }) });
    function Editor({ reopen }: { reopen?: boolean }) {
        const pin = useSavedHealthWatcherPin(reopen ? { lifetime, triggerId } : undefined);
        return pin.recoveryProps
            ? <SavedHealthWatcherPinRecovery testID="watcher-pin" {...pin.recoveryProps} />
            : <Pressable testID="saved-check-editor" onPress={() => { void pin.publish({
                lifetime, source: { receipt }, onPublished: () => {},
            }); }} />;
    }
    const original = await renderScreen(<Editor />);
    try {
        original.pressByTestId('saved-check-editor');
        await vi.waitFor(() => expect(revisions).toEqual([environment.revision]));
    } finally {
        await original.unmount();
        revision += 1;
        finishFirst();
    }
    const reopened = await renderScreen(<Editor reopen />);
    try {
        await vi.waitFor(() => expect(reopened.findHostByTestId('watcher-pin-action')).not.toBeNull());
        await reopened.pressByTestIdAsync('watcher-pin-action');
        await vi.waitFor(() => expect(reopened.findHostByTestId('saved-check-editor')).not.toBeNull());
        expect(revisions).toEqual([environment.revision, revision]);
    } finally { await reopened.unmount(); }
});
