import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@happier-dev/protocol/spawnSession';

import type { RunnerDaemonProviderTransitionPreparationV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { assertProviderBindingHandoffMatchesSelection } from '@/plugins/runtime/providerBindings/handoff';
import { isSessionControlEnvKey } from '@/session/runtime/control/sessionControlEnvironment';

import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';

type ProviderLaunchInput = Parameters<typeof prepareDaemonProviderLaunch>[0];

/** Prepare the Provider material a retained runner will use for a fresh native client. */
export async function prepareRunnerProviderTransition(
    input: ProviderLaunchInput & Readonly<{
        memberLaunch: boolean;
        ordinaryNativeHome?: string;
        isolatedNativeHomeSourceRoot?: string | null;
        connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1;
    }>,
): Promise<RunnerDaemonProviderTransitionPreparationV1> {
    const prepared = await prepareDaemonProviderLaunch({ ...input, externalDeploymentOnly: true });
    if (!prepared.ok) {
        const { errorCode, errorDetail } = prepared.result;
        if (errorDetail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.PROVIDER_ERROR) {
            throw errorDetail.providerError;
        }
        const launchError = errorDetail?.kind === SPAWN_SESSION_ERROR_DETAIL_KINDS.LAUNCH_ERROR ? errorDetail : undefined;
        throw new PluginError({
            code: launchError?.code ?? errorCode,
            message: 'The Agent launch prerequisites could not be prepared',
            ...(launchError?.failureCause?.actionCause ? { failureCause: launchError.failureCause.actionCause } : {}),
            ...(launchError?.failureCause ? { retryable: launchError.failureCause.retryable } : {}),
        });
    }
    if (prepared.managedPurpose) {
        const purpose = prepared.managedPurpose;
        if (!sameStrictJsonValue(purpose.connectedAccountBinding, input.connectedAccountBinding)) {
            throw createProviderErrorV1('provider_binding_changed');
        }
        const materialized = await purpose.materialize(
            { kind: 'session', sessionId: input.normalizedExistingSessionId },
            undefined,
            input.isolatedNativeHomeSourceRoot,
        );
        if (!materialized.ok) throw materialized.error;
        input.launchResourceScope.register(materialized.cleanup);
        if (input.memberLaunch && materialized.memberNativeConfig) {
            // Member-owned native file staging belongs to the member launch owner.
            throw createProviderErrorV1('provider_switch_unsupported');
        }
        const current = await materialized.revalidateBeforeCommit(input.signal);
        if (!current.ok) throw current.error;
        input.signal?.throwIfAborted();
        input.launchResourceScope.transfer();
        return {
            handoff: {
                v: 1,
                materialization: materialized.providerBinding.materialization,
                providerBinding: materialized.providerBinding,
                selection: purpose.selection,
                connectedAccountBinding: purpose.connectedAccountBinding,
            },
            environmentOverlay: materialized.environmentOverlay.filter(entry => !isSessionControlEnvKey(entry.name)),
            additionalRedactionValues: [...materialized.additionalRedactionValues],
        };
    }
    const attempt = prepared.attempt;
    if (!attempt || !('materializeAfterHooks' in attempt)) {
        // A live runner can re-open an admitted managed binding. A different
        // managed connection still requires its own startup authority.
        throw createProviderErrorV1('provider_switch_unsupported');
    }
    if (input.memberLaunch && attempt.authorization.sessionBindingMetadata.materialization === 'configFile') {
        // Member-owned native file staging belongs to the member launch owner.
        throw createProviderErrorV1('provider_switch_unsupported');
    }
    const materialized = await attempt.materializeAfterHooks(
        input.normalizedExistingSessionId,
        input.isolatedNativeHomeSourceRoot,
    );
    if (!materialized.ok) throw materialized.error;
    const { launchMaterialization, providerEnvironmentOverlay } = materialized.materialization;
    const current = await attempt.revalidateBeforeCommit(input.signal);
    if (!current.ok) throw current.error;
    input.signal?.throwIfAborted();
    const handoff = {
        v: 1 as const,
        materialization: launchMaterialization,
        sessionBindingMetadata: materialized.sessionBindingMetadata,
    };
    const selection = input.modelSelection?.ref;
    assertProviderBindingHandoffMatchesSelection({
        handoff,
        ...(selection && 'providerConnectionId' in selection ? { selection } : {}),
    });
    const preparation = {
        handoff,
        ...(input.ordinaryNativeHome && launchMaterialization.kind === 'spawnEnv' && launchMaterialization.nativeSignInStandInEnvKeys
            ? { ordinaryNativeHome: input.ordinaryNativeHome } : {}),
        environmentOverlay: providerEnvironmentOverlay.filter(entry => !isSessionControlEnvKey(entry.name)),
        additionalRedactionValues: [...materialized.redactionLease.values()],
    };
    input.launchResourceScope.register(attempt.takeCleanupOnExit());
    input.launchResourceScope.transfer();
    return preparation;
}
