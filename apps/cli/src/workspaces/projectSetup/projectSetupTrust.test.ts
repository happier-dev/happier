import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, resolveAccountContentSecretKey, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createProjectAccountRowCipherV1, createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1, ProjectTrustMutationRequestV1Schema, ProjectWorkflowTrustMutationRequestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { seedTestServerProfile } from '@/testkit/serverProfiles';

import { createProjectSetupTrustClient } from './projectSetupTrust';

const plainCurrentness = { mode: 'plain', updatedAt: 1, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null };

function e2eeCurrentness(material: Readonly<{ type: 'legacy'; secret: Uint8Array }>, accountScopedWriteV2At: number | null = null) {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
    return { ...plainCurrentness, mode: 'e2ee', signingKeyFingerprint: 'signing', accountScopedWriteV2At,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) };
}

describe('approving-Account Project setup trust', () => {
    afterEach(() => vi.restoreAllMocks());
    const project = { serverId: 'home', projectId: 'project-p' };
    const grant = { project, reviewedEffectDigest: 'effect', approvedAtMs: 1 };
    const baseUrl = 'https://requester.example';
    const decision = { ...grant, expectedRevision: 'absent' as const, authority: 'present_user' as const, currentEffectDigest: 'effect' };

    it('reads passive Open consent on the admitted Home carrier after its origin changes', async () => {
        const serverId = 'srv_trust_open_home';
        const originalOrigin = 'https://home.example';
        const currentOrigin = 'http://127.0.0.1:33129';
        await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: originalOrigin });
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-open-root', binding: {
            accountId: 'requester', custodianAccountId: 'requester',
            authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            serverIdentityId: serverId, actionId: 'projects.open', machineId: 'machine', installationId: 'installation',
            requestId: 'open-request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        Object.defineProperty(root, 'requesterAccountProjection', { value: {
            accountId: 'requester', serverId, accountEncryptionMode: 'plain',
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) }),
            resolveMachineContentEncryptionContext: () => ({ encryptionMode: 'plain' }), isCurrent: async () => true,
        } });
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: currentOrigin, target: root.binding.target,
            installationId: 'installation', privateKey: nacl.sign.keyPair().secretKey, rootAdmitted: true });
        if (!authorization) throw new Error('Expected the admitted Open requester projection');
        const qualifiedProject = { ...project, serverId };
        const read = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            expect(url).toBe(`${currentOrigin}/v1/account/project-trust/read`);
            expect(body).toEqual({ project: qualifiedProject });
            return { status: 200, data: { status: 'absent' } };
        });

        await expect(createProjectSetupTrustClient({ authorization, serverHttpBaseUrl: originalOrigin })
            .resolveConsent(qualifiedProject, 'effect')).resolves.toMatchObject({ kind: 'pendingApproval', code: 'project_setup_consent_required' });
        expect(read).toHaveBeenCalledOnce();
    });

    it('reads encrypted Workflow trust with same-account custody and keeps the limited caller on the signed read', async () => {
        const serverId = 'srv_trust_workflow_home';
        await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: baseUrl });
        const qualifiedProject = { ...project, serverId };
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-workflow-root', binding: {
            accountId: 'requester', custodianAccountId: 'requester',
            authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
            serverIdentityId: serverId, actionId: 'workflow.run.start', machineId: 'machine', installationId: 'installation',
            requestId: 'start-request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        } });
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        Object.defineProperty(root, 'requesterAccountProjection', { value: {
            accountId: 'requester', serverId, accountEncryptionMode: 'e2ee',
            projectAccountRowCipher: createProjectAccountRowReaderV1({ mode: 'e2ee', material }),
            resolveProjectTrustRowCipher: async () => { throw new Error('Requester has no Account keys'); },
            isCurrent: async () => true,
        } });
        const authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: baseUrl, target: root.binding.target,
            installationId: 'installation', privateKey: nacl.sign.keyPair().secretKey, rootAdmitted: true });
        if (!authorization) throw new Error('Expected the signed Workflow requester projection');
        const digestsByPath = { '.happier/workflows/check.yaml': 'b'.repeat(64) };
        const content = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'project_setup_trust', material, payload: { project: qualifiedProject, digestsByPath },
            randomBytes: size => new Uint8Array(size).fill(8),
        }) };
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: e2eeCurrentness(material) });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
            expect(url).toBe(`${baseUrl}/v1/account/project-trust/read`);
            expect(body).toEqual({ project: qualifiedProject, purpose: 'workflows' });
            expect(String(options?.headers?.Authorization)).not.toContain('local-sign-in');
            return { status: 200, data: { status: 'present', revision: 3, content } };
        });
        const credentialsOf = (sub: string) => ({
            token: `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.local-sign-in`, encryption: material,
        });
        const input = { authorization, serverHttpBaseUrl: baseUrl, workflowTrustReadCredentials: credentialsOf('requester') };
        await expect(createProjectSetupTrustClient(input).readWorkflowTrust(qualifiedProject))
            .resolves.toEqual({ project: qualifiedProject, expectedRevision: 3, digestsByPath });
        await expect(createProjectSetupTrustClient({ ...input, workflowTrustReadCredentials: credentialsOf('other-account') })
            .readWorkflowTrust(qualifiedProject)).rejects.toMatchObject({ code: 'project_trust_encryption_material_unavailable' });
        expect(post).toHaveBeenCalledOnce();
    });

    it('replaces one current Project grant and forgets only the selected Project through row CAS, with no Settings write', async () => {
        let content: unknown = null;
        let revision = 0;
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw, options) => {
            expect(options?.headers?.Authorization).toBe('Bearer requester');
            const body = raw as { project: typeof project; content: unknown; expectedRevision: number | 'absent' };
            if (!String(url).endsWith('/list?purpose=all')) expect(body.project).toEqual(project);
            if (String(url).endsWith('/read')) return { status: 200, data: content === null
                ? revision === 0 ? { status: 'absent' } : { status: 'deleted', revision }
                : { status: 'present', revision, content } };
            if (String(url).endsWith('/list?purpose=all')) return { status: 200, data: { rows: [{ project, revision, content }] } };
            expect(url).toBe(`${baseUrl}/v1/account/project-trust/mutate`);
            expect(body.expectedRevision).toBe(revision === 0 ? 'absent' : revision);
            content = body.content;
            revision += 1;
            return { status: 200, data: { status: 'updated', revision, cursor: revision } };
        });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        expect(await client.read(project)).toEqual({ status: 'absent' });
        expect(await client.approveReviewedEffect(decision)).toMatchObject({ status: 'updated', revision: 1 });
        expect(await client.read(project)).toEqual({ status: 'present', revision: 1, value: grant });
        expect(await client.resolveConsent(project, 'effect')).toEqual({ kind: 'trusted', reviewedEffectDigest: 'effect' });
        expect(await client.resolveConsent(project, 'changed')).toEqual({
            kind: 'pendingApproval', code: 'project_setup_consent_required', reason: 'changed', reviewedEffectDigest: 'changed',
        });
        const changed = { ...decision, reviewedEffectDigest: 'changed', currentEffectDigest: 'changed', expectedRevision: 1 };
        await client.approveReviewedEffect(changed);
        expect(await client.list(project)).toEqual([{ project, revision: 2, value: { ...grant, reviewedEffectDigest: 'changed' } }]);
        expect(await client.list()).toEqual([{ project, revision: 2, value: { ...grant, reviewedEffectDigest: 'changed' } }]);
        expect(await client.revoke({ project, expectedRevision: 2, expectedEffectDigest: 'effect' })).toEqual({ status: 'conflict', revision: 2 });
        expect(await client.revoke({ project, expectedRevision: 2, expectedEffectDigest: 'changed' })).toMatchObject({ status: 'updated', revision: 3 });
        expect(await client.read(project)).toEqual({ status: 'deleted', revision: 3 });
        expect(post.mock.calls.every(([url]) => String(url).startsWith(`${baseUrl}/v1/account/project-trust/`))).toBe(true);
    });

    it('requires a current human-reviewed effect even if invocation approval was waived', async () => {
        const post = vi.spyOn(axios, 'post');
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        await expect(client.approveReviewedEffect({ ...decision, authority: 'account_automation' })).rejects.toMatchObject({ code: 'project_setup_consent_required' });
        await expect(client.approveReviewedEffect({ ...decision, currentEffectDigest: 'changed' })).rejects.toMatchObject({ code: 'project_setup_effect_changed' });
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['plain', 'e2ee'] as const)('saves reviewed Workflow digests with the captured revision in %s Accounts', async mode => {
        const material = mode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } : null;
        const path = '.happier/workflows/private-build.yaml';
        const priorPath = '.happier/workflows/other.yaml';
        const previousDigest = 'a'.repeat(64);
        const reviewedDigest = 'b'.repeat(64);
        const prior = { project, digestsByPath: { [priorPath]: previousDigest }, later: { note: 'retained' } };
        const priorContent = material ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'project_setup_trust', material, payload: prior, randomBytes: size => new Uint8Array(size).fill(8),
        }) } : { t: 'plain', v: prior };
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: material ? e2eeCurrentness(material) : plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
            if (String(url).endsWith('/read')) {
                expect(body).toEqual({ project, purpose: 'workflows' });
                return { status: 200, data: { status: 'present', revision: 3, content: priorContent } };
            }
            const mutation = ProjectWorkflowTrustMutationRequestV1Schema.parse(body);
            expect(mutation).toMatchObject({ project, purpose: 'workflows', expectedRevision: 3 });
            const expected = { ...prior, digestsByPath: { [priorPath]: previousDigest, [path]: reviewedDigest } };
            if (material) {
                expect(JSON.stringify(body)).not.toContain(path);
                const content = mutation.content;
                if (content?.t !== 'encrypted') throw new Error('Expected Account ciphertext');
                expect(openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', material, ciphertext: content.c })?.value).toEqual(expected);
            } else {
                expect(mutation.content).toEqual({ t: 'plain', v: expected });
            }
            return { status: 200, data: { status: 'updated', revision: 4, cursor: 9 } };
        });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: material }, serverHttpBaseUrl: baseUrl });
        const snapshot = await client.readWorkflowTrust(project);
        expect(snapshot).toMatchObject({ project, expectedRevision: 3, digestsByPath: prior.digestsByPath });
        const decision = { purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, snapshot, reviewedDigestsByPath: { [path]: reviewedDigest } };
        await expect(client.approveReviewedEffect({ ...decision, authority: 'present_user',
            reviewedDigestsByPath: { '../private-build.yaml': reviewedDigest } })).rejects.toThrow();
        await expect(client.approveReviewedEffect({ ...decision, authority: 'account_automation' })).rejects.toMatchObject({ code: 'present_user_required' });
        expect(post).toHaveBeenCalledTimes(1);
        await expect(client.approveReviewedEffect({ ...decision, authority: 'present_user' })).resolves.toEqual({ status: 'updated', revision: 4, cursor: 9 });
        expect(post.mock.calls.map(([url]) => url)).toEqual([
            `${baseUrl}/v1/account/project-trust/read`, `${baseUrl}/v1/account/project-trust/mutate`,
        ]);
    });

    it('seals reviewed project consent using the Home’s admitted Account write format', async () => {
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: e2eeCurrentness(material, 5000) });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'updated', revision: 1, cursor: 9 } });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: material }, serverHttpBaseUrl: baseUrl });
        await expect(client.approveReviewedEffect(decision)).resolves.toMatchObject({ status: 'updated' });
        const { content } = ProjectTrustMutationRequestV1Schema.parse(post.mock.calls[0]?.[1]);
        if (content?.t !== 'encrypted') throw new Error('Expected Account ciphertext');
        expect(openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', ciphertext: content.c,
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(material.secret) } })?.value).toEqual(grant);
    });

    it.each(['tagged recovery', 'relinked'] as const)('uses the admitted replacement root for Project Trust after rotation (%s)', async custody => {
        const predecessor = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const recoverySecret = new Uint8Array(32).fill(9);
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const currentness = { ...e2eeCurrentness(predecessor, 5000),
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey) };
        const recoveryLocator = new Uint8Array(32).fill(1);
        const credentials = { token: 'requester', encryption: custody === 'tagged recovery'
            ? { type: 'legacy' as const, secret: recoverySecret, recoveryLocator, legacyContentKey: resolveAccountContentSecretKey(predecessor) }
            : { type: 'rotatedContent' as const, contentRoot, recoveryLocator } };
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: currentness });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'updated', revision: 1, cursor: 9 } });
        const prior = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: predecessor }, serverHttpBaseUrl: baseUrl });
        await expect(prior.approveReviewedEffect(decision)).rejects.toMatchObject({ code: 'project_trust_encryption_material_unavailable' });
        expect(post).not.toHaveBeenCalled();
        const current = createProjectSetupTrustClient({ credentials, serverHttpBaseUrl: baseUrl });
        if (custody === 'tagged recovery') {
            const ciphertext = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'project_setup_trust', material: predecessor,
                payload: grant, randomBytes: size => new Uint8Array(size).fill(8) });
            post.mockResolvedValueOnce({ status: 200, data: { status: 'present', revision: 1, content: { t: 'encrypted', c: ciphertext } } });
            await expect(current.read(project)).resolves.toEqual({ status: 'present', revision: 1, value: grant });
            post.mockClear();
        }
        await expect(current.approveReviewedEffect(decision)).resolves.toMatchObject({ status: 'updated' });
        const { content } = ProjectTrustMutationRequestV1Schema.parse(post.mock.calls[0]?.[1]);
        if (content?.t !== 'encrypted') throw new Error('Expected Account ciphertext');
        expect(openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', ciphertext: content.c, material: { type: 'contentRoot', contentRoot } })?.value).toEqual(grant);
        expect(openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', ciphertext: content.c,
            material: { ...predecessor, contentRoot: deriveAccountContentRootV2(predecessor.secret) } })).toBeNull();
    });

    it('retains the checkout admission Trust fact across effect reviews without reopening the row', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({
            status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: grant } },
        });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        const teardown = client.captureCheckoutTeardownConsent(project);
        expect(post).not.toHaveBeenCalled();
        await expect(teardown('effect')).resolves.toMatchObject({ kind: 'trusted' });
        post.mockResolvedValue({ status: 200, data: { status: 'deleted', revision: 2 } });
        await expect(teardown('effect')).resolves.toMatchObject({ kind: 'trusted' });
        await expect(teardown('changed')).resolves.toMatchObject({ kind: 'pendingApproval' });
        expect(post.mock.calls.map(([url, body]) => [url, body])).toEqual([
            [`${baseUrl}/v1/account/project-trust/read`, { project }],
        ]);
        await expect(client.captureCheckoutTeardownConsent(project)('effect')).resolves.toMatchObject({ kind: 'pendingApproval' });
    });

    it('sees the yes a person gives while the checkout removal waits for it', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'absent' } });
        const teardown = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl })
            .captureCheckoutTeardownConsent(project);
        await expect(teardown('effect')).resolves.toMatchObject({ kind: 'pendingApproval' });
        post.mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: grant } } });
        await expect(teardown('effect')).resolves.toMatchObject({ kind: 'trusted' });
    });

    it.each(['revoke', 'approve'] as const)('retains an unknown %s write outcome after lost or malformed acknowledgements without replay or raw credentials', async operation => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        let receipt: 'lost' | 'malformed' = 'lost';
        const committed: ReturnType<typeof ProjectTrustMutationRequestV1Schema.parse>[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (String(url).endsWith('/read')) return { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: grant } } };
            expect(url).toBe(`${baseUrl}/v1/account/project-trust/mutate`);
            committed.push(ProjectTrustMutationRequestV1Schema.parse(body));
            if (receipt === 'lost') throw Object.assign(new Error('Native HTTP response lost'), { config: { headers: { Authorization: 'Bearer private-transport-token' } } });
            return { status: 200, data: { status: 'updated', revision: 'malformed', cursor: 1 } };
        });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        const invoke = () => operation === 'revoke'
            ? client.revoke({ project, expectedRevision: 4, expectedEffectDigest: grant.reviewedEffectDigest })
            : client.approveReviewedEffect({ ...decision, expectedRevision: 4 });
        for (const kind of ['lost', 'malformed'] as const) {
            receipt = kind;
            const before = committed.length;
            const error: unknown = await invoke().catch((error: unknown) => error);
            expect(error).toMatchObject({ code: 'outcome_unknown' });
            expect(error).not.toHaveProperty('cause');
            expect(error).not.toHaveProperty('config');
            expect(JSON.stringify(error)).not.toContain('private-transport-token');
            expect(committed).toHaveLength(before + 1);
            expect(committed.at(-1)).toEqual({ project, expectedRevision: 4, content: operation === 'revoke' ? null : { t: 'plain', v: grant } });
        }
    });

    it('retains definitive mutation denial and read failure classifications rather than declaring an unknown write', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockImplementation(async url => String(url).endsWith('/read')
            ? { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: grant } } }
            : { status: 403, data: { error: 'present_user_required' } });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        await expect(client.revoke({ project, expectedRevision: 4, expectedEffectDigest: grant.reviewedEffectDigest }))
            .rejects.toMatchObject({ code: 'present_user_required' });
        await expect(client.approveReviewedEffect(decision)).rejects.toMatchObject({ code: 'present_user_required' });
        post.mockRejectedValue(Object.assign(new Error('Read transport lost'), { config: { headers: { Authorization: 'Bearer private-transport-token' } } }));
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_storage_unavailable' });
    });

    it('opens opaque E2EE only for the exact Project and drops stored extras without granting another Project', async () => {
        const secret = new Uint8Array(32).fill(7);
        const material = { type: 'legacy' as const, secret };
        const ciphertext = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'project_setup_trust', material,
            payload: { ...grant, future: true, project: { ...project, future: true } }, randomBytes: (size) => new Uint8Array(size).fill(8) });
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: e2eeCurrentness(material) });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'encrypted', c: ciphertext, future: true } } });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: { type: 'legacy', secret } }, serverHttpBaseUrl: baseUrl });
        expect(await client.read(project)).toEqual({ status: 'present', revision: 1, value: grant });
        await expect(client.read({ ...project, projectId: 'project-q' })).rejects.toMatchObject({ code: 'project_trust_identity_mismatch' });
        const profileCiphertext = sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_profile_record', material,
            payload: grant, randomBytes: size => new Uint8Array(size).fill(9) });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'encrypted', c: profileCiphertext } } });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_content_mode_mismatch' });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, raw) => {
            const body = raw as { content: { t: 'encrypted'; c: string } };
            expect(body.content.t).toBe('encrypted');
            expect(openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', material, ciphertext: body.content.c })?.value).toEqual(grant);
            return { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
        });
        await client.approveReviewedEffect({ ...decision, expectedRevision: 1 });
        expect(post).toHaveBeenCalled();
    });

    it('does not turn mode mismatch, missing material, invalid payload, or storage failure into absent trust', async () => {
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: e2eeCurrentness({ type: 'legacy', secret: new Uint8Array(32).fill(7) }) });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: grant } } });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_encryption_material_unavailable' });
        expect(post).not.toHaveBeenCalled();
        get.mockResolvedValue({ status: 200, data: plainCurrentness });
        post.mockResolvedValue({ status: 503, data: { error: 'project_trust_storage_unavailable' } });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_storage_unavailable' });
        post.mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'encrypted', c: 'bad' } } });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_content_mode_mismatch' });
        post.mockResolvedValue({ status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { project } } } });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_storage_unavailable' });
        post.mockRejectedValue(Object.assign(new Error('HTTP transport failed'), { config: { headers: { Authorization: 'Bearer requester' } } }));
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_storage_unavailable' });
        await expect(client.read(project)).rejects.not.toHaveProperty('config');
        get.mockRejectedValue(Object.assign(new Error('Mode transport failed'), { config: { headers: { Authorization: 'Bearer requester' } } }));
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_storage_unavailable' });
        await expect(client.read(project)).rejects.not.toHaveProperty('config');
    });

    it('preserves typed HTTP refusal codes and propagates caller abort instead of collapsing to storage unavailable', async () => {
        vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: plainCurrentness });
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403, data: { error: 'project_trust_forbidden' } });
        const client = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl });
        await expect(client.read(project)).rejects.toMatchObject({ code: 'project_trust_forbidden' });

        const controller = new AbortController();
        post.mockImplementationOnce(async () => {
            controller.abort();
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        });
        const abortedClient = createProjectSetupTrustClient({ credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: baseUrl, signal: controller.signal });
        const caught = await abortedClient.read(project).catch((error: unknown) => error);
        expect(caught).toBeInstanceOf(Error);
        expect((caught as { code?: string }).code).not.toBe('project_trust_storage_unavailable');
    });
});
