import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SYSTEM_TASK_PROTOCOL_VERSION, type SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import { getRelayAccessProviderDescriptor, parseRelayAccessConfig, type RelayAccessConfig } from '@happier-dev/cli-common/relayAccess/catalog';
import type { RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';

import { t } from '@/text';

import { buildRelayAccessTailscaleSecureAccessSystemTaskSpec as buildTailscaleSecureAccessRelayAccessSystemTaskSpec } from './buildRelayAccessTailscaleSecureAccessSystemTaskSpec';
import { normalizeTailscaleSecureAccessTaskTarget } from '@happier-dev/protocol/system/tasks/tailscaleSecureAccessTaskContract';

export function buildRelayAccessStatusSystemTaskSpec(params: Readonly<{
    target?: RelayAccessTaskTarget;
}> = {}): SystemTaskSpec {
    return {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind: 'relay.access.status.v1',
        params: {
            target: normalizeTailscaleSecureAccessTaskTarget(params.target),
        },
    };
}

export function buildRelayAccessDisableSystemTaskSpec(params: Readonly<{
    target?: RelayAccessTaskTarget;
}> = {}): SystemTaskSpec {
    return {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind: 'relay.access.disable.v1',
        params: {
            target: normalizeTailscaleSecureAccessTaskTarget(params.target),
        },
    };
}

export function buildRelayAccessConfigureSystemTaskSpec(params: Readonly<{
    target?: RelayAccessTaskTarget;
    config: RelayAccessConfig;
    upstreamUrl?: string | null;
}>): SystemTaskSpec {
    const upstreamUrl = typeof params.upstreamUrl === 'string' ? params.upstreamUrl.trim() : '';
    const config = parseRelayAccessConfig(params.config);
    if (!config) throw new Error('invalid_access_provider_selection');
    return {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind: 'relay.access.configure.v1',
        params: {
            target: normalizeTailscaleSecureAccessTaskTarget(params.target),
            ...(upstreamUrl ? { upstreamUrl } : {}),
            config,
        },
    };
}

export function buildRelayAccessExecutionSystemTaskSpec(params: Readonly<{
    target?: RelayAccessTaskTarget;
    config: RelayAccessConfig;
    upstreamUrl?: string | null;
}>): SystemTaskSpec {
    const target = params.target ?? { kind: 'local' as const };
    const config = parseRelayAccessConfig(params.config);
    if (!config) throw new Error('invalid_access_provider_selection');
    const descriptor = getRelayAccessProviderDescriptor(config.provider);
    const upstreamUrl = params.upstreamUrl ?? '';
    if (descriptor.requiresUpstreamUrl && !upstreamUrl.trim()) {
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'invalid_access_provider_selection',
            error: t('settings.relayAccess.missingUpstreamUrl'),
            effectAttempted: false,
        });
    }
    if (descriptor.homeSetupTaskKind === 'secureAccess.tailscale.v1') {
        return buildTailscaleSecureAccessRelayAccessSystemTaskSpec({
            providerId: descriptor.id,
            upstreamUrl,
            target,
        });
    }

    return buildRelayAccessConfigureSystemTaskSpec({ ...params, config });
}
