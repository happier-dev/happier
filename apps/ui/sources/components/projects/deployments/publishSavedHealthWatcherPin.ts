import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { readExecutorKeyPinFromMachineContentV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { z } from 'zod/v4';

import { HappyError } from '@/utils/errors/errors';
import { resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/executionTarget';
import { readMachineInstallationPublicKey } from '@/sync/domains/machines/machineInstallationPublicKey';
import { readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { createDeploymentActions } from './deploymentActions';
import { createDeploymentReadTransport } from './deploymentReadTransport';

export type SavedHealthWatcherSource = Readonly<{
    receipt: z.infer<typeof WorkflowTriggerWriteResultV1Schema>;
    triggerId?: string;
}>;

function unavailable(code: string): never {
    throw new HappyError(code, true, { code });
}

/** Only the observer returned by the saved trigger can supply this Environment's installation pin. */
export async function publishSavedHealthWatcherPin(
    lifetime: ServerAccountScopeLifetime,
    { receipt, triggerId }: SavedHealthWatcherSource,
    signal: AbortSignal,
): Promise<void> {
    const environment = receipt.set.deploymentEnvironment ?? receipt.set.observationOnly?.deploymentEnvironment;
    if (!environment) return;
    const trigger = receipt.set.triggers.find(item => item.id === (receipt.triggerId ?? triggerId));
    if (trigger?.kind !== 'pluginEvent') unavailable('source_unavailable');
    if (trigger.observation.kind !== 'checkpointedPull') return;
    const watcher = trigger.observation.watcher;
    if (!watcher) unavailable('machine_unavailable');

    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        account.assertCurrent();
        const machine = account.serverIdentityId
            ? resolveFreshMachineAdministrationExecutionTarget({
                serverIdentityId: account.serverIdentityId, machineId: watcher.machineId,
            }, { intent: 'retry', accountScope: lifetime.scope })?.machine
            : null;
        if (!machine || machine.installationId !== watcher.machineInstallationId || !machine.storageMode) {
            unavailable('machine_unavailable');
        }
        // Like collector selection, an E2EE Machine must supply the keys from its opened content.
        const contentPin = readExecutorKeyPinFromMachineContentV1({
            machineId: watcher.machineId, contentMode: machine.storageMode,
            installationPublicKey: machine.metadata?.installationPublicKey,
            installationXWingKeyFingerprint: machine.metadata?.installationXWingKeyFingerprint,
        });
        if (contentPin === null) unavailable('installation_key_unbound');
        const plainKey = contentPin === undefined ? readMachineInstallationPublicKey(machine.installationPublicKey) : null;
        const fingerprint = contentPin?.installationKeyFingerprint
            ?? (plainKey && computeMachineInstallationKeyFingerprintV1(plainKey));
        if (!fingerprint) unavailable('installation_key_unbound');
        // The inventory row leaves out the X-Wing key; a plain Machine's key is read from its exact row.
        const plainXWingKey = plainKey ? (await readMachineRows({ readTransport: account.readTransport, request: account.request,
            machineIds: [watcher.machineId], projection: MACHINE_PREPARED_BIRTH_PROJECTION_V1, signal })).get(watcher.machineId)?.installationXWingPublicKey : undefined;
        account.assertCurrent();
        const xWingFingerprint = contentPin?.installationXWingKeyFingerprint
            ?? (plainXWingKey && computeMachineInstallationKeyFingerprintV1(decodeBase64(plainXWingKey, 'base64url')));
        const pin = { machineId: watcher.machineId, installationId: watcher.machineInstallationId,
            installationKeyFingerprint: fingerprint, ...(xWingFingerprint ? { installationXWingKeyFingerprint: xWingFingerprint } : {}) };

        // Read a fresh Environment revision for each explicit attempt, including Retry.
        const read = await createDeploymentReadTransport(lifetime).readEnvironment(
            { ...lifetime.scope, projectSourceId: environment.projectSourceId }, environment.environmentId, { signal });
        if (!read.ok) {
            const { code, retryable, ...failure } = read.failure;
            throw new HappyError(code, retryable, { ...failure, code });
        }
        if (!read.value.content) unavailable('deployment_content_unavailable');
        if (read.value.content.savedHealthWatcherPins?.some(existing =>
            existing.machineId === pin.machineId && existing.installationId === pin.installationId
            && existing.installationKeyFingerprint === pin.installationKeyFingerprint
            && existing.installationXWingKeyFingerprint === pin.installationXWingKeyFingerprint)) return;
        const result = await createDeploymentActions(lifetime, environment.projectSourceId)
            .updateEnvironment(read.value.environment, { savedHealthWatcherPin: pin }, { signal });
        if (!result.ok) throw new HappyError(result.error, true, { code: result.error, details: result });
    } finally {
        account.dispose();
    }
}
