import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { AdmittedFiniteTransferCarrierV1 } from '@happier-dev/protocol/socketRpc';
import { IrohEndpointDescriptorV1Schema } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { resolvePeerRouteFeatureId } from '@happier-dev/protocol/machines/peer/mediation/routeFeature';

import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readAvailableMachineIrohEndpointAuthority } from '@/app/machines/machineStateGuards';
import { mintDirectRouteGrantV2, resolvePeerMediationGrantSigningConfig } from './mintDirectRouteGrantV1';

type AdmittedMachineIdentity = Pick<SocketRpcMachineAdmissionContextV1, 'machineId' | 'installationId' | 'custodianAccountId'>;

/** The caller owns operation admission. The receiver initiates the carrier to the exporter. */
export async function mintAdmittedFiniteTransferCarrier(
    { exporter, receiver, carrierPublicKey }: Readonly<{
        exporter: AdmittedMachineIdentity;
        receiver: AdmittedMachineIdentity;
        carrierPublicKey: string;
    }>,
): Promise<AdmittedFiniteTransferCarrierV1 | undefined> {
    if (exporter.machineId === receiver.machineId) return undefined;
    const flowKind = 'bounded_transfer';
    const routeKind = 'iroh_peer';
    const env = await readHomeEffectiveEnv();
    if (!isServerFeatureEnabledForRequest(resolvePeerRouteFeatureId({ flowKind, routeKind }), env)) return undefined;
    const nowMs = Date.now();
    const signing = resolvePeerMediationGrantSigningConfig(env, nowMs);
    if (!signing.ok) return undefined;

    const [exporterEndpoint, receiverEndpoint] = await Promise.all([
        readAvailableMachineIrohEndpointAuthority({ machineId: exporter.machineId, accountId: exporter.custodianAccountId, installationId: exporter.installationId }),
        readAvailableMachineIrohEndpointAuthority({ machineId: receiver.machineId, accountId: receiver.custodianAccountId, installationId: receiver.installationId }),
    ]);
    if (!exporterEndpoint || !receiverEndpoint) return undefined;
    const { revision: _revision, ...descriptor } = exporterEndpoint;
    const endpoint = IrohEndpointDescriptorV1Schema.parse(descriptor);
    const minted = mintDirectRouteGrantV2({
        accountId: exporter.custodianAccountId,
        machineId: exporter.machineId,
        flowKind,
        routeKind,
        endpointFingerprint: endpoint.endpointId,
        scope: { kind: 'bounded_transfer', mode: 'carrier' },
        iroh: {
            operationKind: 'finite_transfer',
            initiator: { kind: 'machine', machineId: receiver.machineId, endpointId: receiverEndpoint.endpointId },
            target: { machineId: exporter.machineId, endpointId: endpoint.endpointId },
        },
        ephemeralPublicKeyBase64Url: carrierPublicKey,
        nowMs,
        ttlMs: DIRECT_ROUTE_GRANT_TTL_MS.finiteTransferCarrier,
        serverGateEnabled: true,
        signingKey: { keyId: signing.keyId, secretKey: signing.secretKey, expiresAt: signing.capability.expiresAt },
    });
    return minted.ok ? { endpoint, grant: minted.grant } : undefined;
}
