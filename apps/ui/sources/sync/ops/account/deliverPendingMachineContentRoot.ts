import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildMachineContentRootUpgradePathV1, MachineContentRootUpgradeStateV1Schema } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { runSessionDataKeyPreparationDetached } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass';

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

/** Handle exact pending Machine changes from the current interactive recovery holder. */
export async function deliverPendingMachineContentRoots(scope: DeliveryScope): Promise<void> {
    const { credentials, request, signal } = scope;
    if (!scope.isCurrent() || signal?.aborted || !('secret' in credentials) || readAccountE2eeCustody(credentials) !== 'active') return;
    const token = parseTokenPayload(credentials.token);
    if (token.sub !== scope.accountId || !token.extras || typeof token.extras !== 'object'
        || !('sid' in token.extras) || typeof token.extras.sid !== 'string' || !token.extras.sid) return;
    const homeId = resolvePortableServerIdentityForRoutingId(scope.serverId);
    if (!homeId) return;

    const headers = { Authorization: `Bearer ${credentials.token}` };
    for (const machineId of scope.machineIds) {
        if (!scope.isCurrent() || signal?.aborted) return;
        const key = JSON.stringify([homeId, scope.accountId, 'machine-root-delivery', machineId, token.extras.sid, scope.generation]);
        await runSessionDataKeyPreparationDetached(key, async () => {
            const path = buildMachineContentRootUpgradePathV1(machineId);
            const pending = await request(path, { headers, signal }, { includeAuth: false });
            if (pending.status === 403 || pending.status === 409 || !scope.isCurrent() || signal?.aborted) return;
            if (!pending.ok) throw new Error(`Machine content-root request read failed (${pending.status})`);
            const state = MachineContentRootUpgradeStateV1Schema.parse(await pending.json());
            const recoverySecret = decodeBase64(credentials.secret);
            try {
                const operation = await preparePendingMachineContentRootDeliveryV1({
                    state, homeId, accountId: scope.accountId, machineId, recoverySecret, randomBytes: getRandomBytes,
                });
                if (!operation || !scope.isCurrent() || signal?.aborted) return;
                const delivered = await request(path, {
                    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify(operation), signal,
                }, { includeAuth: false });
                if (!delivered.ok && delivered.status !== 403 && delivered.status !== 409) {
                    throw new Error(`Machine content-root delivery failed (${delivered.status})`);
                }
            } finally {
                recoverySecret.fill(0);
            }
        });
    }
}
