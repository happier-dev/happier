import fastify from 'fastify';
import { resolve } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { encodePluginUiArtifactArchiveBodyV1 } from '@happier-dev/protocol/plugins/ui';
import type { StoredCredentials } from '@/persistence';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildAuthoredAccountActionRelease, registerAuthoredAccountActionRelease } from './accountPluginActions.testkit';
import { manifest as supabaseManifest } from '../../../../../packages/plugins/deployment-supabase/src/index';
import { manifest as neonManifest } from '../../../../../packages/plugins/deployment-neon/src/index';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
    ['deployment-supabase', supabaseManifest], ['deployment-neon', neonManifest],
] as const)('builds the authored %s Account runtime with its database contribution on the portable host', async (name, manifest) => {
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins', name);
    const release = await buildAuthoredAccountActionRelease({ manifest, artifactId: 'account-runtime',
        accountArtifactId: 'a7e5d73f-88a7-44bc-98ed-23edbffb6214', manifestExport: 'manifest',
        activateExport: 'activateAccount', archiveDigestCharacter: 'a', source: {
            manifest, projectRoot, entryPath: resolve(projectRoot, 'src/index.ts'),
        } });
    expect(release.generated.entries.some(entry => entry.tier === 'reactNative' && entry.executable.exports.includes('activateAccount'))).toBe(true);
});

it.each(['plain', 'e2ee'] as const)('publishes a readable authored release through the %s Account writer', async encryptionMode => {
    const accountId = 'authored-artifact-owner';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const keys = encryptionMode === 'e2ee' ? nacl.box.keyPair() : null;
    const credentials: StoredCredentials = { token, encryption: keys ? {
        type: 'dataKey', machineKey: keys.secretKey, publicKey: keys.publicKey, contentRoot: deriveAccountContentRootV2(keys.secretKey),
    } : null };
    const app = fastify({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    const origin = 'http://authored-artifact-home.test';
    const serverId = 'srv_authored_artifact_home';
    const enrolled = keys ? await createAccountSealCurrentnessFixture(credentials, serverId) : null;
    const homeFeatures = registerAccountHomeHttp(app, { accountId, serverId, encryptionMode,
        ...(enrolled ? { contentKeyFingerprint: enrolled.contentKeyFingerprint!, sealRecipient: enrolled } : {}) });
    vi.stubGlobal('fetch', async () => Response.json(homeFeatures));
    const release = await registerAuthoredAccountActionRelease(app, accountId, { encryptionMode });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
        await runWithServerHttpBaseUrl(origin, async () => {
            await release.publishArtifacts(credentials);
            const stored = release.artifacts.read(release.artifactId)!;
            expect(stored).toMatchObject({ ownerAccountId: accountId, encryptionMode, headerVersion: 1, bodyVersion: 1 });
            if (encryptionMode === 'e2ee') {
                expect(stored.dataEncryptionKey).not.toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
                expect(stored.header).not.toContain(release.pluginId);
            } else expect(stored.dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
            const opened = await createCredentialedAccountArtifactStore(credentials).read(release.artifactId, { includeSharedAudience: false });
            expect(opened?.header).toMatchObject(release.archive.header);
            expect(opened?.body).toEqual(encodePluginUiArtifactArchiveBodyV1(release.archive.body));
        });
    } finally { restore(); await app.close(); }
});
