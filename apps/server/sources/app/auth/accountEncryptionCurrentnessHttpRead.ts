import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
    ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';

/** Match only the signed mode read and the exact owner seal-recipient read. */
export function isAccountEncryptionCurrentnessHttpRead(
    proof: Readonly<{ method: string; path: string; body?: unknown; routeInput?: unknown }>,
): boolean {
    if (proof.method.toUpperCase() !== 'GET' || proof.body !== undefined) return false;
    const seal = proof.path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;
    if (!seal && proof.path !== ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return false;
    return proof.routeInput === undefined || pluginJsonValuesEqual(proof.routeInput, seal ? { recipient: ACCOUNT_ENCRYPTION_SEAL_RECIPIENT_V1 } : {});
}
