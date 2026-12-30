import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from "@happier-dev/protocol";
import { SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT } from "@happier-dev/protocol/sessions";
import { DiscussionCreateRequestV1Schema } from "@happier-dev/protocol/discussions/api";
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { artifactWriteAuthorityCeilingFromActionContextV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { auth } from '@/app/auth/auth';
import { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { initFilesLocalFromEnv, loadFiles } from '@/storage/blob/files';
import * as privateFiles from '@/storage/blob/files';
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { startRedisAdapterRecoveryCluster } from "@/testkit/redisAdapterRecoveryCluster";
import { createSessionHumanPresenceService } from "@/app/session/humanPresence/sessionHumanPresenceService";
import { registerSessionHumanPresenceSocketHandlers, releaseSessionHumanPresenceHoldAfterFinalCurrentness } from "@/app/session/humanPresence/registerSessionHumanPresenceSocketHandlers";
import { resolveArtifactAccessInTx, removeArtifactAccessGrantInTx, setArtifactAccessGrantInTx } from "./artifactAccessService";
import { createArtifactSharedFolderInTx, mutateArtifactSharedFolderGrantInTx, moveArtifactToSharedFolderInTx } from './artifactSharedFolderService';
import { createArtifact, updateArtifact } from "./artifactWriteService";
import { decideArtifactEditProposal } from './artifactEditProposalService';
import { readArtifactBlob } from './artifactBlobService';
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { setTeamMembershipStatusInTx } from "@/app/teams/memberships/membershipService";
import { setTeamMemberRoleForActorInTx } from "@/app/teams/memberships/memberAdministration";
import { applyTeamGroupContributionInTx } from "@/app/teams/groups/groupContributions";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { initEncrypt } from "@/modules/encrypt";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { setDiscussionGrant } from "@/app/discussions/accessService";
import { createDiscussion, postDiscussionMessage } from "@/app/discussions/mutations";
import { listDiscussions, readDiscussionMessageInTx } from "@/app/discussions/queries";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { createAttachmentApp } from '@/app/api/routes/discussions/discussionAttachments.testkit';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { artifactUpdateHandler } from '@/app/api/socket/artifactUpdateHandler';
import { restoreArtifactBodyRevision } from './artifactRevisionService';
import { registerArtifactUploadRoutes } from '@/app/api/routes/artifacts/registerArtifactUploadRoutes';
import { registerArtifactEditProposalRoutes } from '@/app/api/routes/artifacts/artifactEditProposalRoutes';

const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));

