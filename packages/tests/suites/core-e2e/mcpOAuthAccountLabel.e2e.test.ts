import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import {
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    AccountApiTokensListActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { PrivateLabelBindingV1, PrivateLabelReadPolicyV1, PrivateLabelReadV1, PrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { PrivateLabelRecipientCensusOwnerV1 } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const clientId = 'https://connect-label-fixture.example.test/client.json';
const clientName = 'Label fixture assistant';
const callback = 'http://127.0.0.1:9/mcp/callback';
const run = createRunDirs({ runLabel: 'core' });

// The App keeps its own compiler alias program; only this structural port crosses it.
const encryptionPath = '../../../../apps/ui/sources/sync/encryption/encryption';
const labelClientPath = '../../../../apps/ui/sources/sync/ops/privateLabels/privateLabelClient';
type AppEncryption = Readonly<{
    readOwnAccountXWingPublicKey(): Promise<Uint8Array | null | undefined>;
    decryptEncryptionKey(encrypted: string, scope: Readonly<{
        accountId: string; dataKeyPurpose: 'private-label'; workClass: 'interactive';
    }>): Promise<Uint8Array | null>;
}>;
type AppEncryptionModule = Readonly<{ Encryption: Readonly<{
    createFromContentKeyPair(params: { publicKey: Uint8Array; machineKey: Uint8Array; contentRoot?: Uint8Array }): Promise<AppEncryption>;
}> }>;
type AppLabelClientModule = Readonly<{
    createPrivateLabelClientForAccountContext(context: Readonly<{
        accountId: string;
        homeId?: string | null;
        isCurrent: () => boolean;
        resolveContentEncryptionMode: () => Promise<'plain' | 'e2ee' | null>;
        request: (path: string, init: RequestInit) => Promise<Readonly<{ ok: boolean; body: unknown }> | null>;
        readXWingPublicKey: () => Promise<Uint8Array | null | undefined>;
        decryptEncryptionKey: (encryptedDataKey: string) => Promise<Uint8Array | null>;
    }>): Readonly<{
        seal(input: Readonly<{ owner: PrivateLabelRecipientCensusOwnerV1; binding: PrivateLabelBindingV1; value: string }>): Promise<PrivateLabelStoredV1 | null>;
        open(input: Readonly<{
            binding: PrivateLabelBindingV1; readPolicy: PrivateLabelReadPolicyV1;
            label: PrivateLabelReadV1 | PrivateLabelStoredV1 | null | undefined;
        }>): Promise<string | null>;
    }>;
}>;

/**
 * Home writes the default label of an OAuth-issued connection itself. The person's app must open it
 * with the same Account material it uses for labels it sealed, or Manage cannot show the connection.
 */
describe('OAuth connection label on an encrypted Account', () => {
    let home: Awaited<ReturnType<typeof startServerLight>> | undefined;

    beforeAll(async () => {
        const port = await reserveAvailablePort();
        const preload = new URL('../../src/testkit/oauth/mcpConnectClientDocument.preload.mjs', import.meta.url).href;
        home = await startServerLight({
            testDir: run.testDir('mcp-oauth-account-label'),
            dbProvider: 'pglite',
            port,
            extraEnv: {
                HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
                NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`].filter(Boolean).join(' '),
                HAPPIER_TEST_MCP_CLIENT_DOCUMENT: JSON.stringify({ client_id: clientId, client_name: clientName, redirect_uris: [callback] }),
                HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
            },
        });
    });

    afterAll(async () => {
        await home?.stop();
    });

    it('opens the label Home sealed at code exchange with the same material that opens an app-sealed label', async () => {
        if (!home) throw new Error('Missing Home fixture');
        const baseUrl = home.baseUrl;
        const features = FeaturesResponseSchema.parse(await (await fetch(new URL('/v1/features', baseUrl))).json());
        const homeId = features.capabilities.serverIdentity.serverIdentityId;
        if (!homeId) throw new Error('Missing Home identity');
        const { auth } = await createPqEnrolledTestAccount(baseUrl, homeId);
        const accountId = readAccountIdFromToken(auth.token);
        if (!accountId) throw new Error('Missing Account identity');
        const bearer = { authorization: `Bearer ${auth.token}` };

        // Real authorize and code exchange; the app supplies no label, so Home seals the default one.
        const verifier = randomBytes(32).toString('base64url');
        const resource = `${baseUrl}/mcp`;
        const approved = await fetch(new URL('/oauth/mcp/authorize', baseUrl), {
            method: 'POST',
            headers: { ...bearer, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
                response_type: 'code', client_id: clientId, redirect_uri: callback, resource, scope: 'mcp:tools',
                code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
                decision: 'approve', grant: API_TOKEN_FULL_GRANT_V1,
            }),
        });
        expect(approved.status, await approved.clone().text()).toBe(200);
        const { code } = await approved.json() as { code: string };
        const exchanged = await fetch(new URL('/oauth/mcp/token', baseUrl), {
            method: 'POST',
            body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
                code, code_verifier: verifier, resource }),
        });
        expect(exchanged.status, await exchanged.clone().text()).toBe(200);
        const { token_id: tokenId } = await exchanged.json() as { token_id: string };

        // The browser's Account material: the same credential shape the web fixture installs.
        const credentials = buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' });
        if (!('encryption' in credentials) || !credentials.encryption) throw new Error('Missing Account key material');
        const { Encryption } = await import(encryptionPath) as AppEncryptionModule;
        const { createPrivateLabelClientForAccountContext } = await import(labelClientPath) as AppLabelClientModule;
        const encryption = await Encryption.createFromContentKeyPair({
            publicKey: decodeBase64(credentials.encryption.publicKey),
            machineKey: decodeBase64(credentials.encryption.machineKey),
            ...(credentials.encryption.contentRoot ? { contentRoot: decodeBase64(credentials.encryption.contentRoot) } : {}),
        });
        const labels = createPrivateLabelClientForAccountContext({
            accountId,
            homeId,
            isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee',
            request: async (path, init) => {
                const response = await fetch(new URL(path, baseUrl), { ...init, headers: { ...(init.headers as Record<string, string>), ...bearer } });
                return { ok: response.ok, body: await response.json().catch(() => null) };
            },
            readXWingPublicKey: async () => encryption.readOwnAccountXWingPublicKey(),
            decryptEncryptionKey: async (encryptedDataKey) => encryption.decryptEncryptionKey(encryptedDataKey, {
                accountId, dataKeyPurpose: 'private-label', workClass: 'interactive',
            }),
        });

        const listed = await fetch(new URL(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, baseUrl), {
            method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: '{}',
        });
        expect(listed.status).toBe(200);
        const row = AccountApiTokensListActionOutputV1Schema.parse(await listed.json()).tokens.find(token => token.tokenId === tokenId);
        if (!row) throw new Error('Home did not list the connection');
        const readPolicy = { kind: 'account-owned', contentEncryptionMode: 'e2ee' } as const;
        const binding = { entity: 'account_api_token', field: 'label', id: tokenId } as const;

        // Control: a label the app seals for this Account through Home's census, read back the same way.
        const controlBinding = { entity: 'account_api_token', field: 'label', id: randomUUID() } as const;
        const control = await labels.seal({ owner: { kind: 'account', accountId }, binding: controlBinding, value: 'Control label' });
        if (!control) throw new Error('The app could not seal a control label');
        const describeEnvelope = (label: PrivateLabelReadV1 | null) => {
            const envelope = label && label.content.t === 'encrypted' ? label.recipientEnvelope : null;
            if (!envelope) return { envelope: 'absent' };
            const bytes = decodeBase64(envelope.encryptedDataKey);
            return { tag: readEncryptedDataKeyEnvelopeV1Tag(bytes), bytes: bytes.length, fingerprint: envelope.recipientContentPublicKeyFingerprint };
        };
        const ownControl = control.recipients.find(recipient => recipient.accountId === accountId)?.envelope ?? null;
        const controlRead = { content: control.content, recipientEnvelope: ownControl } as PrivateLabelReadV1;
        const facts = { home: describeEnvelope(row.label as PrivateLabelReadV1), app: describeEnvelope(controlRead) };

        expect(await labels.open({ binding: controlBinding, label: controlRead, readPolicy }), JSON.stringify(facts)).toBe('Control label');
        expect(await labels.open({ binding, label: row.label, readPolicy }), JSON.stringify(facts)).toBe(clientName);
    });
});
