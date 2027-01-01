import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildMachineContentRootUpgradePathV1, readMachineContentRootUpgradeStateV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { prepareMissingMachineInstallationBindingV1, preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { runSessionDataKeyPreparationDetached } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass';

import { readTokenSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { ServerFetch } from '@/sync/http/client';
import { parseTokenPayload } from '@/utils/auth/parseToken';

type DeliveryScope = Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    accountId: string;
    generation: number;
    request: ServerFetch;
    machineIds: readonly string[];
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>;

/**
 * Handle exact pending Machine changes from the current interactive recovery holder. A pending request this
 * device should answer but can't is thrown, so the caller reports it instead of leaving the Machine waiting unseen.
 */
export async function deliverPendingMachineContentRoots(scope: DeliveryScope): Promise<void> {
    const { credentials, request, signal } = scope;
    if (!scope.isCurrent() || signal?.aborted || !('secret' in credentials) || readAccountE2eeCustody(credentials) !== 'active') return;
    const token = parseTokenPayload(credentials.token);
    const signInId = readTokenSignInId(token);
    if (token.sub !== scope.accountId || !signInId) {
        throw new Error('Machine content-root delivery could not start: this sign-in does not identify the Account');
    }
    const homeId = resolvePortableServerIdentityForRoutingId(scope.serverId);
    if (!homeId) throw new Error('Machine content-root delivery could not start: the Home identity is unknown');

    const headers = { Authorization: `Bearer ${credentials.token}` };
    for (const machineId of scope.machineIds) {
        if (!scope.isCurrent() || signal?.aborted) return;
        const key = JSON.stringify([homeId, scope.accountId, 'machine-root-delivery', machineId, signInId, scope.generation]);
        await runSessionDataKeyPreparationDetached(key, async () => {
            const path = buildMachineContentRootUpgradePathV1(machineId);
            const pending = await request(path, { headers, signal }, { includeAuth: false });
            if (pending.status === 403 || pending.status === 409 || !scope.isCurrent() || signal?.aborted) return;
            if (!pending.ok) throw new Error(`Machine content-root request read failed (${pending.status})`);
            const state = readMachineContentRootUpgradeStateV1(await pending.json());
            const recoverySecret = decodeBase64(credentials.secret, 'base64url');
            try {
                const input = { state, homeId, accountId: scope.accountId, machineId, recoverySecret, randomBytes: getRandomBytes };
                for (const prepare of [prepareMissingMachineInstallationBindingV1, preparePendingMachineContentRootDeliveryV1]) {
                    if (!scope.isCurrent() || signal?.aborted) return;
                    const operation = await prepare(input);
                    if (!scope.isCurrent() || signal?.aborted) return;
                    if (!operation && prepare === preparePendingMachineContentRootDeliveryV1 && state.slot?.phase === 'pending') {
                        throw new Error('Machine content-root delivery refused: the pending request does not match this recovery key');
                    }
                    if (!operation) continue;
                    const delivered = await request(path, {
                        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                        body: JSON.stringify(operation), signal,
                    }, { includeAuth: false });
                    if (!delivered.ok && delivered.status !== 403 && delivered.status !== 409) {
                        throw new Error(`Machine content-root delivery failed (${delivered.status})`);
                    }
                }
            } finally {
                recoverySecret.fill(0);
            }
        }, { startAfterInFlight: true });
    }
}
