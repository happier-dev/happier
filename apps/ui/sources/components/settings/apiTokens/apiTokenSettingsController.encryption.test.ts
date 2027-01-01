import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
import {
    parseAccountApiTokenCredentialV1,
    AccountApiTokenEncryptionAccessSchema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { decodeBase64 } from '@/encryption/base64';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { signEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { API_TOKEN_FULL_GRANT_V1, buildApiTokenDeploymentVersionAnswerGrantV1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed';
import { DEFAULT_EMBED_DRAFT } from '@/components/settings/embeds/embedDraft';
import { projectApprovalProfileCredentialRulesV1, type ApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';

import {
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
    type ApiTokenSettingsControllerHarnessOptions,
} from './apiTokenSettingsControllerTestHarness';

// The real store and Action graph need a longer cold-transform budget on shared workers.
beforeAll(async () => {
    await import('@/sync/domains/state/storageStore');
    await import('@/sync/ops/actions/defaultActionExecutor');
}, 600_000);
afterEach(async () => {
    await disposeApiTokenSettingsControllerHarnesses();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

async function harness(options: ApiTokenSettingsControllerHarnessOptions = {}) {
    const created = await createApiTokenSettingsControllerHarness(options);
    created.controller.setCreateDraft({ label: 'Integration', expiryPreset: '90d', encryptionAccess: true });
    return created;
}

describe('trusted token UI encryption lifecycle', () => {
    it.each(['plain', 'e2ee'] as const)('opens a plain token-list label only for a persisted %s Account', async (mode) => {
        const row = {
            tokenId: '11111111-1111-4111-8111-111111111111',
            label: { content: { t: 'plain', v: 'Build runner' }, recipientEnvelope: null },
            displayPrefix: 'hap_v1_11111111', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const { controller } = await harness({ mode, rows: [row] });
        await controller.refresh();
        // An encrypted Account never shows a plain label's text; the connection stays listed, unnamed.
        expect(controller.getState()).toMatchObject({
            phase: 'ready', listError: null, tokens: [{ ...row, label: mode === 'plain' ? 'Build runner' : '' }],
        });
        expect(controller.getState().encryptionAvailability).toBe('unchecked');
        controller.retire();
    }, 180_000);

    it('keeps a connection whose encrypted label cannot be opened, unnamed, so the person can still withdraw it', async () => {
        const base = {
            displayPrefix: 'hap_v1_22222222', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const unreadable = {
            ...base, tokenId: '22222222-2222-4222-8222-222222222222',
            // Well-formed, but sealed to no key this device holds.
            label: {
                content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(7), 'base64') },
                recipientEnvelope: {
                    encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(9), 'base64'),
                    recipientContentPublicKeyFingerprint: 'a'.repeat(64),
                },
            },
        };
        const { controller } = await harness({ mode: 'e2ee', rows: [unreadable] });
        await controller.refresh();
        expect(controller.getState()).toMatchObject({
            phase: 'ready', listError: null, tokens: [{ tokenId: unreadable.tokenId, label: '' }],
        });
        await expect(controller.revokeToken(unreadable.tokenId)).resolves.toBe(true);
        expect(controller.getState().tokens).toEqual([]);
        controller.retire();
    }, 180_000);

    it('keeps listed rows unnamed and carries the typed reason when the Account context cannot open labels', async () => {
        const row = {
            tokenId: '33333333-3333-4333-8333-333333333333',
            label: {
                content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(7), 'base64') },
                recipientEnvelope: {
                    encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).fill(9), 'base64'),
                    recipientContentPublicKeyFingerprint: 'a'.repeat(64),
                },
            },
            displayPrefix: 'hap_v1_33333333', createdAt: '2026-09-06T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        };
        const { controller, withdrawCurrentness, setReadiness, requests } = await harness({ mode: 'e2ee', rows: [row] });
        // The App has to ask for the Account's mode again, and the Home withdraws it at the HTTP boundary.
        invalidateAccountEncryptionModeCache();
        withdrawCurrentness();
        setReadiness('unavailable');
        await controller.refresh();
        const state = controller.getState();
        expect(state, JSON.stringify({ labelFailure: state.labelFailure, paths: requests.map(request => request.path) }))
            .toMatchObject({ phase: 'ready', listError: null, tokens: [{ tokenId: row.tokenId, label: '' }] });
        expect(state.labelFailure, JSON.stringify(requests.map(request => request.path))).toBeTruthy();
        expect(['cancelled', 'scope-retired']).not.toContain(state.labelFailure);
        controller.retire();
    }, 180_000);

    it('never probes encryption currentness during ordinary list refresh', async () => {
        const { controller, requests, withdrawCurrentness } = await harness();
        await controller.refresh();
        expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(false);
        withdrawCurrentness();
        await controller.refresh();
        expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(false);
        expect(controller.getState()).toMatchObject({ phase: 'ready' });
        controller.retire();
    }, 180_000);

    it('probes authoritative readiness lazily when encrypted creation is opened', async () => {
        const { controller, requests } = await harness();
        await controller.refreshEncryptionAvailability();
        expect(requests.filter((request) => request.path.endsWith('/currentness'))).toHaveLength(1);
        expect(controller.getState().encryptionAvailability).toBe('ready');
        controller.retire();
    }, 180_000);

    it('tells a plain Account (keyless creation) from an encrypted one whose material is not usable here', async () => {
        const plain = await harness({ mode: 'plain' });
        expect(plain.controller.getState().encryptionAvailability).toBe('unchecked');
        await plain.controller.refreshEncryptionAvailability();
        expect(plain.controller.getState().encryptionAvailability).toBe('plain');
        plain.controller.retire();

        const unavailable = await harness({ readiness: 'unavailable' });
        await unavailable.controller.refreshEncryptionAvailability();
        expect(unavailable.controller.getState().encryptionAvailability).toBe('unavailable');
        unavailable.controller.retire();
    }, 180_000);

    it('keeps Account encryption unreadable while a restored Home has no identity', async () => {
        const { controller, requests } = await harness({ mode: 'plain', omitHomeIdentity: true });
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('unreadable');
        expect(requests.some(entry => entry.path === '/v1/account/encryption/currentness')).toBe(false);
        controller.retire();
    }, 180_000);

    it('seals an Account token label for the current Account and opens only the returned reader projection', async () => {
        const { controller, requests, scope } = await harness({ mode: 'e2ee' });
        controller.setCreateDraft({ label: 'Private deployment', expiryPreset: '90d', encryptionAccess: false });

        await controller.createToken();

        const request = requests.find((entry) => entry.path === '/v1/auth/api-tokens/create');
        expect(request?.body.label).toMatchObject({
            content: { t: 'encrypted' },
            recipients: [expect.objectContaining({ accountId: scope.accountId })],
        });
        expect(JSON.stringify(request?.body.label)).not.toContain('Private deployment');
        expect(controller.getState().reveal?.apiToken.label).toBe('Private deployment');
        controller.retire();
    }, 180_000);

    it('exposes the Team sign-in refusal and sends the unattended choice on retry', async () => {
        const { controller, requests } = await harness({ mode: 'e2ee', failure: 'team-authentication-required' });
        const grant = buildApiTokenDeploymentVersionAnswerGrantV1('environment');
        const draft = { label: 'Site', expiryPreset: '90d', access: 'limited', grant } as const;
        controller.setCreateDraft(draft);

        await controller.createToken();
        expect.soft(controller.getState().operationError).toBe('team_authentication_required');
        expect(controller.getState().reveal).toBeNull();

        controller.setCreateDraft({ ...draft, authorizeUnattendedTeamAccess: true });
        await controller.createToken();
        const creates = requests.filter(entry => entry.path === '/v1/auth/api-tokens/create');
        expect(creates.map(entry => entry.body.authorizeUnattendedTeamAccess)).toEqual([undefined, true]);
        expect(controller.getState().operationError).toBeNull();
        expect(controller.getState().reveal?.apiToken.hasUnattendedTeamAccess).toBe(true);
    }, 180_000);

    it('reveals only the bearer for a single-Environment version answer key on an encrypted Account', async () => {
        const { controller, requests } = await harness({ mode: 'e2ee' });
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('ready');
        const grant = buildApiTokenDeploymentVersionAnswerGrantV1('environment');
        controller.setCreateDraft({ label: 'Site', expiryPreset: '90d', access: 'limited', grant });

        await controller.createToken();

        const body = requests.find(entry => entry.path === '/v1/auth/api-tokens/create')?.body;
        expect(body?.grant).toEqual(grant);
        expect.soft(body).not.toHaveProperty('encryption');
        expect.soft(controller.getState().reveal).toMatchObject({
            token: `hap_v1_${body?.tokenId}_${'A'.repeat(43)}`,
            apiToken: { hasEncryptionAccess: false },
        });
        controller.retire();
    }, 180_000);

    it.each([false, true])('gives a limited token or Embed its own key and the signed statement of what it may do (Embed: %s)', async embed => {
        const { controller, requests, scope } = await harness({ mode: 'e2ee' });
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('ready');
        const { config: embedConfig, access: embedAccess } = DEFAULT_EMBED_DRAFT;
        const grant = embed ? buildEmbedParentGrantV1({ ...embedAccess, sites: ['https://embed.example'], targets: { sessions: ['chosen'], machines: [] } }, embedConfig)
            : { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.spawn_new' as const] }, permissionModes: ['default' as const] };
        controller.setCreateDraft({ label: 'Script', expiryPreset: '90d', access: 'limited', grant, ...(embed ? { embedConfig, encryptionAccess: true } : {}) });

        await controller.createToken();

        const body = requests.find(entry => entry.path === '/v1/auth/api-tokens/create')?.body;
        const access = AccountApiTokenEncryptionAccessSchema.parse((body?.encryption as { access: unknown }).access);
        if (access.v !== 3) throw new Error('Expected a limited token key');
        const credential = parseAccountApiTokenCredentialV1(controller.getState().reveal!.token);
        expect(credential).toMatchObject({ accountId: scope.accountId, permissionKeyHash: expect.any(String), wrappingSecret: expect.any(String) });
        expect(await verifyEmbedSessionRecipientBindingV2({ binding: access.embedSessionRecipientBinding, permissionKeyHash: credential!.permissionKeyHash!,
            expected: { homeId: access.serverIdentityId, accountId: scope.accountId, tokenId: String(body!.tokenId) } }))
            .toMatchObject({ grant: embed ? { ...grant, followsApprovalSettings: true } : grant, expiresAt: body!.expiresAt, computers: [] });
        expect(body!.grant).toEqual(grant);
        // What the Home receives doesn't hold the token's own secret.
        expect(JSON.stringify(body)).not.toContain(credential!.wrappingSecret);
        controller.retire();
    }, 180_000);

    it('saves an encrypted assistant connection’s current rules when its proof needs renewal', async () => {
        const tokenId = '55555555-5555-4555-8555-555555555555';
        const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
            oauth: { resource: 'https://home.test/mcp', scope: 'mcp:tools' } };
        const { controller, scope, encryption, requests } = await harness({ mode: 'e2ee', rows: [{
            tokenId, grant, label: { content: { t: 'plain', v: 'Assistant' }, recipientEnvelope: null },
            displayPrefix: 'hap_v1_55555555', createdAt: '2026-12-20T00:00:00.000Z',
            expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            parentTokenId: null, activeChildCount: 0, embedConfig: null,
        }] });
        await controller.refresh();
        expect(controller.beginAccessEdit(tokenId)).toBe(true);
        await vi.waitFor(() => expect(controller.getState().accessEdit).toMatchObject({ pending: false, signed: 'differs' }), { timeout: 30_000 });
        expect(await controller.saveAccessEdit()).toBe(true);
        const body = requests.find(({ path }) => path === '/v1/auth/api-tokens/update')?.body;
        expect(body).toMatchObject({ tokenId, grant });
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const { verifyRemoteAssistantConsentProofV2 } = await import('@happier-dev/protocol/crypto/remoteAssistantConsentProof');
        const accountContentRoot = (await encryption!.copyCurrentAccountContentRoot())!;
        expect(verifyRemoteAssistantConsentProofV2({
            accountContentRoot, serverIdentityId: getServerProfileById(scope.serverId)!.serverIdentityId!,
            accountId: scope.accountId, tokenId, grant,
            proof: typeof body?.oauthEncryptedContentProof === 'string' ? body.oauthEncryptedContentProof : undefined,
        })).toBe(true);
        controller.retire();
    }, 180_000);

    it('sends renewed proofs with a saved profile and Retry for the connections the Account can verify', async () => {
        const { controller, scope, encryption, putRow, requests } = await harness({ mode: 'e2ee' });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { executeUiApprovalProfileChange } = await import('@/sync/engine/settings/approvalProfileCatalog');
        const { executeUiApiTokenApprovalProfileAction } = await import('@/sync/engine/settings/approvalProfileConnections');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const { createRemoteAssistantConsentProofV2, verifyRemoteAssistantConsentProofV2 } =
            await import('@happier-dev/protocol/crypto/remoteAssistantConsentProof');
        const { holdApiTokenGrantForProfileUpdateV1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const profile: ApprovalProfileContentV1 = { name: 'Assistant', unlistedDefault: 'off',
                actions: { 'session.message.send': { enabled: true }, 'session.status.get': { enabled: true } } };
            const created = await executeUiApprovalProfileChange(account, { kind: 'create', profile });
            if (!created.ok || !created.profile) throw new Error('Could not create the profile');
            const prior = created.profile;
            const subject = { accountContentRoot: (await encryption!.copyCurrentAccountContentRoot())!, accountId: scope.accountId,
                serverIdentityId: getServerProfileById(scope.serverId)!.serverIdentityId!, tokenId: '55555555-5555-4555-8555-555555555555' };
            const assistant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1,
                oauth: { resource: 'https://home.test/mcp', scope: 'mcp:tools', encryptedContent: 'via_home' } };
            const original = materializeApiTokenApprovalProfileGrantV1(assistant, prior);
            const signed = (tokenId: string): ApiTokenGrantV1 => ({ ...original, oauth: { ...assistant.oauth!,
                encryptedContentProof: createRemoteAssistantConsentProofV2({ ...subject, tokenId, grant: original }) } });
            const edited = { ...profile, actions: { 'session.message.send': { enabled: true as const } } };
            const rules = projectApprovalProfileCredentialRulesV1(edited);
            const grant = holdApiTokenGrantForProfileUpdateV1(signed(subject.tokenId), rules);
            const alteredTokenId = '66666666-6666-4666-8666-666666666666';
            const row = { label: { content: { t: 'plain', v: 'Assistant' }, recipientEnvelope: null },
                displayPrefix: 'hap_v1_55555555', createdAt: '2026-12-20T00:00:00.000Z',
                expiresAt: null, lastUsedAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
                parentTokenId: null, activeChildCount: 0, embedConfig: null };
            putRow({ ...row, tokenId: subject.tokenId, grant });
            const { updateCurrentAccountApiToken } = await import('@/sync/api/account/apiTokens');
            const widened: NonNullable<ApiTokenGrantV1['actions']> = { families: [], ids: ['session.spawn_new'] };
            for (const candidate of [signed(subject.tokenId), grant]) {
                await updateCurrentAccountApiToken({ tokenId: subject.tokenId, grant: { ...candidate, actions: widened } });
                const sent = requests.filter(({ path }) => path === '/v1/auth/api-tokens/update').at(-1)?.body;
                const expectedGrant = { ...original, oauth: candidate.oauth };
                expect(sent?.grant).toEqual(expectedGrant);
                expect(verifyRemoteAssistantConsentProofV2({ ...subject, grant: expectedGrant,
                    proof: sent?.oauthEncryptedContentProof as string })).toBe(true);
            }
            putRow({ ...row, tokenId: subject.tokenId, grant });
            const altered = holdApiTokenGrantForProfileUpdateV1({ ...signed(alteredTokenId), permissionModes: ['default'] }, rules);
            putRow({ ...row, tokenId: alteredTokenId, grant: altered });

            const saved = await executeUiApprovalProfileChange(account, { kind: 'update',
                id: prior.id, expectedRevision: prior.revision, profile: edited });
            if (!saved.ok || !saved.profile) throw new Error('Could not save the profile');
            const expected = materializeApiTokenApprovalProfileGrantV1(assistant, saved.profile);
            const bulk = requests.filter(({ path }) => path === '/v1/auth/api-tokens/reapply-profile').at(-1)?.body;
            expect(bulk?.proofs).toEqual([{ tokenId: subject.tokenId, oauthEncryptedContentProof: expect.any(String) }]);
            const [proof] = bulk!.proofs as [{ oauthEncryptedContentProof: string }];
            expect(verifyRemoteAssistantConsentProofV2({ ...subject, grant: expected, proof: proof.oauthEncryptedContentProof })).toBe(true);

            const { reapplyCurrentAccountApiTokensProfile } = await import('@/sync/api/account/apiTokens');
            const { prepareConnectionProfile } = await import('@/sync/engine/settings/approvalProfileConnections');
            const prepared = await prepareConnectionProfile(account, prior.id, 'retry');
            if (!prepared.ok) throw new Error('Could not open the profile for Retry');
            await expect(reapplyCurrentAccountApiTokensProfile({ profileUpdate: { ...prepared.update, kind: 'retry' } }, { accountContext: account }))
                .resolves.toEqual({ updatedCount: 1, notUpdatedCount: 1 });

            await executeUiApiTokenApprovalProfileAction(account, { tokenId: subject.tokenId, profileId: prior.id }, 'retry');
            const single = requests.filter(({ path }) => path === '/v1/auth/api-tokens/update').at(-1)?.body;
            expect(single).toMatchObject({ tokenId: subject.tokenId, oauthEncryptedContentProof: proof.oauthEncryptedContentProof });
            await executeUiApiTokenApprovalProfileAction(account, { tokenId: alteredTokenId, profileId: prior.id }, 'retry');
            const refused = requests.filter(({ path }) => path === '/v1/auth/api-tokens/update').at(-1)?.body;
            expect(refused).toMatchObject({ tokenId: alteredTokenId });
            expect(refused).not.toHaveProperty('oauthEncryptedContentProof');
        } finally {
            account.dispose();
            controller.retire();
        }
    }, 180_000);

    describe('a limited token that follows an approval profile', () => {
        const tokenId = '44444444-4444-4444-8444-444444444444';
        const base: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'] };
        const rules = (...ids: string[]): ApprovalProfileContentV1 => ({ name: 'Script', unlistedDefault: 'off',
            actions: Object.fromEntries(ids.map(id => [id, { enabled: true as const }])) });

        /** A token its person signed with the profile's first rules. The profile has since got other rules. */
        async function withChangedProfile() {
            const home = await harness({ mode: 'e2ee' });
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const { executeUiApprovalProfileChange } = await import('@/sync/engine/settings/approvalProfileCatalog');
            const account = await captureLazyActionAccountContext(home.scope.serverId);
            const change = async (input: Parameters<typeof executeUiApprovalProfileChange>[1]) => {
                const result = await executeUiApprovalProfileChange(account, input);
                if (!result.ok) throw new Error(JSON.stringify(result));
                return result.profile!;
            };
            const first = await change({ kind: 'create', profile: rules('session.message.send') });
            const contentRoot = (await home.encryption!.copyCurrentAccountContentRoot())!;
            const { serverIdentityId: homeId } = await readHomeIdentity(home.scope.serverId);
            const expected = { homeId, accountId: home.scope.accountId, tokenId };
            const publicKey = encodeBase64(new Uint8Array(1216).fill(5), 'base64url');
            const signed = materializeApiTokenApprovalProfileGrantV1(base, first);
            const row = { tokenId, label: { content: { t: 'plain', v: 'Script' }, recipientEnvelope: null }, displayPrefix: 'hap_v1_44444444',
                createdAt: '2026-12-20T00:00:00.000Z', expiresAt: null, lastUsedAt: null, hasEncryptionAccess: true, hasUnattendedTeamAccess: false,
                parentTokenId: null, activeChildCount: 0, embedConfig: null, embedSessionRecipient: { publicKey,
                    binding: await signEmbedSessionRecipientBindingV2({ contentRoot, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)), payload: { v: 2, ...expected, recipientPublicKey: publicKey,
                        grant: signed, expiresAt: null, computers: [] } }) } };
            const second = await change({ kind: 'update', id: first.id, expectedRevision: first.revision,
                profile: rules('session.message.send', 'session.transcript.get') });
            account.dispose();
            const own = materializeApiTokenApprovalProfileGrantV1(base, second);
            return { ...home, row, own, open: async (grant?: ApiTokenGrantV1) => {
                if (grant) home.putRow({ ...row, grant });
                await home.controller.refresh();
                home.controller.beginAccessEdit(tokenId);
                await vi.waitFor(() => expect(home.controller.getState().accessEdit).toMatchObject({ pending: false, error: null }), { timeout: 30_000 });
                return home.controller.getState().accessEdit!;
            }, stated: async () => (await verifyEmbedSessionRecipientBindingV2({ contentRoot, expected,
                binding: (home.readRow(tokenId)!.embedSessionRecipient as { binding: string }).binding }))?.grant };
        }
        const readHomeIdentity = async (serverId: string) => {
            const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
            return { serverIdentityId: getServerProfileById(serverId)!.serverIdentityId! };
        };

        it('signs the new rules of the profile when it is opened and saved', async () => {
            const { controller, own, open, stated, readRow } = await withChangedProfile();
            // The Home gave the token the new rules when its person saved the profile.
            expect(await open(own)).toMatchObject({ grant: own, signed: 'differs' });
            expect(await controller.saveAccessEdit()).toBe(true);
            expect(await stated()).toEqual(own);
            expect(readRow(tokenId)!.grant).toEqual(own);
            // Nothing is left to sign.
            expect(await open()).not.toHaveProperty('signed');
            controller.retire();
        }, 180_000);

        it("never signs an Action that only the Home's row allows", async () => {
            const { controller, own, open, stated } = await withChangedProfile();
            const widened = { ...own, permissionModes: null, actions: { ...own.actions!, ids: [...own.actions!.ids, 'session.spawn_new'] } } as ApiTokenGrantV1;
            const edit = await open(widened);
            expect.soft(edit.grant).toEqual(own);
            // The person changes something else before saving.
            const changed = { ...edit.grant, targets: { sessions: [], machines: ['laptop'] } };
            controller.setAccessEditGrant(changed);
            expect(await controller.saveAccessEdit()).toBe(true);
            expect(await stated()).toEqual({ ...own, targets: changed.targets });
            controller.retire();
        }, 180_000);

        it("doesn't offer the Home's rules while the person's own can't be read", async () => {
            const { controller, own, putRow, row, withdrawCurrentness, requests } = await withChangedProfile();
            putRow({ ...row, grant: { ...own, permissionModes: null } });
            await controller.refresh();
            withdrawCurrentness();
            controller.beginAccessEdit(tokenId);
            await vi.waitFor(() => expect(controller.getState().accessEdit).toMatchObject({ pending: false, signed: 'unread', error: expect.any(String) }), { timeout: 30_000 });
            expect(await controller.saveAccessEdit()).toBe(false);
            expect(requests.filter(request => request.path.endsWith('/update'))).toEqual([]);
            controller.retire();
        }, 180_000);
    });

    it('withdraws stale encrypted readiness without blocking ordinary creation', async () => {
        const { controller, withdrawCurrentness } = await harness();
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('ready');
        withdrawCurrentness();
        const refresh = controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionAvailability).toBe('checking');
        await refresh;
        expect(controller.getState()).toMatchObject({
            encryptionAvailability: 'unreadable',
            createDraft: { encryptionAccess: false },
        });

        await controller.createToken();
        expect(controller.getState()).toMatchObject({
            createError: null,
            recoveryTokenId: null,
            reveal: { token: expect.stringMatching(/^hap_v1_/), apiToken: { hasEncryptionAccess: false } },
        });
        controller.retire();
    }, 180_000);

    it('admits ordinary creation while the optional availability read is still in flight', async () => {
        let finish!: () => void;
        const holdCurrentness = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ holdCurrentness });
        controller.setCreateDraft({ label: 'Integration', expiryPreset: '90d', encryptionAccess: false });
        const availability = controller.refreshEncryptionAvailability();
        try {
            await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(true));

            // The optional read is not a mutation: pressing Create must not return
            // silently with no pending state, no error and no notice.
            await controller.createToken();
            expect(controller.getState()).toMatchObject({
                createError: null,
                reveal: { token: expect.stringMatching(/^hap_v1_/) },
            });
        } finally {
            finish();
            await availability;
            controller.retire();
        }
    }, 180_000);

    it('cancels local preparation before dispatch without creating a token', async () => {
        let finish!: () => void;
        const holdCurrentness = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ holdCurrentness });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path.endsWith('/currentness'))).toBe(true));
        await expect(controller.requestRevealDismiss(async () => true, 'shared')).resolves.toBe(true);
        finish();
        await create;
        expect(requests.some((request) => request.path.endsWith('/create'))).toBe(false);
        expect(controller.getState()).toMatchObject({ reveal: null, recoveryTokenId: null, createPending: false });
        controller.retire();
    }, 180_000);

    it('retains the exact selector and reconciles the committed row after dismissal during dispatch', async () => {
        let finish!: () => void;
        const hold = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ hold });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path === '/v1/auth/api-tokens/create')).toBe(true));
        await expect(controller.requestRevealDismiss(async () => true, 'shared')).resolves.toBe(true);
        finish();
        await create;
        const createRequest = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        expect(controller.getState()).toMatchObject({
            reveal: null,
            createPending: false,
            createError: 'outcome_unknown',
            recoveryTokenId: createRequest?.body.tokenId,
            tokens: [expect.objectContaining({ tokenId: createRequest?.body.tokenId })],
        });
        expect(requests.filter((request) => request.path.endsWith('/list'))).toHaveLength(1);
        controller.retire();
    }, 180_000);

    it('suppresses all late results after the captured Account retires', async () => {
        let finish!: () => void;
        const hold = new Promise<void>((resolve) => { finish = resolve; });
        const { controller, requests } = await harness({ hold });
        const create = controller.createToken();
        await vi.waitFor(() => expect(requests.some((request) => request.path === '/v1/auth/api-tokens/create')).toBe(true));
        const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        retireActiveServerAccountScopeLifetime();
        finish();
        await create;
        expect(controller.getState()).toMatchObject({ reveal: null, tokens: [], recoveryTokenId: null, createPending: false });
        controller.retire();
    }, 180_000);

    it('preserves ordinary token access after unsupported encrypted creation', async () => {
        const { controller, requests } = await harness({ failure: 'unsupported' });
        await controller.createToken();
        expect(controller.getState()).toMatchObject({ createError: 'unsupported', recoveryTokenId: null, reveal: null });
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        controller.retire();
    }, 180_000);

    it.each(['conflict', 'account-disabled'] as const)('keeps known %s refusal typed and recovery-free', async (failure) => {
        const { controller } = await harness({ failure });
        await controller.createToken();
        expect(controller.getState()).toMatchObject({
            createError: failure === 'conflict' ? 'api_token_id_conflict' : 'account-disabled',
            recoveryTokenId: null,
            reveal: null,
        });
        controller.retire();
    }, 180_000);

    it('uses a fresh UUID when the user explicitly retries a pre-effect collision', async () => {
        const { controller, requests } = await harness({ failure: 'conflict' });
        await controller.createToken();
        await controller.createToken();
        const createIds = requests
            .filter((request) => request.path === '/v1/auth/api-tokens/create')
            .map((request) => request.body.tokenId);
        expect(createIds).toHaveLength(2);
        expect(createIds[0]).not.toBe(createIds[1]);
        expect(controller.getState().recoveryTokenId).toBeNull();
        controller.retire();
    }, 180_000);

    it.each([undefined, 1])('reveals only a correctly bound compound credential (switch witness %s)', async (accountScopedWriteV2At) => {
        const { controller, requests, encryption } = await harness({ accountScopedWriteV2At });
        // The sheet's Encryption access copy follows the wrapper a full token will actually receive.
        await controller.refreshEncryptionAvailability();
        expect(controller.getState().encryptionIssuesContentRoot).toBe(accountScopedWriteV2At !== undefined);
        await controller.createToken();
        expect(controller.getState().createError, requests.map(({ path }) => path).join(', ')).toBeNull();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        expect(created).toBeDefined();
        // The canonical create input carries the selector once, at the top level,
        // and the optional encryption arm is exactly `{ access }`.
        expect(typeof created!.body.tokenId).toBe('string');
        expect(Object.keys(created!.body.encryption as object)).toEqual(['access']);
        const reveal = controller.getState().reveal;
        expect(reveal?.token).toMatch(/^hapc_v1_/);
        const parsed = parseAccountApiTokenCredentialV1(reveal!.token);
        if (!parsed?.contentPublicKey) throw new Error('Expected the encrypted API token to identify its Account content key');
        expect(JSON.stringify(requests)).not.toContain(reveal!.token);
        expect(JSON.stringify(requests)).not.toContain(parsed!.wrappingSecret);
        const encryptionAccess = AccountApiTokenEncryptionAccessSchema.parse(Reflect.get(created!.body.encryption as object, 'access'));
        const context = { serverIdentityId: parsed.serverIdentityId, accountId: parsed.accountId,
            tokenId: String(created!.body.tokenId), contentPublicKey: parsed.contentPublicKey };
        const wrappingSecret = decodeBase64(parsed!.wrappingSecret, 'base64url');
        expect(encryptionAccess.v).toBe(accountScopedWriteV2At === undefined ? 1 : 2);
        if (encryptionAccess.v === 2) {
            expect(parsed!.accountXWingPublicKey).toBe(encryptionAccess.accountXWingPublicKey);
            expect(await openApiTokenEncryptionAccessV2({
                context: { ...context, accountXWingPublicKey: parsed!.accountXWingPublicKey! }, wrappingSecret, encryptionAccess,
            })).toEqual({ contentPrivateKey: encryption!.getContentPrivateKey(), contentRoot: await encryption!.copyCurrentAccountContentRoot() });
        } else if (encryptionAccess.v === 1) {
            expect(parsed!.accountXWingPublicKey).toBeUndefined();
            expect(openApiTokenEncryptionAccessV1({ context, wrappingSecret, encryptionAccess })).toEqual(encryption!.getContentPrivateKey());
        }
        controller.clearReveal();
        expect(controller.getState().reveal).toBeNull();
        controller.retire();
    }, 180_000);

    it.each(['network', 'malformed'] as const)('preserves the requested UUID only after outcome-unknown %s settlement', async (failure) => {
        const { controller, requests } = await harness({ failure });
        await controller.createToken();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        const tokenId = created?.body.tokenId;
        expect(controller.getState()).toMatchObject({ reveal: null, createPending: false, recoveryTokenId: tokenId });
        expect(controller.getState().recoveryTokenId).toBeTruthy();
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        await controller.refresh();
        await controller.revokeToken(controller.getState().recoveryTokenId!);
        expect(requests.find((request) => request.path.endsWith('/revoke'))?.body).toEqual({ tokenId });
        expect(controller.getState().recoveryTokenId).toBeNull();
        controller.retire();
    }, 180_000);

    it('clears recovery after a mismatched response is absent from the authoritative list', async () => {
        const { controller, requests } = await harness({ failure: 'mismatch' });
        await controller.createToken();
        const created = requests.find((request) => request.path === '/v1/auth/api-tokens/create');
        const requestedTokenId = created?.body.tokenId;
        expect(requestedTokenId).toBeTruthy();
        expect(controller.getState()).toMatchObject({
            createError: 'invalid_response',
            recoveryTokenId: null,
            reveal: null,
        });
        expect(requests.filter((request) => request.path.endsWith('/create'))).toHaveLength(1);
        expect(requests.filter((request) => request.path.endsWith('/list'))).toHaveLength(1);
        expect(requests.some((request) => request.path.endsWith('/revoke'))).toBe(false);
        controller.retire();
    }, 180_000);
});
