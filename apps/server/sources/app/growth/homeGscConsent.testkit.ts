import { randomUUID } from 'node:crypto';
import { gscServiceRef, GSC_OAUTH_SCOPE } from '@happier-dev/plugins-seo/identity';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { expect } from 'vitest';

import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { db } from '@/storage/db';

export async function provisionHomeGscConsent(accountId: string) {
    const ref = { service: gscServiceRef, accountId: 'gsc-one' };
    const created = await mutateQualifiedConnectedServiceCredential({ accountId, ref,
        expectedCredentialRevision: null, authenticationModeId: 'oauth',
        content: { t: 'plain', v: { v: 1, values: { oauthClientId: 'gsc-client', refreshToken: 'old-refresh',
            accessToken: 'expired-token', expiresAtMs: '1' } } },
        metadata: { scopes: [GSC_OAUTH_SCOPE],
            providerIdentity: { accountId: ref.accountId } },
    });
    expect(created.status).toBe('written');
    const qualifiedId = randomUUID();
    await db.savedSecretResource.create({ data: { id: qualifiedId, ownerAccountId: accountId,
        displayName: 'Search Console OAuth', kind: 'token', encryptionMode: 'plain', revision: 1,
        storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', qualifiedId, 'v1'],
            content: { t: 'plain', v: { v: 3, name: 'Search Console OAuth', kind: 'token',
                source: { kind: 'qualified-connected-account', ref },
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        }),
    } });
    return { ref, secret: { resourceId: qualifiedId, revision: 1 } };
}
