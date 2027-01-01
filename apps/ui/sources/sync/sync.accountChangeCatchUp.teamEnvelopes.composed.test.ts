// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeCatchUpHarness, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { captureFixtureServerCredentialScope } from '@/dev/testkit/harness/accountResourceRecipient';
import { createArtifactShareHome } from '@/dev/testkit/harness/artifactShareHome';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { TeamLabelEnvelopeRepairsV1Schema, type TeamLabelEnvelopeBindingV1 } from '@happier-dev/protocol/teams';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createPrivateLabelClientForAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

describe('sync AccountChange catch-up projection · Team envelope repair', () => {
    it.each(['Team wake', 'owner startup'] as const)('opens a Discussion message for a person invited before their first key (%s)', async (source) => {
        const { createDiscussionActionAdapter } = await import('./api/discussions/discussionActions');
        const { DiscussionCreateRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
        const { DiscussionRecipientKeyEnvelopeCommitInputV1Schema } = await import('@happier-dev/protocol/discussions/access');
        const { deriveDiscussionIdV1 } = await import('@happier-dev/protocol/discussions/sealedIdentityV1');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { recordItemShare } = await import('./ops/teams/shareRecordTransport');
        const homeId = 'srv_discussion_first_key';
        const ownerSecret = new Uint8Array(32).fill(82);
        const readerSecret = new Uint8Array(32).fill(83);
        const readerId = 'invited-reader';
        const credentials = { token: ACCOUNT_TOKEN, secret: encodeBase64(ownerSecret, 'base64url') };
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: ACCOUNT_ID, homeId, secret: ownerSecret });
        const owner = await createEncryptionFromAuthCredentials(credentials);
        const reader = await createEncryptionFromAuthCredentials({ token: 'reader-fixture', secret: encodeBase64(readerSecret, 'base64url') });
        const ownerScope = { accountId: ACCOUNT_ID, serverId: homeId };
        const context = { surface: 'ui' as const, serverId: homeId };
        const creationLocalId = 'before-first-key';
        const discussionId = deriveDiscussionIdV1({ createdByAccountId: ACCOUNT_ID, creationLocalId })!;
        const root = `/v1/discussions/${discussionId}`;
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Ready to review' }] };
        const kv = createAccountKvHttpFixture();
        let create: ReturnType<typeof DiscussionCreateRequestV1Schema.parse> | undefined;
        let invited = false;
        let recipient: Awaited<ReturnType<typeof makeSignedAccountResourceRecipient>> | undefined;
        let recipientEnvelope: string | null = null;
        const readDiscussion = (forOwner: boolean) => {
            if (!create) throw new Error('Discussion has not been created');
            const message = { id: 'first-message', discussionId, seq: 1, localId: 'message-local', authorAccountId: ACCOUNT_ID,
                accountActor: { v: 1, accountId: ACCOUNT_ID, profile: null }, producerV1: null, createdAt: 1,
                content: create.firstMessage.content, mentionedAccountIds: [] };
            const { discussionId: _id, mentionedAccountIds: _mentions, ...latestMessage } = message;
            const key = forOwner ? create.dataEncryptionKey : recipientEnvelope;
            return { firstMessage: message, discussion: { id: discussionId, ownerAccountId: ACCOUNT_ID, encryptionMode: 'e2ee',
                access: forOwner ? 'owner' : 'comment', anchor: null, creationLocalId, keyReadiness: !!key, dataEncryptionKey: key ?? null,
                titleContent: create.titleContent, latestMessage, messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0,
                recentAuthorAccountIds: [ACCOUNT_ID], archivedAt: null, recipientKeyPreparationRequired: forOwner && invited && !!recipient && !recipientEnvelope,
                capabilities: { postMessages: true, rename: forOwner, archive: forOwner, restore: false, askAgent: false,
                    sendToSession: false, manageAccess: forOwner, leave: !forOwner } } };
        };
        const ownerRequest = async (path: string, init?: RequestInit): Promise<Response> => {
            if (path.startsWith('/v1/account/encryption/currentness')) return jsonResponse(currentness);
            if (path === '/v1/discussions' && init?.method === 'POST') {
                create = DiscussionCreateRequestV1Schema.parse(JSON.parse(String(init.body)));
                return jsonResponse(readDiscussion(true));
            }
            if (path === `${root}/participants/invite`) {
                invited = true;
                return jsonResponse({ discussionId, ownerAccountId: ACCOUNT_ID, access: 'owner', grants: [], changed: true });
            }
            if (path === root) return jsonResponse({ discussion: readDiscussion(true).discussion });
            if (path === `${root}/data-key/recipients`) {
                return jsonResponse({ discussionId, ownerAccountId: ACCOUNT_ID, access: 'owner', encryptionMode: 'e2ee',
                    dataEncryptionKey: create?.dataEncryptionKey, callerDataEncryptionKey: create?.dataEncryptionKey,
                    recipients: invited ? [{ recipientAccountId: readerId,
                        contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                        ...(recipient ? { ...recipient.projection, contentPublicKeyFingerprint: recipient.verified.bindingFingerprint } : {}),
                        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] : [] });
            }
            if (path === `${root}/data-key/envelopes`) {
                const commit = DiscussionRecipientKeyEnvelopeCommitInputV1Schema.parse(JSON.parse(String(init?.body)));
                expect(commit.expectedDataEncryptionKey).toBe(create?.dataEncryptionKey);
                expect(commit.recipientKeyEnvelopes.map(entry => entry.recipientAccountId)).toEqual([readerId]);
                recipientEnvelope = commit.recipientKeyEnvelopes[0]!.encryptedDataKey;
                return jsonResponse({ appliedRecipientAccountIds: [readerId], skippedRecipientAccountIds: [] });
            }
            return Response.json({ error: 'discussion_not_found' }, { status: 404 });
        };
        const discussionReads: string[] = [];
        const restoreOwner = () => restoreTestAccount({ credentials, accountMode: 'e2ee', serverIdentityId: homeId, physicalRequest: (url, init) => {
            const { pathname, search } = new URL(url);
            if (pathname === '/v1/account/profile') return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false,
                ...(create && readDiscussion(true).discussion.recipientKeyPreparationRequired ? { discussions: true } : {}),
            } }));
            if (pathname.startsWith('/v1/kv')) return kv.handleFetch(url, init).then(response => response ?? jsonResponse({}));
            if (pathname.startsWith('/v1/discussions')) {
                if (!init?.method || init.method === 'GET') discussionReads.push(pathname);
                return ownerRequest(pathname + search, init);
            }
            if (pathname === '/v1/account/encryption/currentness') return ownerRequest(pathname + search, init);
            return undefined;
        } });
        await restoreOwner();
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope()!;
        await captureFixtureServerCredentialScope(scope.serverId);
        const author = createDiscussionActionAdapter({ accountE2eeCustody: 'absent', scope: ownerScope, serverIdentityId: homeId, request: ownerRequest,
            accountMode: 'e2ee', encryption: owner, availability: 'available' });
        expect(await author({ actionId: 'discussion.create', context, input: { creationLocalId, title: 'Review',
            firstMessage: { localId: 'message-local', content } } })).toMatchObject({ discussion: { id: discussionId } });
        await recordItemShare(scope, 'discussion', { id: discussionId, audience: { accountIds: [readerId], teamIds: [], groupIds: [] } });
        expect(await author({ actionId: 'discussion.invite', context, input: { discussionId,
            participant: { kind: 'account', accountId: readerId } } })).toMatchObject({ changed: true });
        const read = createDiscussionActionAdapter({ accountE2eeCustody: 'absent', scope: { ...ownerScope, accountId: readerId }, serverIdentityId: homeId, encryption: reader,
            availability: 'available', request: async () => jsonResponse({ discussion: readDiscussion(false).discussion }) });
        const open = () => read({ actionId: 'discussion.get', context, input: { discussionId } });
        await expect(open()).resolves.toMatchObject({ discussion: { keyReadiness: false, latestMessage: { content: null } } });

        recipient = await makeSignedAccountResourceRecipient({ homeId, accountId: readerId, recoverySecret: readerSecret });
        if (source === 'owner startup') {
            await account?.dispose();
            await restoreOwner();
        } else {
            changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'account',
                entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 1 });
            const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness;
            await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        }
        await waitForHomeGovernance(async () => expect(await open()).toMatchObject({ discussion: {
            keyReadiness: true, latestMessage: { content },
        } }));

        if (source === 'owner startup') {
            await account?.dispose();
            discussionReads.length = 0;
            await restoreOwner();
            const runtime = syncRuntime as unknown as {
                bootstrapEnvelopeRepairProfile: object | null;
                teamResourceEnvelopeSync: { awaitQueue(): Promise<void> };
            };
            await waitForHomeGovernance(() => expect(runtime.bootstrapEnvelopeRepairProfile).toBeNull());
            await runtime.teamResourceEnvelopeSync.awaitQueue();
            expect(discussionReads).toEqual([]);
        }
    });

    it.each([200, 503])('hands over the serving receipt while the press that shares its Environment is still saving (owed list answers %s)', async owedStatus => {
        const homeId = 'srv_environment_share';
        const secret = new Uint8Array(32).fill(74);
        const credentials = { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') };
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: ACCOUNT_ID, homeId, secret });
        const home = await createArtifactShareHome({ homeId, ownerAccountId: ACCOUNT_ID, currentness });
        const kv = createAccountKvHttpFixture();
        const owedReads: string[] = [];
        await restoreTestAccount({ credentials, accountMode: 'e2ee', serverIdentityId: homeId, physicalRequest: (url, init) => {
            const { pathname: path } = new URL(url);
            if (path === '/v1/account/encryption/currentness') return Promise.resolve(jsonResponse(currentness));
            if (path === '/v1/account/profile') return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false } }));
            if (path.startsWith('/v1/kv')) return kv.handleFetch(url, init).then(response => response ?? jsonResponse({}));
            if (path.endsWith('/owed')) {
                owedReads.push(path);
                if (owedStatus !== 200) return Promise.resolve(Response.json({}, { status: owedStatus }));
            }
            if (/^\/v1\/artifacts\/[^/]+\/access\/grants$/u.test(path) && init?.method === 'PUT') {
                home.grants.add(JSON.parse(String(init.body)).principal.accountId);
                return Promise.resolve(jsonResponse({ artifactId: path.split('/')[3], ownerAccountId: ACCOUNT_ID, access: 'owner', changed: true,
                    grants: [{ principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view', createdByAccountId: ACCOUNT_ID, createdAt: 1,
                        display: { name: 'Carol', username: 'carol' } }] }));
            }
            return path.startsWith('/v1/artifacts/') || (path === '/v1/artifacts' && init?.method === 'POST') ? home.request(path, init) : undefined;
        } });
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        await waitForHomeGovernance(() => expect(getActiveServerAccountScope()).not.toBeNull());
        const scope = getActiveServerAccountScope()!;
        await (syncRuntime as unknown as { teamResourceEnvelopeSync: { awaitQueue(): Promise<void> } }).teamResourceEnvelopeSync.awaitQueue();
        const { createArtifactWithHeaderViaApi } = await import('./engine/artifacts/syncArtifacts');
        await captureFixtureServerCredentialScope(scope.serverId);
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const create = (header: Record<string, unknown>) => createArtifactWithHeaderViaApi({ credentials, serverId: scope.serverId, encryption,
            artifactDataKeys: new Map(), request: home.request, header, body: '{}', savedBy: { kind: 'person', accountId: ACCOUNT_ID }, addArtifact: () => {} });
        const link = await create({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Database' });
        const receipt = await create(nameArtifactProjectSourceV1({ ...createDeploymentReceiptArtifactHeaderV1('Release', { steps: [] }),
            targetLinkArtifactId: link, environmentId: 'environment-1' }, 'project-1', { kind: 'account', accountId: ACCOUNT_ID }));
        // The Home already lists Dave; the owner never chose him.
        home.grants.add('dave');
        owedReads.length = 0;

        const { renderHook } = await import('@/dev/testkit');
        const { act } = await import('react-test-renderer');
        const { useDocumentShareController } = await import('@/components/sharing/documents/useDocumentShareController');
        const hook = await renderHook(() => useDocumentShareController({ artifactId: link, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, scope }));
        try {
            await act(async () => { hook.getCurrent().actions.addPrincipal({ kind: 'account', accountId: 'carol' }); });
            // The person appears as saved once the press has settled; the receipt is there by then.
            await waitForHomeGovernance(() => expect(hook.getCurrent().model.grants).toMatchObject([
                { principal: { key: 'account:carol' }, operation: { kind: 'idle' } }]));
            expect(owedReads).toContain('/v1/artifacts/access/recipients/owed');
            expect(owedReads.filter(path => !path.startsWith('/v1/artifacts/'))).toEqual([]);
            expect(home.holders(link)).toEqual(['carol']);
            expect(home.holders(receipt)).toEqual(owedStatus === 200 ? ['carol'] : []);
            expect(hook.getCurrent().issue).toBeUndefined();
        } finally {
            await hook.unmount();
        }
    });

    it('passes a missed key on to the other Team member before the Account deletion review names what will lock', async () => {
        const homeId = 'srv_deletion_review';
        const secret = new Uint8Array(32).fill(77);
        const credentials = { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') };
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: ACCOUNT_ID, homeId, secret });
        const home = await createArtifactShareHome({ homeId, ownerAccountId: ACCOUNT_ID, currentness });
        const kv = createAccountKvHttpFixture();
        let owedReads = 0;
        let homeAnswers = true;
        await restoreTestAccount({ credentials, accountMode: 'e2ee', serverIdentityId: homeId, physicalRequest: (url, init) => {
            const { pathname: path } = new URL(url);
            if (path === '/v1/account/encryption/currentness') return Promise.resolve(jsonResponse(currentness));
            if (path === '/v1/account/profile') return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false } }));
            if (path.startsWith('/v1/kv')) return kv.handleFetch(url, init).then(response => response ?? jsonResponse({}));
            if (path === '/v1/artifacts/access/recipients/owed') {
                owedReads += 1;
                if (!homeAnswers) return Promise.resolve(Response.json({}, { status: 503 }));
            }
            return path.startsWith('/v1/artifacts/') ? home.request(path, init) : undefined;
        } });
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        await waitForHomeGovernance(() => expect(getActiveServerAccountScope()).not.toBeNull());
        const scope = getActiveServerAccountScope()!;
        const queue = (syncRuntime as unknown as { teamResourceEnvelopeSync: { awaitQueue(): Promise<void> } }).teamResourceEnvelopeSync;
        await queue.awaitQueue();
        const { createArtifactWithHeaderViaApi } = await import('./engine/artifacts/syncArtifacts');
        await captureFixtureServerCredentialScope(scope.serverId);
        const runbook = await createArtifactWithHeaderViaApi({ credentials, serverId: scope.serverId,
            encryption: await createEncryptionFromAuthCredentials(credentials), artifactDataKeys: new Map(), request: home.request,
            header: { kind: 'note', title: 'Runbook' }, body: '{}', owner: { kind: 'team', teamId: 'team-1' },
            savedBy: { kind: 'person', accountId: ACCOUNT_ID }, addArtifact: () => {} });

        // Carol can take the key from now on, but the Home doesn't answer the one background run her promotion starts.
        home.grants.add('carol');
        homeAnswers = false;
        owedReads = 0;
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'account',
            entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 1 });
        await (syncRuntime as unknown as SyncAccountChangeCatchUpHarness).resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        await waitForHomeGovernance(() => expect(owedReads).toBeGreaterThan(0));
        await queue.awaitQueue();
        homeAnswers = true;
        expect(home.holders(runbook)).toEqual([]);

        const { createUiAccountErasureReviewReader } = await import('./ops/actions/accountLifecycleActionDeps');
        const review = await createUiAccountErasureReviewReader({ accountId: ACCOUNT_ID, serverId: scope.serverId, assertCurrent: () => {},
            readArtifactHeaders: async () => [],
            // The Home names an item only while nobody else holds its key.
            request: async () => Response.json({ sharedEnvironments: [], sharedEnvironmentsUnavailable: false,
                teamEnvironmentsLosingContent: home.holders(runbook).length ? [] : [{ artifactId: runbook, teamName: 'On-call' }] }),
        })({ accountId: ACCOUNT_ID, context: { surface: 'ui' } } as never);
        expect(home.holders(runbook)).toEqual(['carol']);
        expect(review).toMatchObject({ sharedEnvironments: [] });
        expect(review).not.toHaveProperty('teamItemsEnding');
    });

    it.each([
        { entity: 'team_group', field: 'name' },
        { entity: 'team_group', field: 'description' },
        { entity: 'team_credential_resource', field: 'displayName' },
    ] as const)('automatically distributes an existing $entity $field on the membership-change wake', async ({ entity, field }) => {
        const credentials = { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(71), 'base64url') };
        const owner = await createEncryptionFromAuthCredentials(credentials);
        const newcomer = await createEncryptionFromAuthCredentials({ token: 'hdr.eyJzdWIiOiJuZXcifQ.sig',
            secret: encodeBase64(new Uint8Array(32).fill(72), 'base64url') });
        const homeId = 'srv_team_label_repair';
        const [ownerCurrentness, newcomerCurrentness] = await Promise.all([
            createSealingLegacyAccountEncryptionCurrentnessFixture({ homeId, accountId: ACCOUNT_ID, secret: new Uint8Array(32).fill(71) }),
            createSealingLegacyAccountEncryptionCurrentnessFixture({ homeId, accountId: 'new', secret: new Uint8Array(32).fill(72) }),
        ]);
        // The Home names each member with the signed recipient that a label key is sealed to.
        const recipient = (accountId: string, key: Uint8Array) => {
            const { recipientEd25519Pk, signedXWingRecipient } = accountId === 'new' ? newcomerCurrentness : ownerCurrentness;
            return {
                account: { kind: 'account' as const, accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
                readiness: { status: 'available' as const, contentPublicKey: encodeBase64(key, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(key) }, envelopeStatus: 'missing' as const,
                recipientEd25519Pk, signedXWingRecipient,
            };
        };
        const binding = { entity, field, id: 'label-before-join' } as TeamLabelEnvelopeBindingV1;
        const labelClient = createPrivateLabelClientForAccountContext({ accountId: ACCOUNT_ID, homeId, isCurrent: () => true,
            readXWingPublicKey: () => owner.readOwnAccountXWingPublicKey(),
            resolveContentEncryptionMode: async () => 'e2ee', decryptEncryptionKey: key => owner.decryptEncryptionKey(key, { serverId: homeId, accountId: ACCOUNT_ID, dataKeyPurpose: 'private-label' }),
            request: async () => ({ ok: true, body: { contentEncryptionMode: 'e2ee', recipients: [recipient(ACCOUNT_ID, owner.contentDataKey)] } }),
        });
        const stored = await labelClient.seal({ owner: { kind: 'team', teamId: 'team-before-join' }, binding, value: 'Saved before join' });
        if (!stored) throw new Error('Expected sealed fixture');
        const projection = { content: stored.content, recipientEnvelope: stored.recipients[0]!.envelope };
        let joined = false;
        let repaired: ReturnType<typeof TeamLabelEnvelopeRepairsV1Schema.parse> | null = null;
        await restoreTestAccount({ credentials, accountMode: 'e2ee', serverIdentityId: homeId, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v1/account/encryption/currentness') {
                return Promise.resolve(jsonResponse(ownerCurrentness));
            }
            if (new URL(url).pathname !== '/v2/teams/label-envelopes') return undefined;
            if (init?.method === 'PATCH') {
                repaired = TeamLabelEnvelopeRepairsV1Schema.parse(JSON.parse(String(init.body)));
                return Promise.resolve(jsonResponse({ ok: true }));
            }
            return Promise.resolve(jsonResponse({ teams: joined ? [{ teamId: 'team-before-join',
                labels: [{ binding, label: projection,
                    recipients: [recipient(ACCOUNT_ID, owner.contentDataKey), recipient('new', newcomer.contentDataKey)] }] }] : [] }));
        } });
        joined = true;
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'account',
            entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 1 });
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness;
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        await waitForHomeGovernance(() => expect(repaired).not.toBeNull());
        const published = TeamLabelEnvelopeRepairsV1Schema.parse(repaired).labels[0]!.label;
        expect(published.content).toEqual(stored.content);
        const newEnvelope = published.recipients.find(row => row.accountId === 'new');
        const reader = createPrivateLabelClientForAccountContext({ accountId: 'new', isCurrent: () => true,
            resolveContentEncryptionMode: async () => 'e2ee', request: async () => null,
            decryptEncryptionKey: key => newcomer.decryptEncryptionKey(key, { serverId: homeId, accountId: 'new', dataKeyPurpose: 'private-label' }) });
        expect(await reader.open({ binding, label: { content: published.content,
            recipientEnvelope: newEnvelope?.envelope ?? null }, readPolicy: { kind: 'team-resource' } })).toBe('Saved before join');
    });

    it.each(['bootstrap candidate', 'preset change after Profile'] as const)(
        'repairs a preset for a later Team member after Sessions settles (%s)',
        async (source) => {
        const { default: nacl } = await import('tweetnacl');
        const { openManagedMachinePresetRecipientProjectionWithDataKeyV1, projectManagedMachinePresetForRecipientV1 } =
            await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
        const { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { MachinePresetActionInputSchemasV1 } = await import('@happier-dev/protocol/machines/managed/machinePresetActionsV1');
        const { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } =
            await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
        const managerSecret = new Uint8Array(32).fill(75);
        const memberSecret = new Uint8Array(32).fill(76);
        const managerCredentials = { token: ACCOUNT_TOKEN, secret: encodeBase64(managerSecret, 'base64url') };
        const manager = await createEncryptionFromAuthCredentials(managerCredentials);
        const member = await createEncryptionFromAuthCredentials({ token: 'member-fixture', secret: encodeBase64(memberSecret, 'base64url') });
        const homeId = 'srv_owed_preset_fixture';
        const [managerCurrentness, memberCurrentness] = await Promise.all([
            createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: ACCOUNT_ID, homeId, secret: managerSecret }),
            createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: 'later-member', homeId, secret: memberSecret }),
        ]);
        const author = createManagedPresetRecipientCensusFixture({ accountId: ACCOUNT_ID,
            currentness: managerCurrentness, contentPublicKey: manager.contentDataKey });
        const newMember = createManagedPresetRecipientCensusFixture({ accountId: 'later-member',
            currentness: memberCurrentness, contentPublicKey: member.contentDataKey });
        const id = 'existing-team-preset';
        const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId: ACCOUNT_ID, encryption: manager,
            preset: { presetId: id, teamId: 'preset-team', content: { v: 1, name: 'Saved before join', setup: { scripts: [{ body: 'echo ready' }] } },
                recipientCensus: [author], randomBytes: nacl.randomBytes } });
        let recipients = [...sealed.recipients];
        let revision = 0;
        const openForMember = () => openManagedMachinePresetRecipientProjectionWithDataKeyV1({ presetId: id,
            projection: projectManagedMachinePresetForRecipientV1({ content: sealed.content, recipients, recipientAccountId: 'later-member' }),
            openDataKey: key => member.decryptEncryptionKey(key, { serverId: homeId, accountId: 'later-member', dataKeyPurpose: 'machine-preset' }),
        });
        await expect(openForMember()).resolves.toBeNull();

        const requests: string[] = [];
        let labelCensuses = 0;
        const owed = '/v1/machines/presets/recipient-census/owed';
        const update = '/v1/machines/presets/update';
        const sessionListStarted = createDeferred<void>();
        const sessionListReply = createDeferred<Response>();
        const repairReads: string[] = [];
        const restore = restoreTestAccount({ credentials: managerCredentials, accountMode: 'e2ee', serverIdentityId: homeId,
            physicalRequest: (url, init) => {
                const path = new URL(url).pathname;
                if (path === '/v2/sessions') {
                    sessionListStarted.resolve();
                    return sessionListReply.promise.then(response => response.clone());
                }
                if (path === '/v1/account/profile') {
                    expect(new URL(url).searchParams.get('includeRepairCandidates')).toBe('1');
                    return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                        artifacts: false, tasks: false, savedSecrets: false, machinePresets: source === 'bootstrap candidate', teamLabels: false,
                    } }));
                }
                if (path.endsWith('/owed')) repairReads.push(path);
                if (path === '/v1/account/encryption/currentness') {
                    return Promise.resolve(jsonResponse(managerCurrentness));
                }
                if (path === '/v2/teams/label-envelopes') {
                    labelCensuses++;
                    return Promise.resolve(jsonResponse({ teams: [] }));
                }
                if (!path.startsWith('/v1/machines/presets/')) return undefined;
                requests.push(`${init?.method ?? 'GET'} ${path}`);
                if (path === owed) return Promise.resolve(jsonResponse({ items: revision === 0 ? [{
                    homeId, id, expectedRevision: revision, content: sealed.content, recipients,
                    census: { kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [
                        { ...author, envelopeStatus: 'prepared' },
                        newMember,
                    ] },
                }] : [] }));
                if (path !== update) return undefined;
                const parsed = MachinePresetActionInputSchemasV1['machines.presets.update'].parse(JSON.parse(String(init?.body)));
                expect(parsed).toMatchObject({ homeId, id, expectedRevision: revision });
                expect(Object.keys(parsed.patch)).toEqual(['recipients']);
                recipients = parsed.patch.recipients ?? [];
                revision++;
                return Promise.resolve(jsonResponse({ kind: 'saved', preset: { id, homeId, revision, content: sealed.content,
                    contentEncryptionMode: 'e2ee', owner: { kind: 'team', teamId: 'preset-team' }, recipients } }));
            },
        });
        void restore.catch(() => {});
        const awaitRepairs = async () => {
            // Restore imports the Engine before starting the held Sessions read.
            const runtime = syncRuntime as unknown as {
                teamLabelEnvelopeSync: { awaitQueue(): Promise<void> };
                teamResourceEnvelopeSync: { awaitQueue(): Promise<void> };
            };
            await Promise.all([runtime.teamLabelEnvelopeSync.awaitQueue(), runtime.teamResourceEnvelopeSync.awaitQueue()]);
        };
        try {
            await sessionListStarted.promise;
            if (source === 'preset change after Profile') {
                changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'account',
                    entityId: MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 1 });
                const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness;
                await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
            }
            await awaitRepairs();
            expect(repairReads).toEqual([]);
            await expect(openForMember()).resolves.toBeNull();
        } finally {
            sessionListReply.resolve(jsonResponse({ sessions: [], nextCursor: null, hasNext: false }));
            await restore;
        }
        await waitForHomeGovernance(() => expect(revision).toBe(1));
        await awaitRepairs();
        expect(labelCensuses).toBe(0);
        expect(repairReads).toEqual([owed]);
        expect(requests).toEqual([`GET ${owed}`, `POST ${update}`]);
        await expect(openForMember()).resolves.toMatchObject({ name: 'Saved before join' });
    });

    // A Saved Secret shared with a Team before someone joined owes that member an envelope only its
    // custodian can write. The membership-change wake is when the custodian learns of it, so it asks
    // the owed census there too, not only when the custodian happens to open Saved Secrets.
    // Owned Tasks and Artifacts shared with a Team or Group owe later members a key the same way. With nothing
    // owed, each owner's owed census, including Machine Presets, costs exactly one request.
    it.each(['e2ee', 'plain'] as const)('asks only usable key holders to repair on boot and a replayed Team change (%s)', async mode => {
        let failLabelRead = false;
        const owedReads: string[] = [];
        const labelReads: string[] = [];
        const repairReads: string[] = [];
        const presetOwedPath = '/v1/machines/presets/recipient-census/owed';
        const expectedRepairReads = [
            'GET /v1/artifacts/access/recipients/owed',
            `GET ${presetOwedPath}`,
            `GET ${PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.owed}`,
            'GET /v1/tasks/recipients/owed',
        ];
        const credentials = mode === 'e2ee'
            ? { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(73), 'base64url') }
            : { token: ACCOUNT_TOKEN };
        await restoreTestAccount({ credentials, accountMode: mode, physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/encryption/currentness' && 'secret' in credentials) {
                return Promise.resolve(jsonResponse(createAccountEncryptionCurrentnessFixtureForCredentials(credentials)));
            }
            if (path === '/v1/account/profile') {
                return Promise.resolve(jsonResponse({ id: ACCOUNT_ID, repairCandidates: {
                    artifacts: false, tasks: false, savedSecrets: false, machinePresets: false, teamLabels: false,
                } }));
            }
            if (path === '/v2/teams/label-envelopes') {
                labelReads.push(init?.method ?? 'GET');
                if (failLabelRead) {
                    failLabelRead = false;
                    return Promise.resolve(Response.json({}, { status: 503 }));
                }
                return Promise.resolve(jsonResponse({ teams: [] }));
            }
            // The Task inventory and any per-resource census are the reverted O(owned) walk; record them too.
            if (path.startsWith('/v1/plugins/data/')) {
                repairReads.push(`${init?.method ?? 'GET'} ${path}`);
                return Promise.resolve(jsonResponse({ items: [] }));
            }
            if (path === '/v1/tasks' || path === presetOwedPath || path.endsWith('/recipients/owed') || path.endsWith('/recipients/census') || path.endsWith('/access/recipients')) {
                repairReads.push(`${init?.method ?? 'GET'} ${path}`);
                return Promise.resolve(jsonResponse(path === '/v1/tasks' ? { tasks: [] } : path === presetOwedPath ? { items: [] } : { items: [], nextCursor: null }));
            }
            if (path !== '/v1/account/saved-secrets/resources/envelope-census/owed') return undefined;
            owedReads.push(init?.method ?? 'GET');
            return Promise.resolve(jsonResponse({ resources: [] }));
        } });
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            teamLabelEnvelopeSync: { awaitQueue(): Promise<void> };
            teamResourceEnvelopeSync: { awaitQueue(): Promise<void> };
        };
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        await waitForHomeGovernance(() => expect(getActiveServerAccountScope()).not.toBeNull());
        await Promise.all([runtime.teamLabelEnvelopeSync.awaitQueue(), runtime.teamResourceEnvelopeSync.awaitQueue()]);
        expect({ labels: labelReads, savedSecrets: owedReads, repaired: repairReads.sort() }).toEqual({
            labels: [],
            savedSecrets: [],
            repaired: [],
        });
        owedReads.length = 0;
        labelReads.length = 0;
        repairReads.length = 0;
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 1, changedAt: 1, kind: 'account',
            entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 1 });
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        if (mode === 'e2ee') await waitForHomeGovernance(() => {
            expect(owedReads).toEqual(['GET']);
            expect(repairReads.sort()).toEqual(expectedRepairReads);
        });
        await Promise.all([runtime.teamLabelEnvelopeSync.awaitQueue(), runtime.teamResourceEnvelopeSync.awaitQueue()]);
        // The same read tells a plain Account's App which Teams wait for the names it shares.
        expect(labelReads).toEqual(['GET']);
        if (mode === 'plain') expect(repairReads).toEqual([]);
        await runtime.resumeSync('socket-reconnect');
        await Promise.all([runtime.teamLabelEnvelopeSync.awaitQueue(), runtime.teamResourceEnvelopeSync.awaitQueue()]);
        expect({ labels: labelReads, savedSecrets: owedReads, repaired: repairReads.sort() }).toEqual({
            labels: ['GET'], savedSecrets: mode === 'e2ee' ? ['GET'] : [],
            repaired: mode === 'e2ee' ? expectedRepairReads : [],
        });
        labelReads.length = 0;
        owedReads.length = 0;
        repairReads.length = 0;
        failLabelRead = true;
        changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 2, changedAt: 2, kind: 'account',
            entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: null }], nextCursor: 2 });
        await runtime.resumeSync('socket-reconnect');
        await Promise.all([runtime.teamLabelEnvelopeSync.awaitQueue(), runtime.teamResourceEnvelopeSync.awaitQueue()]);
        expect({ labels: labelReads, savedSecrets: owedReads, repaired: repairReads.sort() }).toEqual({
            labels: ['GET', 'GET'], savedSecrets: mode === 'e2ee' ? ['GET'] : [],
            repaired: mode === 'e2ee' ? expectedRepairReads : [],
        });
    });
});
