import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PrivateLabelStoredV1Schema, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import tweetnacl from 'tweetnacl';
import { createHomeCredentialDestinationDigestV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { toAccountDirectoryHomeWire } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';

const endpointFetchMock = vi.hoisted(() => vi.fn());
const createServerFetchAtEndpointMock = vi.hoisted(() => vi.fn<typeof import('@/sync/http/client').createServerFetchAtEndpoint>(() => endpointFetchMock));
vi.mock('@/sync/http/client', () => ({
    createServerFetchAtEndpoint: createServerFetchAtEndpointMock,
}));

const activeSnapshotMock = vi.hoisted(() => vi.fn(() => ({ serverId: 'focused', serverUrl: 'https://focused.test', generation: 1 })));
vi.mock('@/sync/domains/server/serverRuntime', () => ({ getActiveServerSnapshot: activeSnapshotMock }));

const keptOrigin = 'https://kept-directory.test:8443';
const endpoint = vi.hoisted(() => ({ listening: false }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(origin: string) {
            return origin === keptOrigin ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
        },
        async startEndpoint() {
            endpoint.listening = true;
            return { handle: 'directory-listener', port: 49163, capability: 'directory-admission' };
        },
        async stopEndpoint() { endpoint.listening = false; },
        async isEndpointListening() { return endpoint.listening; },
    },
}));

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const realisticJWT = (subject = 'account-directory') => `header.${btoa(JSON.stringify({ sub: subject }))}.signature`;
const plainLabelCensus = () => json({ contentEncryptionMode: 'plain', recipients: [] });
const plainDirectoryMe = () => json({
    v: 1, accountId: 'account-directory', encryptionMode: 'plain', displayName: null, avatar: null, linkedAuthenticationMethods: [],
});

