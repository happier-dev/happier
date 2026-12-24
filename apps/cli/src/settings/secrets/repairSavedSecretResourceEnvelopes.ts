import { fetchServerFeaturesSnapshot, readAuthenticatedServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import axios from '@/api/client/credentialAxios';

import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { SavedSecretResourceEnvelopeCensusRequestV1Schema, SavedSecretResourceEnvelopeCensusResponseV1Schema,
    type SavedSecretResourceEnvelopeCensusRecipientV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SavedSecretResourceEnvelopeRepairInputV1Schema, SavedSecretResourceEnvelopeRepairOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceRecipientEnvelopesV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { readItemShareAdmissions } from '@/api/client/readShareRecord';
import { getRandomBytes } from '@/api/encryption';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { readSavedSecretCatalogForOperation } from './savedSecretCatalogRead';
import type { SavedSecretOperationContextV1 } from './savedSecretOperationContext';

export type SavedSecretRecipientPreparation = Readonly<{ preparation?: Readonly<{ status: 'pending' }> }>;
const PENDING: SavedSecretRecipientPreparation = { preparation: { status: 'pending' } };

/** Existing resource census/repair transport, using the same owed-ready custody decision as the UI. */
export async function repairSavedSecretResourceEnvelopesForOperation(input: Readonly<{
    credentials: StoredCredentials; expectedScopeKey: string; resourceId: string; expectedRevision: number;
    signal?: AbortSignal; assertCurrent(): Promise<void>;
    operationContext?: SavedSecretOperationContextV1;
}>): Promise<SavedSecretRecipientPreparation> {
    await input.assertCurrent();
    const snapshot = await readSavedSecretCatalogForOperation({ expectedScopeKey: input.expectedScopeKey,
        references: [{ ref: formatSharedSavedSecretRefV1(input.resourceId) }], refreshCatalog: true,
        predecessor: 'exclude', signal: input.signal,
        ...(input.operationContext ? { operationContext: input.operationContext } : {}),
    });
    await input.assertCurrent();
    const resource = snapshot.savedSecretResources?.find(row => row.resourceId === input.resourceId);
    if (!resource || resource.revision !== input.expectedRevision || resource.encryptionMode !== 'e2ee' || !resource.resourceDataKey) return PENDING;
    const resourceDataKey = new Uint8Array(resource.resourceDataKey);
    try {
        const base = input.operationContext?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
        const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials.token}` };
        const recipients: SavedSecretResourceEnvelopeCensusRecipientV1[] = [];
        let cursor: string | undefined;
        do {
            await input.assertCurrent();
            const request = bindHomeDomainHttpRequestV1({
                transport: { method: 'GET', path: '/v1/account/saved-secrets/resources/envelope-census' },
                inputSchema: SavedSecretResourceEnvelopeCensusRequestV1Schema,
                input: { resourceId: input.resourceId, ...(cursor ? { cursor } : {}), limit: 100 },
            });
            const response = await axios.get(`${base}${request.path}`, { headers, signal: input.signal, validateStatus: () => true });
            await input.assertCurrent();
            if (response.status !== 200) return PENDING;
            const census = SavedSecretResourceEnvelopeCensusResponseV1Schema.parse(response.data);
            if (census.resourceId !== input.resourceId || census.revision !== input.expectedRevision) return PENDING;
            recipients.push(...census.recipients);
            cursor = census.nextCursor ?? undefined;
        } while (cursor);
        const homeId = readAuthenticatedServerIdentityIdFromFeaturesSnapshot(await fetchServerFeaturesSnapshot({
            serverUrl: base, token: input.credentials.token, signal: input.signal,
        }));
        const accountId = readAccountIdFromToken(input.credentials.token);
        if (!accountId) return PENDING;
        const admits = (await readItemShareAdmissions({ credentials: input.credentials, serverBaseUrl: base,
            signal: input.signal }, 'saved_secret'))(input.resourceId);
        const keyEnvelopes = await sealSavedSecretResourceRecipientEnvelopesV1({
            recipients, resourceDataKey, randomBytes: getRandomBytes, homeId, purpose: 'saved-secret', admits,
            actor: accountId ? { accountId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(input.credentials) } : null,
        });
        const delivered = new Set(keyEnvelopes.map(envelope => envelope.recipientAccountId));
        const waiting = recipients.some(({ account, envelopeStatus }) => envelopeStatus !== 'prepared'
            && account.accountId !== accountId && !delivered.has(account.accountId));
        if (keyEnvelopes.length === 0) return waiting ? PENDING : {};
        await input.assertCurrent();
        const repair = SavedSecretResourceEnvelopeRepairInputV1Schema.parse({ resourceId: input.resourceId,
            expectedRevision: input.expectedRevision, keyEnvelopes });
        const response = await axios.post(`${base}/v1/account/saved-secrets/resources/envelopes/repair`, repair,
            { headers, signal: input.signal, validateStatus: () => true });
        if (response.status !== 200) return PENDING;
        SavedSecretResourceEnvelopeRepairOutputV1Schema.parse(response.data);
        return waiting ? PENDING : {};
    } finally { resourceDataKey.fill(0); }
}
