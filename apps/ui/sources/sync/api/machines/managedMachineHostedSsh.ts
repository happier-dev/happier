import { ManagedMachineControllerError, type ManagedReconciliationEnrollmentContext } from '@happier-dev/cli-common/machines/managed';
import { MANAGED_HOSTED_SSH_PATH_V1, ManagedErrorV1Schema, ManagedHostedSshEventV1Schema,
    type ManagedControllerCurrentnessV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { approveRemoteMachinePairing } from '@/auth/enrollment/approveRemoteMachinePairing';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';

export function usesUiManagedHostedSsh(host: 'browser' | 'native',
    provisioner: Pick<MachineProvisionerContributionV1, 'hostedController' | 'browserReachable' | 'bootstrapTransport'>): boolean {
    return host === 'browser' && provisioner.hostedController === true
        && provisioner.browserReachable === true && !provisioner.bootstrapTransport;
}

/** Reuse the captured Account transport and ordinary present-user pairing. */
export function createUiManagedHostedSsh(account: LazyActionAccountContext, signal?: AbortSignal) {
    const request = async (input: unknown) => {
        const response = await account.request(MANAGED_HOSTED_SSH_PATH_V1, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input), signal,
        }, { includeAuth: true, retry: 'none' });
        if (!response.ok) {
            const refusal = ManagedErrorV1Schema.safeParse(await response.json().catch(() => undefined));
            if (refusal.success) throw new ManagedMachineControllerError(refusal.data.code);
            throw new ManagedMachineControllerError(response.status === 404 ? 'controller_unavailable' : 'managed_request_failed');
        }
        return response;
    };
    const channel = resolvePreferredPublicReleaseRingLabelForCurrentApp();
    return {
        async preflight(correlation: ManagedControllerCurrentnessV1) {
            if (channel === 'alpha') throw new ManagedMachineControllerError('unsupported');
            const response = await request({ phase: 'preflight', correlation });
            const body = await response.json().catch(() => null);
            if (body?.status !== 'ready') throw new ManagedMachineControllerError('managed_response_invalid');
        },
        async enroll(enrollment: ManagedReconciliationEnrollmentContext): Promise<string> {
            const target = await account.resolveHomeTarget();
            if (target.homeServerIdentityId !== enrollment.correlation.homeId) {
                throw new ManagedMachineControllerError('enrollment_retired');
            }
            const response = await request({ phase: 'bootstrap', correlation: enrollment.correlation, channel });
            if (!response.body) throw new ManagedMachineControllerError('managed_response_invalid');
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const framer = createUsageNdjsonFramer();
            try {
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) break;
                    for (const line of framer.write(decoder.decode(chunk.value, { stream: true }))) {
                        const event = ManagedHostedSshEventV1Schema.parse(JSON.parse(line));
                        if (event.kind === 'refused') throw new ManagedMachineControllerError(event.code);
                        if (event.kind === 'complete') return event.machineId;
                        if (event.homeServerIdentityId !== target.homeServerIdentityId) {
                            throw new ManagedMachineControllerError('enrollment_retired');
                        }
                        await approveRemoteMachinePairing({ ...event, relayedByHome: true,
                            parsed: { homeTarget: target, relay: { relayUrl: target.canonicalAuthUrl } },
                            credentials: account.credentials, signal,
                        });
                    }
                }
                throw new ManagedMachineControllerError('managed_response_invalid');
            } finally {
                await reader.cancel().catch(() => {});
                reader.releaseLock();
            }
        },
    };
}