describe('account directory client', () => {
    beforeEach(async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        for (const serverIdentityId of ['directory-new', 'srv_dir_1']) {
            await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: 'https://directory.test', serverIdentityId }, { token: realisticJWT() });
        }
    });
    afterEach(() => {
        endpointFetchMock.mockReset();
        createServerFetchAtEndpointMock.mockReset();
        createServerFetchAtEndpointMock.mockImplementation(() => endpointFetchMock);
        activeSnapshotMock.mockClear();
        vi.resetModules();
    });

    it('keeps a bootstrap Home unnamed when adopting a directory response', async () => {
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const { adoptDirectoryHome } = await import('@/sync/ops/accountDirectory/adoptDirectoryHome');
        const { resolveDirectoryHomeDisplayLabel, resolveHomeDisplayLabel } = await import('@/components/settings/server/homeDisplayName');
        const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
        const homeServerIdentityId = 'srv_unnamed_directory_home';
        const canonicalServerUrl = 'https://a-long-home-address-from-the-account-directory.example.test';
        endpointFetchMock.mockResolvedValue(json({
            v: 1, preferredHomeServerIdentityId: null,
            homes: [{
                v: 1, homeServerIdentityId, canonicalServerUrl, label: null, preferred: false,
                createdAtMs: 1, updatedAtMs: 1,
                connectionDescriptor: {
                    v: 1, homeServerIdentityId, canonicalServerUrl, revision: 1,
                    endpoints: [{ kind: 'https', url: canonicalServerUrl }],
                },
            }],
        }));
        const directory = await createAccountDirectoryClient({
            endpoint: 'https://directory.test', serverIdentityId: 'directory-new',
        }).listHomes();
        const entry = directory.homes[0]!;
        const home = await adoptDirectoryHome(entry);
        expect(resolveHomeDisplayLabel(home, home.id, 'focused')).toBe(canonicalServerUrl);
        expect(entry.label).toBeNull();
        expect(resolveDirectoryHomeDisplayLabel(entry)).toBe(canonicalServerUrl);

        const savedUrl = 'https://previously-saved-home.example.test';
        const savedIdentity = 'srv_previously_saved_directory_home';
        await upsertServerProfile({ serverUrl: savedUrl, name: 'Home' });
        const previouslyNamed = await adoptDirectoryHome({
            ...entry,
            homeServerIdentityId: savedIdentity,
            canonicalServerUrl: savedUrl,
            connectionDescriptor: {
                v: 1, homeServerIdentityId: savedIdentity, canonicalServerUrl: savedUrl, revision: 1,
                endpoints: [{ kind: 'https', url: savedUrl }],
            },
        });
        expect(resolveHomeDisplayLabel(previouslyNamed, previouslyNamed.id, 'focused')).toBe('Home');
    });

    it('scopes credential lookup and transport to the selected Account Service identity', async () => {
        endpointFetchMock.mockResolvedValue(json({ v: 1, homes: [], preferredHomeServerIdentityId: null }));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const client = createAccountDirectoryClient({
            endpoint: 'https://directory.test',
            serverIdentityId: 'directory-new',
        });

        await client.listHomes();

        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith({
            endpointUrl: 'https://directory.test',
            runtimeOrigin: 'https://directory.test',
            serverId: 'directory-new',
            credentials: { token: realisticJWT() },
        });
    });

    it('targets the supplied Account Service endpoint and does not read focused Home state', async () => {
        endpointFetchMock.mockResolvedValue(json({ v: 1, homes: [], preferredHomeServerIdentityId: null }));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const client = createAccountDirectoryClient({ endpoint: 'https://directory.test/', serverIdentityId: 'srv_dir_1' });
        await expect(client.listHomes()).resolves.toEqual({ v: 1, homes: [], preferredHomeServerIdentityId: null });
        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith({
            endpointUrl: 'https://directory.test',
            runtimeOrigin: 'https://directory.test',
            serverId: 'srv_dir_1',
            credentials: { token: realisticJWT() },
        });
        const requestInit = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(new Headers(requestInit.headers).get('Authorization')).toBeNull();
        expect(endpointFetchMock.mock.calls[0]?.[0]).toBe('/v1/account-directory/homes');
        expect(endpointFetchMock.mock.calls[0]?.[2]).toEqual({ includeAuth: true, retry: 'none' });
        expect(activeSnapshotMock).not.toHaveBeenCalled();
    });

    it('reads the signed-in directory at the retained Home address with its client certificate', async () => {
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { createServerFetchAtEndpoint } = await vi.importActual<typeof import('@/sync/http/client')>('@/sync/http/client');
        createServerFetchAtEndpointMock.mockImplementation(createServerFetchAtEndpoint);
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        await adoptHomeProfile({
            source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: target.serverIdentityId, canonicalServerUrl: target.endpoint,
                revision: 1, endpoints: [{ kind: 'https', url: target.endpoint }] },
            addressSelection: { serverIdentityId: target.serverIdentityId, canonicalServerUrl: target.endpoint,
                enteredUrl: keptOrigin, useCanonical: false },
        });
        const paths: string[] = [];
        const homes = { v: 1, homes: [], preferredHomeServerIdentityId: null };
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            paths.push(url.href);
            const headers = new Headers(init?.headers);
            if (url.origin !== 'http://127.0.0.1:49163'
                || headers.get('x-happier-home-client-certificate-admission') !== 'directory-admission'
                || headers.get('authorization') !== `Bearer ${realisticJWT()}`) {
                return new Response(null, { status: 403 });
            }
            return new Response(new ReadableStream({
                pull(controller) {
                    if (!endpoint.listening) return controller.error(new Error('Certificate endpoint retired before the body'));
                    controller.enqueue(new TextEncoder().encode(JSON.stringify(homes)));
                    controller.close();
                },
            }, { highWaterMark: 0 }));
        });
        try {
            await expect(createAccountDirectoryClient(target).listHomes()).resolves.toEqual(homes);
            expect(paths).toEqual(['http://127.0.0.1:49163/v1/account-directory/homes']);
            expect(endpoint.listening).toBe(false);
        } finally {
            resetRuntimeFetch();
        }
    });

    it('never borrows a replacement credential for a client created under earlier custody', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        const original = createAccountDirectoryClient(target);
        const replacementToken = realisticJWT('replacement-account');
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: replacementToken });
        await expect(original.listHomes()).rejects.toThrow();
        expect(endpointFetchMock).not.toHaveBeenCalled();
        endpointFetchMock.mockResolvedValueOnce(json({ v: 1, homes: [], preferredHomeServerIdentityId: null }));
        expect(await createAccountDirectoryClient(target).listHomes()).toEqual({ v: 1, homes: [], preferredHomeServerIdentityId: null });
        expect(createServerFetchAtEndpointMock).toHaveBeenLastCalledWith(expect.objectContaining({ credentials: { token: replacementToken } }));
    });

    it('passes through the Cloud Account quota and distinguishes an unreachable destination', async () => {
        const { createAccountServiceDesignPreviewPublicationClient } = await import('./accountServiceDesignPreviewPublicationClient');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        const quota = { error: 'quota_exceeded', budget: 'account', limitBytes: 512, usedBytes: 512 };
        endpointFetchMock.mockResolvedValueOnce(json(quota, 413));
        endpointFetchMock.mockRejectedValueOnce(new Error('Connection refused'));
        endpointFetchMock.mockRejectedValueOnce(new Error('Connection refused'));

        const client = createAccountServiceDesignPreviewPublicationClient(target);
        const input = {
            artifactId: '542dc8f8-998b-4ca3-9eb3-3cd44550592b', header: 'AA==', body: 'AA==', dataEncryptionKey: 'AA==',
            expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32)), lookupId: 'A'.repeat(43),
            encryptedDataKey: 'AA==', hideGuestEmail: true,
        };
        await expect(client.publish(input)).rejects.toMatchObject({ status: 413, code: 'quota_exceeded', details: quota });
        await expect(client.read(input.artifactId)).rejects.toMatchObject({ code: 'cloud_link_destination_unreachable' });
        await expect(client.resolveOwnerRecipient()).rejects.toMatchObject({ code: 'cloud_link_destination_unreachable' });
        expect(endpointFetchMock.mock.calls.map(([path]) => path)).toEqual([
            '/v1/account-directory/design-preview-publications',
            `/v1/account-directory/design-preview-publications/${input.artifactId}`,
            '/v1/account-directory/me',
        ]);
        expect(activeSnapshotMock).not.toHaveBeenCalled();
    });

    it('sends the strict versioned body required by directory deletion', async () => {
        endpointFetchMock.mockResolvedValue(json({
            v: 1,
            deleted: true,
            homeServerIdentityId: 'srv_home1',
            preferredHomeServerIdentityId: null,
        }));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        await createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' }).deleteHome('srv_home1');

        const init = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(init.method).toBe('DELETE');
        expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
        expect(JSON.parse(String(init.body))).toEqual({ v: 1 });
    });

    it('seals Plain Home label writes and opens the opaque response before returning the Home', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const token = `header.${btoa(JSON.stringify({ sub: 'directory-account' }))}.signature`;
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token });
        const connectionDescriptor = {
            v: 1 as const, homeServerIdentityId: 'srv_home1', canonicalServerUrl: 'https://destination.test',
            revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://destination.test' }],
        };
        const plainLabel = { content: { t: 'plain' as const, v: 'Private Home' }, recipients: [] };
        endpointFetchMock
            .mockResolvedValueOnce(plainDirectoryMe())
            .mockResolvedValueOnce(json({ contentEncryptionMode: 'plain', recipients: [] }))
            .mockResolvedValueOnce(json({
                v: 1, homeServerIdentityId: 'srv_home1', canonicalServerUrl: 'https://destination.test',
                connectionDescriptor, label: { content: plainLabel.content, recipientEnvelope: null },
                createdAtMs: 1, updatedAtMs: 1, preferred: false,
            }));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const result = await createAccountDirectoryClient(target).putHome({
            homeServerIdentityId: 'srv_home1', connectionDescriptor, label: 'Private Home',
        });
        expect(result.label).toBe('Private Home');
        expect(endpointFetchMock.mock.calls.map(call => call[0])).toEqual([
            '/v1/account-directory/me', '/v1/account-directory/private-labels/recipient-census', '/v1/account-directory/homes/srv_home1',
        ]);
        const sent = JSON.parse(String((endpointFetchMock.mock.calls[2]?.[1] as RequestInit).body));
        expect(sent).toEqual({ v: 1, connectionDescriptor, label: plainLabel });
    });

    it('seals and opens a Home label using its captured Directory Account', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        const accountId = 'directory-e2ee-owner';
        const recoverySecret = new Uint8Array(32).fill(23);
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
        const facts = { homeId: target.serverIdentityId, accountId: accountId, ed25519Pk, predecessorInstallations: [] };
        const proof: { enrollment?: AccountPqEnrollmentV1 } = {};
        await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: tweetnacl.randomBytes,
            credentialIsCurrent: async () => true,
            mutate: async request => {
                if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
                const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
                proof.enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
                return { status: 'enrolled', enrollment: proof.enrollment };
            },
        });
        const predecessor = tweetnacl.box.keyPair();
        const credentials = { token: realisticJWT(accountId) };
        const retention = { retainedContentKey: { machineKey: encodeBase64(predecessor.secretKey, 'base64'),
            publicKey: encodeBase64(predecessor.publicKey, 'base64'), contentRoot: encodeBase64(contentRoot, 'base64') } };
        expect(await TokenStorage.accountDirectoryAuthCredentials.set(target, credentials, retention)).toBe(true);
        const canonicalServerUrl = 'https://destination.test';
        const homeServerIdentityId = 'srv_destination';
        const connectionDescriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl, revision: 1,
            endpoints: [{ kind: 'https' as const, url: canonicalServerUrl }] };
        const label = 'Private Home after rotation';
        const secondHome = toAccountDirectoryHomeWire({
            v: 1, homeServerIdentityId: 'srv_second_home', canonicalServerUrl: 'https://second-home.test', label: null,
            connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_second_home', canonicalServerUrl: 'https://second-home.test',
                revision: 1, endpoints: [{ kind: 'https', url: 'https://second-home.test' }] },
            createdAtMs: 1, updatedAtMs: 1, preferred: false,
        });
        let privateHome: unknown;
        endpointFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account-directory/me') return json({ v: 1, accountId, encryptionMode: 'e2ee',
                displayName: null, avatar: null, linkedAuthenticationMethods: [], recoveryKey: 'key_only' });
            if (path === ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) return json({
                contentEncryptionMode: 'e2ee', recipients: [{ account: { kind: 'account', accountId,
                    firstName: null, lastName: null, username: null, avatarUrl: null },
                    readiness: { status: 'unavailable', reason: 'encryption_setup_required' }, envelopeStatus: 'missing',
                    signedXWingRecipient: proof.enrollment, recipientEd25519Pk: ed25519Pk }],
            });
            if (path === '/v1/account-directory/homes') return json({
                v: 1, homes: [privateHome, secondHome], preferredHomeServerIdentityId: null,
            });
            expect(path).toBe(`/v1/account-directory/homes/${homeServerIdentityId}`);
            expect(init?.method).toBe('PUT');
            const wire = PrivateLabelStoredV1Schema.parse(JSON.parse(String(init?.body)).label);
            expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(wire.recipients[0]!.envelope.encryptedDataKey)))
                .toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            privateHome = { v: 1, homeServerIdentityId, canonicalServerUrl, connectionDescriptor,
                label: projectPrivateLabelForRecipientV1({ stored: wire, recipientAccountId: accountId }),
                createdAtMs: 1, updatedAtMs: 1, preferred: false };
            return json(privateHome);
        });
        await expect(createAccountDirectoryClient(target).putHome({ homeServerIdentityId, connectionDescriptor, label }))
            .resolves.toMatchObject({ label });

        expect(await TokenStorage.accountDirectoryAuthCredentials.set(target, credentials)).toBe(true);
        await expect(createAccountDirectoryClient(target).listHomes()).resolves.toEqual({
            v: 1, preferredHomeServerIdentityId: null, homes: [
                { v: 1, homeServerIdentityId, canonicalServerUrl, connectionDescriptor,
                    label: null, labelUnreadable: true, createdAtMs: 1, updatedAtMs: 1, preferred: false },
                secondHome,
            ],
        });

        expect(await TokenStorage.accountDirectoryAuthCredentials.set(target, credentials, retention)).toBe(true);
        await expect(createAccountDirectoryClient(target).listHomes()).resolves.toMatchObject({
            homes: [{ homeServerIdentityId, label }, { homeServerIdentityId: secondHome.homeServerIdentityId, label: null }],
        });
    });

    it('publishes the exact destination descriptor with its durable frontier and mixed endpoints', async () => {
        const entry = {
            v: 1 as const,
            homeServerIdentityId: 'srv_home1',
            canonicalServerUrl: 'https://destination.test',
            label: 'Moved Home',
            connectionDescriptor: {
                v: 1 as const,
                homeServerIdentityId: 'srv_home1',
                canonicalServerUrl: 'https://destination.test',
                revision: 27,
                endpoints: [
                    { kind: 'https' as const, url: 'https://destination.test' },
                    { endpointId: 'ab'.repeat(32), relayUrls: ['https://relay.test'], kind: 'iroh' as const },
                ],
            },
            createdAtMs: 1,
            updatedAtMs: 2,
            preferred: true,
        };
        const wireEntry = toAccountDirectoryHomeWire(entry);
        endpointFetchMock
            .mockResolvedValueOnce(plainDirectoryMe())
            .mockResolvedValueOnce(plainLabelCensus())
            .mockResolvedValueOnce(json(wireEntry))
            .mockResolvedValueOnce(json({ v: 1, homes: [wireEntry], preferredHomeServerIdentityId: 'srv_home1' }))
            .mockResolvedValueOnce(plainDirectoryMe());
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const client = createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' });

        await expect(client.publishHomeDescriptor({
            homeServerIdentityId: 'srv_home1',
            label: 'Moved Home',
            connectionDescriptor: entry.connectionDescriptor,
        })).resolves.toEqual({ kind: 'published', entry });
        await expect(client.readHomeDescriptor('srv_home1')).resolves.toEqual(entry);

        expect(endpointFetchMock.mock.calls[0]?.[0]).toBe('/v1/account-directory/me');
        expect(endpointFetchMock.mock.calls[1]?.[0]).toBe('/v1/account-directory/private-labels/recipient-census');
        expect(endpointFetchMock.mock.calls[2]?.[0]).toBe('/v1/account-directory/homes/srv_home1');
        expect(JSON.parse(String((endpointFetchMock.mock.calls[2]?.[1] as RequestInit).body))).toEqual({
            v: 1,
            label: { content: { t: 'plain', v: 'Moved Home' }, recipients: [] },
            connectionDescriptor: entry.connectionDescriptor,
        });
        expect(endpointFetchMock.mock.calls[3]?.[0]).toBe('/v1/account-directory/homes');
    });

    it('preserves a publication refusal without retrying a different write shape', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(plainDirectoryMe())
            .mockResolvedValueOnce(plainLabelCensus())
            .mockResolvedValueOnce(json({ error: 'invalid_request' }, 400));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const client = createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' });

        await expect(client.publishHomeDescriptor({
            homeServerIdentityId: 'srv_home1',
            label: 'Moved Home',
            connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home1', canonicalServerUrl: 'https://destination.test',
                revision: 8, endpoints: [{ kind: 'https', url: 'https://destination.test' }] },
        })).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
        expect(endpointFetchMock).toHaveBeenCalledTimes(3);
    });

    it('returns the newer authoritative descriptor when another publication already won', async () => {
        const currentEntry = {
            v: 1 as const,
            homeServerIdentityId: 'srv_home1',
            canonicalServerUrl: 'https://newer.test',
            label: 'Moved Again',
            connectionDescriptor: {
                v: 1 as const,
                homeServerIdentityId: 'srv_home1',
                canonicalServerUrl: 'https://newer.test',
                revision: 9,
                endpoints: [{ kind: 'https' as const, url: 'https://newer.test' }],
            },
            createdAtMs: 1,
            updatedAtMs: 3,
            preferred: true,
        };
        endpointFetchMock
            .mockResolvedValueOnce(plainDirectoryMe())
            .mockResolvedValueOnce(plainLabelCensus())
            .mockResolvedValueOnce(json(toAccountDirectoryHomeWire(currentEntry)));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');

        await expect(createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' }).publishHomeDescriptor({
            homeServerIdentityId: 'srv_home1',
            label: 'Moved Home',
            connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home1', canonicalServerUrl: 'https://destination.test',
                revision: 8, endpoints: [{ kind: 'https', url: 'https://destination.test' }] },
        })).resolves.toEqual({ kind: 'current', entry: currentEntry });
    });

    it('preserves the typed equal-revision conflict for authoritative readback recovery', async () => {
        endpointFetchMock
            .mockResolvedValueOnce(plainDirectoryMe())
            .mockResolvedValueOnce(plainLabelCensus())
            .mockResolvedValueOnce(json({ error: 'descriptor_revision_conflict' }, 409));
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');

        await expect(createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' }).publishHomeDescriptor({
            homeServerIdentityId: 'srv_home1',
            label: 'Moved Home',
            connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home1', canonicalServerUrl: 'https://destination.test',
                revision: 8, endpoints: [{ kind: 'https', url: 'https://destination.test' }] },
        })).rejects.toMatchObject({ status: 409, code: 'descriptor_revision_conflict' });
    });

    it("does not take a gateway's own 401 for the Account Directory's refusal", async () => {
        const { createAccountDirectoryClient, AccountDirectoryRequestError } = await import('./accountDirectoryClient');
        endpointFetchMock.mockResolvedValueOnce(json({ error: 'invalid_token', upstream: 'gateway' }, 401))
            .mockResolvedValueOnce(json({ error: 'invalid_token' }, 401));
        const client = createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'directory-new' });
        const gateway: unknown = await client.getMe().catch((error: unknown) => error);
        expect(gateway).toBeInstanceOf(AccountDirectoryRequestError);
        expect(gateway).toMatchObject({ status: 401, code: undefined });
        await expect(client.getMe()).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
    });

    it('accepts only protocol-owned error codes from Account Directory responses', async () => {
        const { AccountDirectoryRequestError, createAccountDirectoryClient } = await import('./accountDirectoryClient');
        const client = createAccountDirectoryClient({ endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' });

        endpointFetchMock.mockResolvedValueOnce(json({ error: 'assertion_expired' }, 401));
        await expect(client.listHomes()).rejects.toMatchObject({
            name: 'AccountDirectoryRequestError',
            code: 'assertion_expired',
        });

        endpointFetchMock.mockResolvedValueOnce(json({ error: 'attacker_controlled_expired' }, 401));
        try {
            await client.listHomes();
            throw new Error('Expected request failure');
        } catch (error) {
            expect(error).toBeInstanceOf(AccountDirectoryRequestError);
            expect((error as InstanceType<typeof AccountDirectoryRequestError>).code).toBeUndefined();
        }
    });

    it('redeems against the selected runtime origin while retaining canonical Home identity', async () => {
        endpointFetchMock.mockResolvedValue(json({
            v: 1, homeServerIdentityId: 'srv_home1', homeAccountId: 'home-account',
            sealedHomeTokenBase64Url: encodeBase64(new Uint8Array(XWING_BOX_V1_OVERHEAD_BYTES + 10).fill(ENCRYPTED_DATA_KEY_OTHER_TAG), 'base64url'),
            issuedAtMs: 1, expiresAtMs: 120001,
        }));
        const { redeemHomeLoginAssertion } = await import('./accountDirectoryClient');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const resolved = await resolveHomeEnrollmentTransport({
            v: 1,
            canonicalServerUrl: 'https://home.internal.test',
            homeServerIdentityId: 'srv_home1',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.internal.test' }],
        }, { runtimeOrigin: 'https://public.home.test' });
        if (!resolved.ok) throw new Error('Expected Home transport');
        await redeemHomeLoginAssertion(resolved.transport, {
            v: 1,
            purpose: 'happier.home-login',
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            audienceHomeServerIdentityId: 'srv_home1',
            credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1({
                v: 1,
                canonicalServerUrl: 'https://home.internal.test',
                homeServerIdentityId: 'srv_home1',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.internal.test' }],
            }),
            clientBoxPublicKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
            issuedAtMs: 1,
            expiresAtMs: 120001,
            keyId: 'a'.repeat(64),
            signatureBase64Url: 'A'.repeat(4412),
        });
        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith({
            endpointUrl: 'https://home.internal.test',
            runtimeOrigin: 'https://public.home.test',
            serverId: 'srv_home1',
            credentials: null,
        });
        const init = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(new Headers(init.headers).get('Authorization')).toBeNull();
        expect(endpointFetchMock.mock.calls[0]?.[2]).toEqual({ includeAuth: false, retry: 'none' });
    });

    it('puts the Home directory link through the Home transport with full Home credentials and no relink', async () => {
        endpointFetchMock.mockResolvedValue(json({
            v: 1,
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            issuerSigningKeyId: 'a'.repeat(64),
            issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        }));
        const { putHomeDirectoryLink } = await import('./accountDirectoryClient');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const resolved = await resolveHomeEnrollmentTransport({
            v: 1,
            canonicalServerUrl: 'https://home.internal.test',
            homeServerIdentityId: 'srv_home1',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.internal.test' }],
        });
        if (!resolved.ok) throw new Error('Expected Home transport');
        await putHomeDirectoryLink(resolved.transport, {
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            issuerSigningKeyId: 'a'.repeat(64),
            issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        }, { credentials: { token: 'home-token' } });

        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith({
            endpointUrl: 'https://home.internal.test',
            runtimeOrigin: 'https://home.internal.test',
            serverId: 'srv_home1',
            credentials: { token: 'home-token' },
        });
        expect(endpointFetchMock.mock.calls[0]?.[0]).toBe('/v1/account/directory-links/srv_dir1');
        const init = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(init.method).toBe('PUT');
        expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
        expect(JSON.parse(String(init.body))).toEqual({
            v: 1,
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            issuerSigningKeyId: 'a'.repeat(64),
            issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
            relink: false,
        });
        expect(endpointFetchMock.mock.calls[0]?.[2]).toEqual({ includeAuth: true, retry: 'none' });
    });

    it('sends relink only when an explicit caller opts into replacing pinned Home trust', async () => {
        endpointFetchMock.mockResolvedValue(json({
            v: 1,
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            issuerSigningKeyId: 'a'.repeat(64),
            issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        }));
        const { putHomeDirectoryLink } = await import('./accountDirectoryClient');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const resolved = await resolveHomeEnrollmentTransport({
            v: 1,
            canonicalServerUrl: 'https://home.internal.test',
            homeServerIdentityId: 'srv_home1',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.internal.test' }],
        });
        if (!resolved.ok) throw new Error('Expected Home transport');

        await putHomeDirectoryLink(resolved.transport, {
            issuerServerIdentityId: 'srv_dir1',
            issuerSubjectId: 'account-1',
            issuerSigningKeyId: 'a'.repeat(64),
            issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        }, { credentials: { token: 'home-token' }, relink: true });

        const init = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(JSON.parse(String(init.body))).toEqual(expect.objectContaining({ relink: true }));
    });

    it('deletes the Home directory link through the Home transport with full Home credentials', async () => {
        endpointFetchMock.mockResolvedValue(json({ v: 1, deleted: true, issuerServerIdentityId: 'srv_dir1' }));
        const { deleteHomeDirectoryLink } = await import('./accountDirectoryClient');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const resolved = await resolveHomeEnrollmentTransport({
            v: 1,
            canonicalServerUrl: 'https://home.internal.test',
            homeServerIdentityId: 'srv_home1',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.internal.test' }],
        });
        if (!resolved.ok) throw new Error('Expected Home transport');

        await expect(deleteHomeDirectoryLink(resolved.transport, 'srv_dir1', { credentials: { token: 'home-token' } }))
            .resolves.toEqual({ v: 1, deleted: true, issuerServerIdentityId: 'srv_dir1' });

        expect(createServerFetchAtEndpointMock).toHaveBeenCalledWith({
            endpointUrl: 'https://home.internal.test',
            runtimeOrigin: 'https://home.internal.test',
            serverId: 'srv_home1',
            credentials: { token: 'home-token' },
        });
        expect(endpointFetchMock.mock.calls[0]?.[0]).toBe('/v1/account/directory-links/srv_dir1');
        const init = endpointFetchMock.mock.calls[0]?.[1] as RequestInit;
        expect(init.method).toBe('DELETE');
        expect(JSON.parse(String(init.body))).toEqual({ v: 1 });
        expect(endpointFetchMock.mock.calls[0]?.[2]).toEqual({ includeAuth: true, retry: 'none' });
    });

    it('classifies only the exact Home link conflict as requiring explicit relink', async () => {
        const {
            AccountDirectoryRequestError,
            isAccountDirectoryRelinkConflict,
        } = await import('./accountDirectoryClient');

        expect(isAccountDirectoryRelinkConflict(
            new AccountDirectoryRequestError(409, 'invalid_request'),
        )).toBe(true);
        expect(isAccountDirectoryRelinkConflict(
            new AccountDirectoryRequestError(400, 'invalid_request'),
        )).toBe(false);
        expect(isAccountDirectoryRelinkConflict(
            new AccountDirectoryRequestError(409, 'directory_link_not_found'),
        )).toBe(false);
        expect(isAccountDirectoryRelinkConflict(new Error('conflict'))).toBe(false);
    });

    it('refuses a Plain recipient census for an E2EE Directory before disclosing a Home label', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
        const { encodeBase64 } = await import('@/encryption/base64');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        const token = realisticJWT('directory-e2ee-owner');
        const encryption = await createEncryptionFromAuthCredentials({
            token, secret: encodeBase64(new Uint8Array(32).fill(73), 'base64url'),
        });
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token }, {
            retainedContentKey: {
                publicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                machineKey: encodeBase64(encryption.getContentPrivateKey(), 'base64'),
            },
        });
        const connectionDescriptor = {
            v: 1 as const, homeServerIdentityId: 'srv_private_home', canonicalServerUrl: 'https://private-home.test',
            revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://private-home.test' }],
        };
        const privateName = 'Private infrastructure label';
        endpointFetchMock.mockImplementation(async (path: string) => {
            if (path === '/v1/account-directory/me') return json({
                v: 1, accountId: 'directory-e2ee-owner', encryptionMode: 'e2ee', displayName: null,
                avatar: null, linkedAuthenticationMethods: [], recoveryKey: 'key_only',
            });
            if (path === ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH) return plainLabelCensus();
            if (path === '/v1/account-directory/homes/srv_private_home') return json({
                v: 1, homeServerIdentityId: 'srv_private_home', canonicalServerUrl: 'https://private-home.test',
                connectionDescriptor, label: { content: { t: 'plain', v: privateName }, recipientEnvelope: null },
                createdAtMs: 1, updatedAtMs: 1, preferred: false,
            });
            throw new Error(`Unexpected Directory request: ${path}`);
        });
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        await expect(createAccountDirectoryClient(target).putHome({
            homeServerIdentityId: 'srv_private_home', connectionDescriptor, label: privateName,
        })).rejects.toMatchObject({ operation: 'home_label_sealing_unavailable' });
        expect(endpointFetchMock.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
            '/v1/account-directory/me', ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
        ]));
        expect(endpointFetchMock.mock.calls.some(call => (call[1] as RequestInit | undefined)?.method === 'PUT')).toBe(false);
        expect(endpointFetchMock.mock.calls.every(call => !String((call[1] as RequestInit | undefined)?.body).includes(privateName))).toBe(true);
    });

    it('refuses Plain Home label projections for the captured E2EE Directory Account', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
        const { encodeBase64 } = await import('@/encryption/base64');
        const target = { endpoint: 'https://directory.test', serverIdentityId: 'srv_dir_1' };
        const token = realisticJWT('directory-e2ee-owner');
        const encryption = await createEncryptionFromAuthCredentials({
            token, secret: encodeBase64(new Uint8Array(32).fill(73), 'base64url'),
        });
        await TokenStorage.accountDirectoryAuthCredentials.set(target, { token }, {
            retainedContentKey: {
                publicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                machineKey: encodeBase64(encryption.getContentPrivateKey(), 'base64'),
            },
        });
        const homes = ['srv_private_home', 'srv_other_home'].map(homeServerIdentityId => ({
            v: 1, homeServerIdentityId, canonicalServerUrl: 'https://private-home.test',
            connectionDescriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: 'https://private-home.test',
                revision: 1, endpoints: [{ kind: 'https', url: 'https://private-home.test' }] },
            label: { content: { t: 'plain', v: 'Injected plaintext label' }, recipientEnvelope: null },
            createdAtMs: 1, updatedAtMs: 1, preferred: false,
        }));
        endpointFetchMock.mockImplementation(async (path: string) => {
            if (path === '/v1/account-directory/homes') return json({
                v: 1, homes, preferredHomeServerIdentityId: null,
            });
            if (path === '/v1/account-directory/me') return json({
                v: 1, accountId: 'directory-e2ee-owner', encryptionMode: 'e2ee', displayName: null,
                avatar: null, linkedAuthenticationMethods: [], recoveryKey: 'key_only',
            });
            throw new Error(`Unexpected Directory request: ${path}`);
        });
        const { createAccountDirectoryClient } = await import('./accountDirectoryClient');
        await expect(createAccountDirectoryClient(target).listHomes())
            .rejects.toMatchObject({ operation: 'home_label_unavailable' });
        expect(endpointFetchMock.mock.calls.filter(call => call[0] === '/v1/account-directory/me')).toHaveLength(1);
    });

    it('rejects unknown descriptor fields and overlong assertion windows', async () => {
        const { HomeConnectionDescriptorV1Schema, HomeLoginAssertionV1Schema } = await import('./accountDirectoryClient');
        expect(HomeConnectionDescriptorV1Schema.safeParse({
            v: 1,
            homeServerIdentityId: 'home-1',
            canonicalServerUrl: 'https://home.test',
            revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.test' }],
            unexpected: true,
        }).success).toBe(false);
        expect(HomeLoginAssertionV1Schema.safeParse({
            v: 1, purpose: 'happier.home-login', issuerServerIdentityId: 'd', issuerSubjectId: 'a',
            audienceHomeServerIdentityId: 'srv_h', clientBoxPublicKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', issuedAtMs: 0,
            expiresAtMs: 11 * 60 * 1000, keyId: 'kid', signatureBase64Url: 'sig',
        }).success).toBe(false);
    });
});
