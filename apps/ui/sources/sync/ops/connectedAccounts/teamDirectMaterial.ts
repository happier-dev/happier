import { resolveAccountContentSecretKey, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createTeamCredentialDirectMaterialClient } from '@happier-dev/protocol/teams/credentials/directMaterialOpenerV1';
import { teamCredentialDirectMaterialPathV1, TeamCredentialDirectMaterialMineResponseV1Schema } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialResourceErrorV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { ServerFetch } from '@/sync/http/client';

/**
 * The member's app reading Team material shared with them directly: physical app IO and this person's
 * Account keys for the one Protocol opener. Transport failures pass through with their own cause.
 */
export function createUiTeamDirectMaterialClient(input: Readonly<{
    request: ServerFetch;
    /** Every caller names it: a plain Account has no encryption keys to open with. */
    accountMode: 'plain' | 'e2ee' | undefined;
    headers?: Readonly<Record<string, string>>;
    readOwnerMaterial(): Promise<AccountScopedContentCryptoMaterial>;
}>) {
    return createTeamCredentialDirectMaterialClient({
        async fetchCurrent({ teamId, signal, ...request }) {
            if (teamId === undefined) return { ok: false, reason: 'access_removed' };
            const response = await input.request(
                teamCredentialDirectMaterialPathV1({ teamId, resourceId: request.resourceId }),
                { method: 'POST', headers: { 'Content-Type': 'application/json', ...input.headers }, body: JSON.stringify(request), signal },
                { includeAuth: true, retry: 'none' });
            const body: unknown = await response.json();
            if (!response.ok) {
                const refusal = TeamCredentialResourceErrorV1Schema.safeParse(body);
                if (!refusal.success) throw new Error(`Team credential read failed (${response.status})`);
                return { ok: false, operationError: refusal.data };
            }
            const current = TeamCredentialDirectMaterialMineResponseV1Schema.parse(body);
            if (current.status === 'unavailable') return { ok: false, reason: current.reason };
            const { status: _status, ...ready } = current;
            return { ok: true, ...ready };
        },
        async readRecipientEncryptionMaterial(_signal, format) {
            if (input.accountMode === 'plain') return { mode: 'plain' };
            const material = await input.readOwnerMaterial();
            if (format !== 'encrypted-other') {
                return material.type === 'contentRoot' ? { mode: 'e2ee_unavailable' }
                    : { mode: 'e2ee', secretKeyOrSeed: resolveAccountContentSecretKey(material) };
            }
            if (!material.contentRoot) return { mode: 'e2ee_unavailable' };
            const seed = deriveAccountXWingSeedV1(material.contentRoot);
            try {
                const kem = await loadXWingDraft11();
                return { mode: 'e2ee', other: { recipient: await createXWingDraft11Recipient(seed), kem } };
            } finally {
                seed.fill(0);
            }
        },
    });
}