describe("Design collaboration", () => {
    let harness: Pick<LightSqliteHarness, 'close'>;
    beforeAll(async () => {
        const postgresUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (postgresUrl) {
            if (postgresUrl !== process.env.DATABASE_URL || process.env.HAPPIER_DB_PROVIDER !== 'postgres') {
                throw new Error('Use an isolated PostgreSQL test database');
            }
            initDbPostgres();
            harness = { close: shutdownDbClient };
            await db.$connect();
            const { auth } = await import("@/app/auth/auth");
            await auth.init();
            await initEncrypt();
            initFilesLocalFromEnv();
            await loadFiles();
            return;
        }
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-design-collaboration-", initAuth: true, initEncrypt: true, initFiles: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['update', 'proposal'] as const)('refuses inherited comment access before %s blob storage', async operation => {
        const [owner, commenter] = await Promise.all(['plain', 'plain'].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        await makeShareEligibleForTest(owner.id, commenter.id);
        const artifactId = crypto.randomUUID();
        expect(await createArtifact({ artifactId, actorUserId: owner.id,
            header: bytes({ kind: 'design_work.v1', title: 'Comment-only Design' }), body: bytes({ body: '{}' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        const authentication = createPresentUserSessionAccessAuthentication();
        const ownerActor = { actorAccountId: owner.id, authentication };
        const folder = await inTx(tx => createArtifactSharedFolderInTx(tx, { ...ownerActor, name: 'Comment-only folder' }));
        if (!folder.ok) throw new Error(folder.error);
        expect(await inTx(tx => mutateArtifactSharedFolderGrantInTx(tx, { ...ownerActor, folderId: folder.value.id,
            principal: { kind: 'account', accountId: commenter.id }, accessLevel: 'comment' }))).toMatchObject({ ok: true });
        expect(await inTx(tx => moveArtifactToSharedFolderInTx(tx, { ...ownerActor, artifactId, folderId: folder.value.id })))
            .toMatchObject({ ok: true });
        expect(await inTx(tx => resolveArtifactAccessInTx(tx, { actorAccountId: commenter.id, artifactId })))
            .toMatchObject({ level: 'comment' });
        const raw = Buffer.from('Replacement package');
        const blobId = crypto.randomUUID();
        const body = encodePlainArtifactStoredContent({ body: {
            blobId, sizeBytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex'), mime: 'application/vnd.happier.design-package.v1',
        } });
        const blob = { blobId, content: { t: 'plain' as const, v: raw.toString('base64') } };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const canvas = { ref: { serverId: 'test-home', artifactId }, revision };
        const target = { v: 1, ref: canvas.ref, baseRevision: revision, frameId: 'frame', frameRevision: 1, nodeId: 'label' };
        let proposalRef: Parameters<typeof decideArtifactEditProposal>[0]['proposalRef'] | undefined;
        if (operation === 'proposal') {
            const discussion = await createDiscussion({ ...ownerActor, request: DiscussionCreateRequestV1Schema.parse({
                creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Edit the label' } },
                anchor: { kind: 'canvas', canvas }, firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                    replyTarget: { kind: 'canvas_node', canvas }, content: { t: 'plain', v: {
                        kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Change the label' }] },
                    } } },
            }) });
            if (!discussion.ok) throw new Error(discussion.error);
            const proposed = await postDiscussionMessage({ ...ownerActor, discussionId: discussion.value.discussion.id, request: {
                localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: discussion.value.firstMessage.id },
                content: { t: 'plain', v: { kind: 'canvas_edit_proposal', proposal: {
                    v: 1, target, operations: [{ op: 'set_text', nodeId: 'label', text: 'Updated label' }],
                } } },
            } });
            if (!proposed.ok) throw new Error(proposed.error);
            proposalRef = { kind: 'discussion', discussion: { serverId: canvas.ref.serverId, discussionId: discussion.value.discussion.id },
                messageId: proposed.value.message.id };
        }
        if (operation === 'update') {
            const token = await auth.createToken(commenter.id, undefined, {
                signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
            });
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifactId}`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { body: encodePlainArtifactStoredContent({ body: 'Commenter replacement' }), expectedBodyVersion: 1 } });
                expect(response.statusCode, response.body).toBe(403);
                expect(response.json()).toEqual({ error: 'artifact_view_only' });
            }, { authentication: 'real' });
        }
        // Private-file I/O is the external boundary; all admission and blob preparation stay real.
        const write = vi.spyOn(privateFiles, 'writePrivateFile').mockRejectedValue(new privateFiles.PrivateStorageUnavailableError('backend_unavailable'));
        try {
            const result = operation === 'update'
                ? await updateArtifact({ actorUserId: commenter.id, artifactId, body: { bytes: privacyKit.decodeBase64(body), expectedVersion: 1 }, blob })
                : await decideArtifactEditProposal({ actorAccountId: commenter.id, authentication, kind: 'canvas', decision: 'accept',
                    proposalRef: proposalRef ?? (() => { throw new Error('Expected real Canvas proposal'); })(),
                    expectedRevision: revision, preparation: { canvas, body }, blob });
            expect(result).toEqual({ ok: false, error: operation === 'update' ? 'artifact_view_only' : 'doc_edit_proposal_edit_access_required' });
            expect(write).not.toHaveBeenCalled();
            expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId } })).toMatchObject({ bodyVersion: 1, currentBlobId: null });
            expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(0);
        } finally { write.mockRestore(); }
    });

    it('admits and projects restricted Team Artifact presence per socket credential', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
        const [owner, member] = await Promise.all([0, 1].map(() => db.account.create({ data: {
            publicKey: crypto.randomUUID(), encryptionMode: 'e2ee',
        } })));
        const team = await db.team.create({ data: { name: 'Restricted Work', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' },
        ] } } });
        const artifact = await db.artifact.create({ data: {
            id: crypto.randomUUID(), ownerTeamId: team.id, teamEncryptionMode: 'plain', kind: 'design_work.v1',
            header: bytes({ kind: 'design_work.v1', title: 'Restricted Design' }), body: bytes({ body: '{}' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        } });
        const evidence = [{ kind: 'home_method', methodId: 'key_challenge' }] as const;
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [...evidence],
        } } });
        const cluster = await startRedisAdapterRecoveryCluster();
        const services = cluster.nodes.map(node => createSessionHumanPresenceService({ io: node.io, clusterAccessChangePublicationEnabled: true }));
        const clients: ClientSocket[] = [];
        const location = { kind: 'artifact', artifactId: artifact.id };
        const declaration = { v: 1, sessionIds: [], artifactLocations: [location] };
        type Snapshot = { artifactId: string; viewers: Array<{ account: { accountId: string } }>; state: string };
        const watch = async (slot: string, index: number, accountId: string, qualified: boolean) => {
            const node = cluster.nodes[index];
            // The test transport supplies the credential facts a verified socket carries.
            node.io.on('connection', socket => {
                if (socket.handshake.auth.slot !== slot) return;
                socket.data.userId = accountId;
                socket.data.clientType = 'user-scoped';
                socket.data.authAuthority = 'present_user';
                socket.data.authTokenAuthenticationEvidence = qualified ? evidence : undefined;
                registerSessionHumanPresenceSocketHandlers({ presence: services[index], socket, accountId });
                releaseSessionHumanPresenceHoldAfterFinalCurrentness(socket);
            });
            const client = createClient(`http://127.0.0.1:${node.port}`, {
                path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false, auth: { slot },
            });
            clients.push(client);
            const snapshots: Snapshot[] = [];
            client.on(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, value => snapshots.push(value));
            await new Promise<void>((resolve, reject) => {
                client.once('connect', resolve);
                client.once('connect_error', reject);
                client.connect();
            });
            const result = await client.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration);
            return { result, snapshots };
        };
        try {
            const denied = await watch('without-evidence', 1, member.id, false);
            const allowed = await watch('with-evidence', 1, member.id, true);
            const peer = await watch('owner', 0, owner.id, true);
            expect(denied.result).toMatchObject({ ok: true, admittedArtifactLocations: [] });
            expect(allowed.result).toMatchObject({ ok: true, admittedArtifactLocations: [location] });
            expect(peer.result).toMatchObject({ ok: true, admittedArtifactLocations: [location] });
            const expected = [member.id, owner.id].sort();
            await expect.poll(() => [peer, allowed].map(({ snapshots }) => snapshots.at(-1)?.viewers.map(viewer =>
                viewer.account.accountId).sort())).toEqual([expected, expected]);
            expect(denied.snapshots).toEqual([]);
        } finally {
            clients.forEach(client => client.close());
            services.forEach(service => service.close());
            await cluster.close();
            vi.unstubAllEnvs();
        }
    }, 60_000);

    it("withdraws a connected Artifact viewer after direct, Team, Group and role access ends", async () => {
        const [owner, member] = await Promise.all([
            db.account.create({ data: { encryptionMode: "plain" } }),
            db.account.create({ data: { encryptionMode: "plain" } }),
        ]);
        const artifactId = crypto.randomUUID();
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, header: bytes({ kind: "design_work.v1", title: "Design" }),
            body: bytes({ body: "{}" }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await makeShareEligibleForTest(owner.id, member.id);
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            artifactId, actorAccountId: owner.id, principal: { kind: "account", accountId: member.id }, accessLevel: "view",
        }))).toMatchObject({ ok: true });
        const previewId = crypto.randomUUID();
        expect(await createArtifact({
            artifactId: previewId, actorUserId: owner.id, header: bytes({ kind: "design_preview.v1", title: "Preview" }),
            body: bytes({ body: "{}" }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        const team = await db.team.create({ data: { name: 'Design viewers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Design reviewers') } });
        const groupContribution = { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id,
            contribution: { kind: 'native' as const }, historyAccess: 'all_existing' as const };

        const cluster = await startRedisAdapterRecoveryCluster();
        const services = cluster.nodes.map(node => createSessionHumanPresenceService({ io: node.io, clusterAccessChangePublicationEnabled: true }));
        const clients: ClientSocket[] = [];
        async function connect(index: number, accountId: string): Promise<ClientSocket> {
            const node = cluster.nodes[index];
            // Socket authentication is the transport boundary for this fixture.
            node.io.on("connection", socket => {
                socket.data.userId = accountId;
                socket.data.clientType = "user-scoped";
                socket.data.authAuthority = "present_user";
                registerSessionHumanPresenceSocketHandlers({ presence: services[index], socket, accountId });
                releaseSessionHumanPresenceHoldAfterFinalCurrentness(socket);
            });
            const client = createClient(`http://127.0.0.1:${node.port}`, {
                path: "/v1/updates", transports: ["websocket"], autoConnect: false, reconnection: false,
            });
            clients.push(client);
            await new Promise<void>((resolve, reject) => {
                client.once("connect", resolve);
                client.once("connect_error", reject);
                client.connect();
            });
            return client;
        }
        try {
            const ownerSocket = await connect(0, owner.id);
            const memberSocket = await connect(1, member.id);
            const location = { kind: "artifact", artifactId };
            const declaration = { v: 1, sessionIds: [], artifactLocations: [location, { kind: "artifact", artifactId: previewId }] };
            type Snapshot = { artifactId: string; viewers: Array<{ account: { accountId: string } }>; state?: string };
            const ownerSnapshots: Snapshot[] = [];
            const snapshots: Snapshot[] = [];
            ownerSocket.on(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, value => ownerSnapshots.push(value));
            memberSocket.on(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, value => snapshots.push(value));
            const dbRequests: Array<{ action: string; model?: string; caller?: string }> = [];
            const stopObserving = observePrismaRequests(db, { before: request => {
                if (request.action === 'executeRaw' && typeof request.args === 'object' && request.args !== null
                    && 'query' in request.args && typeof request.args.query === 'string'
                    && /^SET (?:TRANSACTION READ ONLY|LOCAL statement_timeout = \d+)$/.test(request.args.query)) return;
                dbRequests.push({ action: request.action, model: request.model,
                    caller: new Error().stack?.split("\n").find(line => line.includes("humanPresence")) });
            } });
            const fetches = cluster.nodes.map(node => vi.spyOn(node.io.sockets.adapter, "fetchSockets"));
            try {
                for (const socket of [ownerSocket, memberSocket]) {
                    expect(await socket.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration))
                        .toMatchObject({ ok: true, admittedArtifactLocations: [location] });
                }
                // Each node projects independently. Start the idle sample once both have projected the join.
                const expectedViewers = [member.id, owner.id].sort();
                await expect.poll(() => [ownerSnapshots, snapshots].map(history =>
                    history.at(-1)?.viewers.map(viewer => viewer.account.accountId).sort()))
                    .toEqual([expectedViewers, expectedViewers]);
                expect(dbRequests.filter(({ action }) => /^(create|update|delete|upsert|executeRaw)/.test(action))).toEqual([]);
                fetches.forEach(fetch => fetch.mockClear());
                dbRequests.length = 0;
                await new Promise(resolve => setTimeout(resolve, 300));
                expect(fetches.reduce((count, fetch) => count + fetch.mock.calls.length, 0)).toBe(0);
                expect(dbRequests).toEqual([]);
            } finally {
                stopObserving();
                fetches.forEach(fetch => fetch.mockRestore());
            }
            expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, {
                artifactId, actorAccountId: owner.id, principal: { kind: "account", accountId: member.id },
            }))).toMatchObject({ ok: true, value: { changed: true } });
            await expect.poll(() => snapshots.at(-1)).toMatchObject({ artifactId, state: "withdrawn", viewers: [] });
            expect(await memberSocket.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration))
                .toMatchObject({ ok: true, admittedArtifactLocations: [] });

            await db.artifactGrant.create({ data: {
                artifactId, principalKind: 'team', teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
            expect(await memberSocket.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration))
                .toMatchObject({ ok: true, admittedArtifactLocations: [location] });
            await expect.poll(() => snapshots.at(-1)?.state).toBe('active');
            const changeMemberRole = (role: 'guest' | 'member') => inTx(tx => setTeamMemberRoleForActorInTx(tx, {
                teamId: team.id, actorAccountId: owner.id, membershipId: membership.id, role,
            }));
            expect(await changeMemberRole('guest')).toMatchObject({ ok: true });
            await expect.poll(() => snapshots.at(-1)).toMatchObject({ artifactId, state: 'withdrawn', viewers: [] });
            expect(await changeMemberRole('member')).toMatchObject({ ok: true });
            expect(await memberSocket.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration))
                .toMatchObject({ ok: true, admittedArtifactLocations: [location] });
            await expect.poll(() => snapshots.at(-1)?.state).toBe('active');
            await inTx(tx => setTeamMembershipStatusInTx(tx, {
                teamId: team.id, membershipId: membership.id, accountId: member.id, status: 'suspended',
            }));
            await expect.poll(() => snapshots.at(-1)).toMatchObject({ artifactId, state: 'withdrawn', viewers: [] });

            await inTx(tx => removeArtifactAccessGrantInTx(tx, {
                artifactId, actorAccountId: owner.id, principal: { kind: 'team', teamId: team.id },
            }));
            await inTx(tx => setTeamMembershipStatusInTx(tx, {
                teamId: team.id, membershipId: membership.id, accountId: member.id, status: 'active',
            }));
            await inTx(tx => applyTeamGroupContributionInTx(tx, { ...groupContribution, desired: 'present' }));
            await db.artifactGrant.create({ data: {
                artifactId, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
            expect(await memberSocket.timeout(5_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, declaration))
                .toMatchObject({ ok: true, admittedArtifactLocations: [location] });
            await expect.poll(() => snapshots.at(-1)?.state).toBe('active');
            await inTx(tx => applyTeamGroupContributionInTx(tx, { ...groupContribution, desired: 'absent' }));
            await expect.poll(() => snapshots.at(-1)).toMatchObject({ artifactId, state: 'withdrawn', viewers: [] });
        } finally {
            clients.forEach(client => client.close());
            services.forEach(service => service.close());
            await cluster.close();
        }
    }, 60_000);

    async function createTeamDesignWork() {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Design Team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const artifactId = crypto.randomUUID();
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, header: bytes({ kind: "design_work.v1", title: "Design" }),
            body: bytes({ body: "{}" }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await db.artifactGrant.create({ data: {
            artifactId, principalKind: "team", teamId: team.id, accessLevel: "edit", createdByAccountId: owner.id,
        } });
        return { artifactId, actorUserId: owner.id };
    }

    it.each(['direct', 'personal Team share', 'Team-owned'] as const)(
        "saves what the editing member may change, in Studio or through their Agent (%s)", async sharing => {
            const [owner, member] = await Promise.all([0, 1].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
            const team = await db.team.create({ data: { name: 'Design Team', memberships: { create: [
                { accountId: owner.id, role: 'owner' }, { accountId: member.id, role: 'member' },
            ] } } });
            await makeShareEligibleForTest(owner.id, member.id);
            const artifactId = crypto.randomUUID();
            const authentication = createPresentUserSessionAccessAuthentication();
            const ownerActor = { actorAccountId: owner.id, authentication };
            const memberActor = { actorAccountId: member.id, authentication };
            const teamOwner = sharing === 'Team-owned' ? { kind: 'team' as const, teamId: team.id } : undefined;
            expect(await createArtifact({
                artifactId, actorUserId: owner.id, owner: teamOwner,
                header: bytes({ kind: 'design_work.v1', title: 'Design' }), body: bytes({ body: 'Original' }),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            })).toMatchObject({ ok: true });
            const principal = sharing === 'direct' ? { kind: 'account' as const, accountId: member.id }
                : { kind: 'team' as const, teamId: team.id };
            const grant = async (accessLevel: 'edit' | 'view') => {
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { ...ownerActor, artifactId, principal, accessLevel })))
                    .toMatchObject({ ok: true });
            };
            await grant('edit');
            const token = await auth.createToken(member.id, undefined, {
                signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
            });
            const url = `/v1/artifacts/${artifactId}`;
            const headers = { authorization: `Bearer ${token}` };
            const ownerProjection = teamOwner ? { owner: teamOwner } : { ownerAccountId: owner.id };
            const content = encodePlainArtifactStoredContent({ body: 'Text layer saved by the member' });
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const read = async () => {
                    const response = await app.inject({ method: 'GET', url, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const context = { surface: 'plugin', authority: 'account_automation',
                    actionCaller: { kind: 'plugin', pluginId: 'design' } } as const;
                const save = (expectedBodyVersion: number, mounted: boolean) => {
                    const ceiling = artifactWriteAuthorityCeilingFromActionContextV1(
                        mounted ? { ...context, mountedHostedUiEffect: true } : context, true);
                    return app.inject({ method: 'POST', url,
                        headers: { ...headers, ...(ceiling ? { [AUTHORITY_CEILING_HEADER_V1]: ceiling } : {}) },
                        payload: { body: content, expectedBodyVersion } });
                };
                const initial = await read();
                expect(initial).toMatchObject({ access: 'edit', bodyVersion: 1 });
                expect(hasResourceAccessLevelV1(initial.access, 'edit')).toBe(true);
                const byAgent = await save(1, false);
                expect(byAgent.statusCode, byAgent.body).toBe(200);
                expect(byAgent.json()).toMatchObject({ success: true, bodyVersion: 2 });
                const saved = await save(2, true);
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ success: true, bodyVersion: 3 });
                expect(await read()).toMatchObject({ body: content, bodyVersion: 3, access: 'edit',
                    ...ownerProjection });

                const deniedStatus = teamOwner ? 403 : 404;
                const deleted = await app.inject({ method: 'DELETE', url, headers });
                expect(deleted.statusCode, deleted.body).toBe(deniedStatus);
                const reshared = await app.inject({ method: 'PUT', url: `${url}/access/grants`, headers,
                    payload: { artifactId, principal: { kind: 'account', accountId: owner.id }, accessLevel: 'view' } });
                expect(reshared.statusCode, reshared.body).toBe(403);
                const folder = await inTx(tx => createArtifactSharedFolderInTx(tx, { ...memberActor, name: 'My Designs' }));
                if (!folder.ok) throw new Error(folder.error);
                expect(await inTx(tx => moveArtifactToSharedFolderInTx(tx, { ...memberActor, artifactId, folderId: folder.value.id })))
                    .toEqual({ ok: false, error: 'artifact_folder_access_forbidden' });
                const transfer = await app.inject({ method: 'POST', url, headers,
                    payload: { body: content, expectedBodyVersion: 3, owner: { kind: 'account', accountId: member.id } } });
                expect(transfer.statusCode, transfer.body).toBe(400);

                await grant('view');
                const viewed = await read();
                expect(viewed).toMatchObject({ access: 'view', bodyVersion: 3 });
                expect(hasResourceAccessLevelV1(viewed.access, 'edit')).toBe(false);
                for (const mounted of [true, false]) {
                    const denied = await save(3, mounted);
                    expect.soft(denied.statusCode, denied.body).toBe(403);
                    expect.soft(denied.json()).toEqual({ error: 'artifact_view_only' });
                }
                const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
                const outsiderToken = await auth.createToken(outsider.id, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                });
                const invisible = await app.inject({ method: 'POST', url,
                    headers: { authorization: `Bearer ${outsiderToken}` },
                    payload: { body: content, expectedBodyVersion: 3 } });
                expect(invisible.statusCode, invisible.body).toBe(404);
                expect(await read()).toMatchObject({ body: content, bodyVersion: 3, ...ownerProjection });
            }, { authentication: 'real' });
        },
    );

    it("lets only the owner update a Design Preview in place and preserves its data key", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = crypto.randomUUID();
        const header = bytes({ kind: "design_preview.v1", title: "Preview" });
        const created = await createArtifact({
            artifactId, actorUserId: owner.id, header, body: bytes({ body: "published preview" }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        expect(created).toMatchObject({ ok: true });

        const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const input = { artifactId, actorUserId: owner.id, authentication };
        // A retained grant must never confer the owner's right to republish.
        await makeShareEligibleForTest(owner.id, recipient.id);
        await db.artifactGrant.create({ data: {
            artifactId, principalKind: 'account', accountId: recipient.id, createdByAccountId: owner.id, accessLevel: 'edit',
        } });
        const body = { expectedVersion: 1, bytes: bytes({ body: "replacement" }) };
        expect(await updateArtifact({ ...input, actorUserId: recipient.id, body }))
            .toEqual({ ok: false, error: "artifact_access_forbidden" });
        expect(await updateArtifact({ ...input, body })).toMatchObject({ ok: true, didWrite: true, body: { version: 2 } });
        expect(await db.artifactRevision.findUnique({ where: { artifactId_bodyVersion: { artifactId, bodyVersion: 1 } } }))
            .toMatchObject({ body: stored.body });
        expect(await restoreArtifactBodyRevision({ ...input, bodyVersion: 1, header,
            expectedRevision: { headerVersion: 1, bodyVersion: 2 },
        })).toEqual({ ok: false, error: "artifact_access_forbidden" });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const refused = await app.inject({ method: "POST", url: `/v1/artifacts/${artifactId}/revisions/1/restore`,
                headers: { "x-test-user-id": owner.id },
                payload: { header: privacyKit.encodeBase64(header), expectedHeaderVersion: 1, expectedBodyVersion: 2 },
            });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: "artifact_access_forbidden" });
        });
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId } }))
            .toMatchObject({ headerVersion: 1, bodyVersion: 2, dataEncryptionKey: stored.dataEncryptionKey });
    });

    it("saves a Team DesignWork over the socket for a person and for their Agent", async () => {
        const work = await createTeamDesignWork();
        const payload = { artifactId: work.artifactId,
            body: { data: encodePlainArtifactStoredContent({ body: "socket edit" }) } };
        async function send(authAuthority: "present_user" | "account_automation", expectedVersion: number) {
            const socket = createAuthenticatedFakeSocket({
                data: { userId: work.actorUserId, clientType: "user-scoped", authTokenKind: "account", authAuthority },
            });
            artifactUpdateHandler(work.actorUserId, socket as unknown as Parameters<typeof artifactUpdateHandler>[1]);
            const ack = vi.fn();
            await getSocketHandler(socket, "artifact-update")({ ...payload, body: { ...payload.body, expectedVersion } }, ack);
            return ack.mock.lastCall?.[0];
        }

        expect(await send("account_automation", 1)).toEqual({ result: "success", body: { version: 2, data: payload.body.data } });
        expect(await send("present_user", 2)).toEqual({ result: "success", body: { version: 3, data: payload.body.data } });
        expect(await db.artifact.findUnique({ where: { id: work.artifactId } })).toMatchObject({ bodyVersion: 3 });
    });

    it.each(['first message', 'reply'] as const)('commits an exact visual proposal from a %s and its replacement Blob as one edit', async (placement) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const dataEncryptionKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const blobWithBody = (text: string) => {
            const raw = Buffer.from(text);
            const blobId = crypto.randomUUID();
            const body = encodePlainArtifactStoredContent({ body: {
                blobId, sizeBytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex'), mime: 'application/vnd.happier.design-package.v1',
            } });
            return { body, blob: { blobId, content: { t: 'plain' as const, v: raw.toString('base64') } } };
        };
        const initial = blobWithBody('Initial package');
        expect(await createArtifact({ artifactId, actorUserId: owner.id, dataEncryptionKey,
            header: bytes({ kind: 'design_work.v1', title: 'Design proposal' }), body: privacyKit.decodeBase64(initial.body), blob: initial.blob,
        })).toMatchObject({ ok: true });
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const ref = { serverId: 'test-home', artifactId };
        const canvas = { ref, revision };
        const target = { v: 1, ref, baseRevision: revision, frameId: 'frame', frameRevision: 1, nodeId: 'label' };
        const actor = { actorAccountId: owner.id, authentication: createPresentUserSessionAccessAuthentication() };
        const proposalContent = { t: 'plain' as const, v: { kind: 'canvas_edit_proposal' as const, proposal: {
            v: 1 as const, target: { ...target, v: 1 as const },
            operations: [{ op: 'set_text' as const, nodeId: 'label', text: 'Updated label' }],
        } } };
        const discussion = await createDiscussion({ ...actor, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Edit the label' } },
            anchor: { kind: 'canvas', canvas }, firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                replyTarget: { kind: 'canvas_node', canvas }, content: placement === 'first message' ? proposalContent : { t: 'plain', v: {
                    kind: 'canvas_node_comment', node: target, content: { v: 1, parts: [{ t: 'text', text: 'Change the label' }] },
                } } },
        }) });
        if (!discussion.ok) throw new Error(discussion.error);
        const discussionId = discussion.value.discussion.id;
        let message = discussion.value.firstMessage;
        if (placement === 'reply') {
            const proposal = await postDiscussionMessage({ ...actor, discussionId, request: {
                localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: message.id },
                content: proposalContent,
            } });
            if (!proposal.ok) throw new Error(proposal.error);
            message = proposal.value.message;
        }
        expect(message.docEditProposalDispositionV1).toEqual({ state: 'open' });
        const proposalRef = { kind: 'discussion' as const, discussion: { serverId: ref.serverId, discussionId }, messageId: message.id };
        const replacement = blobWithBody('Updated package');
        const accept = { ...actor, proposalRef, kind: 'canvas' as const, decision: 'accept' as const, expectedRevision: revision,
            preparation: { canvas, body: replacement.body }, blob: replacement.blob };
        expect(await decideArtifactEditProposal({ ...accept, authentication: { ...actor.authentication, authority: 'account_automation' } }))
            .toMatchObject({ ok: false, error: 'doc_edit_proposal_present_person_required' });
        expect(await decideArtifactEditProposal({ ...accept, blob: { ...replacement.blob,
            content: { t: 'plain' as const, v: Buffer.from('Wrong bytes').toString('base64') } } })).toMatchObject({ ok: false });
        expect(await db.artifact.findUnique({ where: { id: artifactId } })).toMatchObject({ bodyVersion: 1, currentBlobId: initial.blob.blobId });
        expect(await db.discussionMessage.findUnique({ where: { id: proposalRef.messageId } }))
            .toMatchObject({ docEditProposalDispositionV1: { state: 'open' } });
        expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        registerArtifactEditProposalRoutes(app);
        registerArtifactUploadRoutes(app);
        try {
            const data = Buffer.from(replacement.blob.content.v, 'base64');
            const metadata = { kind: 'canvas-proposal-accept', artifactId, proposalRef, blobId: replacement.blob.blobId,
                t: 'plain', sizeBytes: data.length, expectedRevision: revision, preparation: accept.preparation };
            const upload = () => app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), data]),
            });
            // The limit drops while the bytes are stored, and the refused upload can't be deleted at once.
            const write = privateFiles.writePrivateFile;
            const storing = vi.spyOn(privateFiles, 'writePrivateFile').mockImplementationOnce(async (key, content) => {
                await write(key, content);
                vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', '1');
            });
            const deletion = vi.spyOn(privateFiles, 'deletePrivateFile').mockRejectedValueOnce(new Error('Storage unavailable'));
            try {
                const refused = await upload();
                expect(refused.statusCode, refused.body).toBe(413);
            } finally { storing.mockRestore(); deletion.mockRestore(); vi.unstubAllEnvs(); }
            expect(await db.artifact.findUnique({ where: { id: artifactId } })).toMatchObject({ bodyVersion: 1, currentBlobId: initial.blob.blobId });
            expect(await db.discussionMessage.findUnique({ where: { id: proposalRef.messageId } }))
                .toMatchObject({ docEditProposalDispositionV1: { state: 'open' } });
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(1);
            const response = await upload();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ proposalRef, docEditProposalDispositionV1: {
                state: 'accepted', acceptedRevision: { bodyVersion: 2 },
            } });
            const opposite = await app.inject({ method: 'POST', url: CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.decline, payload: { proposalRef } });
            expect(opposite.statusCode, opposite.body).toBe(200);
            expect(opposite.json()).toEqual(response.json());
        } finally {
            await app.close();
            restoreEnvironment();
        }
        expect(await db.artifact.findUnique({ where: { id: artifactId } })).toMatchObject({ bodyVersion: 2, currentBlobId: replacement.blob.blobId });
        expect(await readArtifactBlob({ actorAccountId: owner.id, artifactId, blobId: replacement.blob.blobId }))
            .toMatchObject({ ok: true, value: replacement.blob });
        expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(2);
    });

    it.each(['title', 'drawing'] as const)('decides a Canvas proposal after another editor changes the %s', async (changed) => {
        const [owner, editor] = await Promise.all(['plain', 'plain'].map(() =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const artifactId = crypto.randomUUID();
        const originalTitle = bytes({ kind: 'design_work.v1', title: 'Original title' });
        const renamedTitle = bytes({ kind: 'design_work.v1', title: 'Renamed by the other editor' });
        const otherDrawing = bytes({ body: 'Drawing by the other editor' });
        const proposedDrawing = bytes({ body: 'Drawing from the proposal' });
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, header: originalTitle, body: bytes({ body: 'Original drawing' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await makeShareEligibleForTest(owner.id, editor.id);
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            artifactId, actorAccountId: owner.id, principal: { kind: 'account', accountId: editor.id }, accessLevel: 'edit',
        }))).toMatchObject({ ok: true });

        const ref = { serverId: 'test-home', artifactId };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const canvas = { ref, revision };
        const authentication = createPresentUserSessionAccessAuthentication();
        const discussion = await createDiscussion({ actorAccountId: owner.id, authentication, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Edit the label' } },
            anchor: { kind: 'canvas', canvas }, firstMessage: {
                localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'canvas_node', canvas },
                content: { t: 'plain', v: { kind: 'canvas_edit_proposal', proposal: {
                    v: 1, target: { v: 1, ref, baseRevision: revision, frameId: 'frame', frameRevision: 1, nodeId: 'label' },
                    operations: [{ op: 'set_text', nodeId: 'label', text: 'Updated label' }],
                } } },
            },
        }) });
        if (!discussion.ok) throw new Error(discussion.error);
        const { discussion: { id: discussionId }, firstMessage } = discussion.value;
        const proposalRef = { kind: 'discussion', discussion: { serverId: ref.serverId, discussionId }, messageId: firstMessage.id };
        const afterEdit = changed === 'title' ? { headerVersion: 2, bodyVersion: 1 } : { headerVersion: 1, bodyVersion: 2 };
        expect(await updateArtifact({ artifactId, actorUserId: editor.id, authentication, ...(changed === 'title'
            ? { header: { bytes: renamedTitle, expectedVersion: 1 } }
            : { body: { bytes: otherDrawing, expectedVersion: 1 } }),
        })).toMatchObject({ ok: true });

        const { app, restoreEnvironment } = createAttachmentApp(() => owner.id);
        artifactsRoutes(app);
        try {
            const accept = (expectedRevision: typeof revision) => app.inject({ method: 'POST', url: CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.accept,
                payload: { proposalRef, expectedRevision, preparation: { canvas: { ref, revision: expectedRevision },
                    body: privacyKit.encodeBase64(proposedDrawing) } },
            });
            const staleWrite = await accept(revision);
            expect(staleWrite.statusCode, staleWrite.body).toBe(409);
            expect(staleWrite.json()).toEqual({ error: 'version-mismatch' });
            const response = await accept(afterEdit);
            if (changed === 'title') {
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({
                    docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { headerVersion: 2, bodyVersion: 2 },
                        decidedBy: { accountId: owner.id } },
                });
            } else {
                expect(response.statusCode, response.body).toBe(409);
                expect(response.json()).toEqual({ error: 'version-mismatch' });
                expect(await db.discussionMessage.findUnique({ where: { id: firstMessage.id } }))
                    .toMatchObject({ docEditProposalDispositionV1: { state: 'open' } });
            }
            const saved = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}` });
            expect(saved.statusCode, saved.body).toBe(200);
            const { header, body, headerVersion, bodyVersion } = saved.json();
            expect({ headerVersion, bodyVersion }).toEqual({ headerVersion: afterEdit.headerVersion, bodyVersion: 2 });
            expect(decodePlainArtifactStoredContent(header)).toMatchObject({
                title: changed === 'title' ? 'Renamed by the other editor' : 'Original title',
            });
            expect(decodePlainArtifactStoredContent(body)).toMatchObject({
                body: changed === 'title' ? 'Drawing from the proposal' : 'Drawing by the other editor',
            });
        } finally {
            await app.close();
            restoreEnvironment();
        }
    });

    it("commits an authored canvas pin on its DesignWork source and refuses a mismatched pin", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = crypto.randomUUID();
        const created = await createArtifact({
            artifactId, actorUserId: owner.id, header: bytes({ kind: "design_work.v1", title: "Design" }),
            body: bytes({ body: "{}" }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        const ref = { serverId: "test-home", artifactId };
        const revision = { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion };
        const canvas = { ref, revision };
        const target = { v: 1, ref, baseRevision: revision, frameId: "frame", frameRevision: 1, nodeId: "button" };
        const request = (node: typeof target) => DiscussionCreateRequestV1Schema.parse({
            creationLocalId: crypto.randomUUID(),
            titleContent: { t: "plain", v: { v: 1, title: "Button comment" } },
            anchor: { kind: "canvas", canvas },
            firstMessage: {
                localId: crypto.randomUUID(),
                content: { t: "plain", v: { kind: "canvas_node_comment", node, content: { v: 1, parts: [{ t: "text", text: "Make the button wider" }] } } },
                mentionedAccountIds: [],
                replyTarget: { kind: "canvas_node", canvas },
            },
        });
        const authentication = createPresentUserSessionAccessAuthentication();
        expect(await createDiscussion({ authentication, actorAccountId: owner.id, request: request({
            ...target, ref: { ...ref, artifactId: crypto.randomUUID() },
        }) })).toMatchObject({ ok: false });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const forged = request(target);
        expect(await createDiscussion({ authentication, actorAccountId: outsider.id, request: forged }))
            .toEqual({ ok: false, error: "discussion_content_unavailable" });
        expect(await db.discussion.count({ where: { ownerAccountId: outsider.id } })).toBe(0);
        const discussion = await createDiscussion({ authentication, actorAccountId: owner.id, request: request(target) });
        expect(discussion).toMatchObject({ ok: true, value: { discussion: { anchor: { kind: "canvas", canvas } } } });
        if (!discussion.ok) throw new Error(discussion.error);
        const selected = await listDiscussions({ authentication, actorAccountId: owner.id, anchorCanvasArtifactId: artifactId });
        expect(selected).toMatchObject({ ok: true, value: { discussions: [{
            id: discussion.value.discussion.id, firstMessage: { content: { t: "plain", v: { node: target } } },
        }] } });
        const unrelated = await listDiscussions({ authentication, actorAccountId: owner.id, anchorCanvasArtifactId: crypto.randomUUID() });
        expect(unrelated).toMatchObject({ ok: true, value: { discussions: [] } });

        const reader = await db.account.create({ data: { encryptionMode: "plain" } });
        await makeShareEligibleForTest(owner.id, reader.id);
        const principal = { kind: "account" as const, accountId: reader.id };
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            artifactId, actorAccountId: owner.id, principal, accessLevel: "view",
        }))).toMatchObject({ ok: true });
        const { discussion: { id: discussionId }, firstMessage } = discussion.value;
        expect(await setDiscussionGrant({ authentication, actorAccountId: owner.id, discussionId,
            request: { principal, accessLevel: "view" },
        })).toMatchObject({ ok: true });
        const readCanvasQuote = () => inTx(tx => readDiscussionMessageInTx(tx, {
            authentication, actorAccountId: reader.id, discussionId, messageId: firstMessage.id,
        }));
        expect(await readCanvasQuote()).toMatchObject({
            ok: true, value: { content: { t: "plain", v: { node: target } } },
        });
        expect(await inTx(tx => removeArtifactAccessGrantInTx(tx, {
            artifactId, actorAccountId: owner.id, principal,
        }))).toMatchObject({ ok: true, value: { changed: true } });
        expect(await readCanvasQuote()).toEqual({ ok: false, error: "discussion_content_unavailable" });
    });
});
