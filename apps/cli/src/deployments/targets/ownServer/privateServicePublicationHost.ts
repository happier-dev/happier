import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentNativeCleanupWarningV1 } from '@happier-dev/protocol/deployments/deploymentReceiptResultV1';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { logger } from '@/ui/logger';
import { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveMachineEffectCli } from '@/machines/adminAccess/machineEffectCli';
import type { DomainNativeSetupForHost } from './ownServerDomainNative';
import type { OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';
import { privateServicePublicationBindings } from './privateServicePublication';
import { requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';

const unavailable = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };

/** After an address or an app is gone, Happier's firewall stops letting its ports
 * through. The firewall owner derives what stays open from what is served now. The
 * removal is already done, so a refusal is named beside it and never undoes it. */
export async function withdrawFirewallPermitForHost(input: Readonly<{
    captureNativeSetup?: () => DomainNativeSetupForHost; machineId: string; installationId: string;
    operationId: string; actionId: string; signal?: AbortSignal;
    isNeeded?: () => Promise<boolean>;
}> & Pick<Parameters<NonNullable<DomainNativeSetupForHost['settleCaddyFirewall']>>[0], 'privateWorkloadBindings' | 'runNative'>,
): Promise<Extract<DeploymentNativeCleanupWarningV1['code'], 'firewall_permit_removal_failed'> | undefined> {
    try {
        const setup = input.captureNativeSetup?.();
        const settle = setup?.settleCaddyFirewall;
        if (!settle || await setup.isFirewallOn?.() === false || await input.isNeeded?.() === false) return undefined;
        const desired = await setup.readDesired();
        if (desired.status !== 'ready') return unavailable('required_fact_unavailable');
        const { machineId, installationId, operationId, signal, privateWorkloadBindings, runNative } = input;
        await machineNativeEffectAdmission.run({ operation: { operationId, kind: input.actionId, ...(signal ? { signal } : {}) },
            keys: [{ kind: 'machineSetup' }] }, native => settle({ machineId, installationId, operationId, native, signal, runNative,
                basis: { kind: 'setup', machineId, desiredRevision: desired.policy.revision }, caddy: {},
                caddyObservation: { privateNetworks: [...setup.readPrivateNetworks?.() ?? []] },
                ...(privateWorkloadBindings ? { privateWorkloadBindings } : {}),
                elevation: { ...setup.elevation, installationId, ...resolveMachineEffectCli() } }));
        return undefined;
    } catch (error) {
        logger.warnLocalFile('[Deployment] Firewall still lets a removed address through',
            projectActionFailureCauseV1(error, 'deployment.firewall.withdraw', { allowUnknownErrorCode: false }));
        return 'firewall_permit_removal_failed';
    }
}

/** The installed Action host lends its existing setup/elevation and requester read ports. */
export function createPrivateServicePublicationSettlementForHost(host: Pick<OwnServerDeploymentTargetHostInput,
    'credentials' | 'serverHttpBaseUrl' | 'machineId'> & Readonly<{
        captureNativeSetup?(): DomainNativeSetupForHost;
        readMachine?: (machineId: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<import('@/api/types').Machine | null>;
    }>): NonNullable<OwnServerDeploymentTargetHostInput['settlePrivateWorkloadFirewall']> {
    return async (request, input) => {
        const exported = requireOpenedDeploymentEnvironmentForHost(input.environment).content.ownServer?.serviceExports ?? [];
        const machine = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => request.context.externalActionExecutionAuthorization
            ? ApiClient.getRequesterMachine(host.machineId, { authorization: request.context.externalActionExecutionAuthorization,
                signal: input.signal, effectActionId: request.actionId })
            : host.readMachine
                ? host.readMachine(host.machineId, { signal: input.signal })
                : ApiClient.create(host.credentials).then(api => api.getMachine(host.machineId, { signal: input.signal })));
        const privateNetworks = machine?.daemonState?.reachability?.privateNetworks ?? [];
        const privateWorkloadBindings = privateServicePublicationBindings({ environmentId: input.environment.environment.id,
            exports: exported, services: input.render.review.services, privateNetworks });
        const setup = host.captureNativeSetup?.();
        if (!setup?.settlePrivateWorkloadFirewall) return unavailable('private_scope_unenforceable');
        const desired = await setup.readDesired();
        if (desired.status !== 'ready') return unavailable('required_fact_unavailable');
        await setup.settlePrivateWorkloadFirewall({ machineId: host.machineId, installationId: input.installationId,
            operationId: input.context.operation.operationId,
            basis: { kind: 'setup', machineId: host.machineId, desiredRevision: desired.policy.revision },
            privateWorkloadBindings, privateNetworks, native: input.context,
            elevation: { ...setup.elevation, installationId: input.installationId, ...resolveMachineEffectCli() },
            signal: input.signal, runNative: async command => {
                const result = await input.docker.run(command.args, command.signal ?? input.signal, command.inputBytes);
                return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
            } });
    };
}
