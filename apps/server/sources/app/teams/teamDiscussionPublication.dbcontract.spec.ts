import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { setDiscussionGrant } from '@/app/discussions/accessService';
import { createDiscussion } from '@/app/discussions/mutations';
import { getDiscussion } from '@/app/discussions/queries';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import { createTeamCredentialExternalApiKeyInTx, revokeTeamCredentialExternalApiKeyInTx } from './credentials/externalApiKey';
import { setTeamCredentialAudienceInTx } from './credentials/resourceAudience';
import { acquireTeamCredentialBrokerPoolAdmissionInTx, clearTeamCredentialBrokerPoolReferencesInTx } from './credentials/resourceBrokerPoolLifecycle';
import { deleteTeamCredentialResourceInTx } from './credentials/resourceDelete';
import { upsertTeamCredentialUsageLimitInTx } from './credentials/resourceLimits';
import { updateTeamCredentialResourceInTx } from './credentials/resourceUpdate';
import { removeTeamGroupMemberForActorInTx } from './groups/groupService';
import { acceptTeamInvitationInTx } from './invitations/accept';
import { recordTeamInvitationEmailDeliveryResultInTx } from './invitations/invitationLifecycle';
import { createTeamInvitationForActorInTx, reissueTeamInvitationForActorInTx, revokeTeamInvitationForActorInTx } from './invitations/invitationService';
import { archiveTeamInTx } from './lifecycle';
import { removeTeamLogo, teamLogoObjectPrefix } from './logo';
import { TEAM_CHANGE_ENTITY_ID } from './teamChanges';

const discussionAuthentication = createPresentUserSessionAccessAuthentication();
const authentication = { env: process.env, authenticationAuthority: 'present_user', authenticationEvidence: [] } as const;

type DiscussionOperation = { query: string; audienceIds?: readonly string[]; accountLockIds?: readonly string[] };

/** Count calls to the real database, including the terminal publication transaction. */
async function observeDiscussionOperations<T>(run: () => Promise<T>) {
    const operations: DiscussionOperation[] = [];
    const original = db.$transaction;
    db.$transaction = new Proxy(original, {
        apply(transaction, receiver, args: unknown[]) {
            const callback = args[0];
            if (typeof callback !== 'function') return Reflect.apply(transaction, receiver, args);
            return Reflect.apply(transaction, receiver, [(tx: Tx) => callback(new Proxy(tx, {
                get(target, model, receiver) {
                    const value = Reflect.get(target, model, receiver);
                    if (typeof value === 'function') {
                        return (...params: unknown[]) => {
                            if (model === '$queryRaw' || model === '$executeRaw' || model === '$queryRawUnsafe' || model === '$executeRawUnsafe') {
                                const statement = typeof params[0] === 'string' ? params[0]
                                    : params[0] && typeof params[0] === 'object' ? Reflect.get(params[0], 'sql') : '';
                                if (typeof statement === 'string' && /"Discussion\w*"/.test(statement)) {
                                    operations.push({ query: String(model) });
                                }
                                const lockMode = typeof statement === 'string'
                                    ? /FROM "Account".* FOR (KEY SHARE|NO KEY UPDATE|UPDATE)$/.exec(statement)?.[1] : undefined;
                                if (lockMode) {
                                    operations.push({ query: lockMode,
                                        accountLockIds: params.slice(1).flat().filter((id): id is string => typeof id === 'string') });
                                }
                            }
                            return Reflect.apply(value, target, params);
                        };
                    }
                    if (!String(model).startsWith('discussion') || !value) return value;
                    return new Proxy(value, {
                        get(delegate, method, receiver) {
                            const operation = Reflect.get(delegate, method, receiver);
                            if (typeof operation !== 'function') return operation;
                            return (params: Parameters<Tx['discussion']['findMany']>[0]) => {
                                operations.push({ query: `${String(model)}.${String(method)}`,
                                    ...(model === 'discussion' && method === 'findMany'
                                        && params?.select?.ownerAccountId && !params.select.participants
                                        ? { audienceIds: params.where?.id && typeof params.where.id === 'object'
                                            && Array.isArray(params.where.id.in) ? params.where.id.in : [] } : {}) });
                                return Reflect.apply(operation, delegate, [params]);
                            };
                        },
                    });
                },
            })), ...args.slice(1)]);
        },
    });
    try {
        return { result: await run(), operations };
    } finally {
        db.$transaction = original;
    }
}

const provider = getDbProviderFromEnv(process.env, 'sqlite');

describe.skipIf(provider === 'mysql')(`Team Discussion publication costs (${provider})`, () => {
    let sqlite: LightSqliteHarness | undefined;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        if (provider === 'sqlite') {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'team-discussion-publication-', initAuth: false });
        } else {
            if (provider !== 'postgres' || !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Use the disposable PostgreSQL DB-contract runner');
            }
            initDbPostgres();
            await db.$connect();
        }
    }, 180_000);
    afterAll(async () => {
        if (sqlite) await sqlite.close();
        else await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    async function fixture() {
        const [owner, member, invitee, formerReader] = await Promise.all(Array.from({ length: 4 }, () =>
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        const team = await db.team.create({ data: { name: 'Discussion publication' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Discussion readers') } });
        await db.teamGroupMembership.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id, nativeContribution: true,
        } });
        async function discussion(principal: PrincipalRefV1) {
            const created = await createDiscussion({ actorAccountId: owner.id, authentication: discussionAuthentication, request: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Published Discussion' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'History' }] } },
                    mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            expect(await setDiscussionGrant({ actorAccountId: owner.id, authentication: discussionAuthentication, discussionId,
                request: { principal, accessLevel: 'edit' } })).toMatchObject({ ok: true });
            return discussionId;
        }
        const teamDiscussion = await discussion({ kind: 'team', teamId: team.id });
        const groupDiscussion = await discussion({ kind: 'group', teamId: team.id, groupId: group.id });
        // A retained private cursor can name a former reader outside the Team cohort.
        await db.discussionReadState.create({ data: { discussionId: groupDiscussion, accountId: formerReader.id, lastReadSeq: 1 } });
        return { owner, member, invitee, formerReader, team, membership, group, teamDiscussion, groupDiscussion };
    }

    function createInvitation(teamId: string, actorAccountId: string) {
        return inTx(tx => createTeamInvitationForActorInTx(tx, {
            teamId, actorAccountId, role: 'member', historyAccess: 'from_membership',
            recipientEmailNormalized: null, emailDeliveryAvailable: true, linkDeliveryAvailable: true, requestKey: randomUUID(),
        }));
    }

    it('keeps credential, branding and invitation writes off the Discussion feed', async () => {
        const { owner, member, invitee, formerReader, team, membership } = await fixture();
        const common = { teamId: team.id, actorAccountId: owner.id, authentication };
        const resource = await db.teamCredentialResource.create({ data: {
            teamId: team.id, custodianAccountId: owner.id, displayName: storedPlainPrivateLabel('Shared provider'),
            disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
            sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'connection-1',
                connectionSecurityFingerprint: 'connection-security:v1:1', credentialSlotId: 'apiKey' }),
            memberGrants: { create: { teamMembershipId: membership.id, deliveryMode: 'brokered' } },
        } });
        async function quiet<T>(label: string, run: () => Promise<T>) {
            const accountIds = [owner.id, member.id, invitee.id, formerReader.id];
            const before = await db.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, seq: true } });
            const { result, operations } = await observeDiscussionOperations(run);
            if (result && typeof result === 'object' && 'ok' in result) expect(result, label).toMatchObject({ ok: true });
            expect.soft(operations.filter(operation => !operation.accountLockIds).map(operation => operation.query), label).toEqual([]);
            expect.soft(operations.flatMap(operation => operation.accountLockIds ?? []), label).not.toContain(formerReader.id);
            for (const { id, seq } of before) {
                const changes = await db.accountChange.findMany({ where: { accountId: id, cursor: { gt: seq } },
                    select: { kind: true, entityId: true, cursor: true } });
                const isTeamReader = id === owner.id || id === member.id;
                expect.soft(changes, label).toEqual(!isTeamReader ? []
                    : [{ kind: 'account', entityId: TEAM_CHANGE_ENTITY_ID, cursor: seq + 1 }]);
                expect.soft(await db.account.findUniqueOrThrow({ where: { id }, select: { seq: true } }), label)
                    .toEqual({ seq: isTeamReader ? seq + 1 : seq });
            }
            return result;
        }
        const pool = await db.machinePool.create({ data: { id: randomUUID(), accountId: owner.id, name: 'Broker Pool' } });
        await db.teamCredentialResource.update({ where: { id: resource.id }, data: { brokerPoolId: pool.id } });
        const poolScope = { custodianAccountId: owner.id, poolId: pool.id };
        await quiet('broker Pool reference removal', () => inTx(async tx => {
            const recheck = await acquireTeamCredentialBrokerPoolAdmissionInTx(tx, poolScope);
            await recheck();
            await clearTeamCredentialBrokerPoolReferencesInTx(tx, poolScope);
        }));
        expect(await db.teamCredentialResource.findUniqueOrThrow({ where: { id: resource.id } }))
            .toMatchObject({ brokerPoolId: null, revision: resource.revision + 1 });
        const key = await quiet('external key creation', () => inTx(tx => createTeamCredentialExternalApiKeyInTx(tx, {
            actorAccountId: owner.id, authentication, resourceId: resource.id, teamMembershipId: membership.id, keyId: randomUUID(),
            label: plainPrivateLabel('CI runner'), expiresAt: null,
        })));
        if (!key.ok) throw new Error(key.error);
        await quiet('external key revocation', () => inTx(tx => revokeTeamCredentialExternalApiKeyInTx(tx, {
            actorAccountId: owner.id, authentication, resourceId: resource.id, keyId: key.key.keyId,
        })));
        const limit = await quiet('credential limit', () => inTx(tx => upsertTeamCredentialUsageLimitInTx(tx, {
            ...common, body: { resourceId: resource.id, expectedRevision: resource.revision + 1,
                limit: { subjectKind: 'resource', subjectId: '', period: 'day', metric: 'inference_requests', maximum: '10', enabled: true } },
        })));
        if (!limit.ok) throw new Error(limit.error);
        const updated = await quiet('credential configuration', () => inTx(tx => updateTeamCredentialResourceInTx(tx, {
            ...common, patch: { resourceId: resource.id, expectedRevision: limit.revision, enabled: false },
        })));
        if (!updated.ok) throw new Error(updated.error);
        const audience = await quiet('credential audience', () => inTx(tx => setTeamCredentialAudienceInTx(tx, {
            ...common, input: { resourceId: resource.id, expectedRevision: updated.revision,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [] },
        })));
        if (!audience.ok) throw new Error(audience.error);
        await quiet('credential deletion', () => inTx(tx => deleteTeamCredentialResourceInTx(tx, {
            ...common, resourceId: resource.id, expectedRevision: audience.revision,
        })));
        await db.team.update({ where: { id: team.id }, data: {
            logo: { path: `${teamLogoObjectPrefix(team.id)}logo-fixture.jpg`, width: 512, height: 512, thumbhash: 'AA' },
        } });
        expect(await quiet('logo removal', () => removeTeamLogo(common))).toMatchObject({ ok: true, team: { logo: null } });
        const created = await quiet('invitation create', () => createInvitation(team.id, owner.id));
        if (!created.ok) throw new Error(created.error);
        const reissued = await quiet('invitation reissue', () => inTx(tx => reissueTeamInvitationForActorInTx(tx, {
            ...common, invitationId: created.value.invitation.id, replacementRecipientEmailNormalized: 'invitee@example.com',
            requestKey: randomUUID(), emailDeliveryAvailable: true, linkDeliveryAvailable: true,
        })));
        if (!reissued.ok) throw new Error(reissued.error);
        const invitationId = reissued.value.replacement.id;
        await quiet('invitation email delivery result', () => inTx(tx => recordTeamInvitationEmailDeliveryResultInTx(tx, {
            invitationId, status: 'sent', attemptedAt: new Date(),
        })));
        await quiet('invitation revoke', () => inTx(tx => revokeTeamInvitationForActorInTx(tx, { ...common, invitationId })));
    });

    it('batches access reconciliation and still publishes entry cursors and revocation wakes', async () => {
        const { owner, member, invitee, formerReader, team, group, teamDiscussion, groupDiscussion } = await fixture();
        const common = { teamId: team.id, actorAccountId: owner.id, authentication };
        const discussionIds = [teamDiscussion, groupDiscussion].sort();
        const readState = (discussionId: string, accountId: string) =>
            db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId } } });
        async function transitioned<T>(run: () => Promise<T>, expectedCohort: readonly string[]) {
            const { result, operations } = await observeDiscussionOperations(run);
            const firstReconcile = operations.findIndex(operation => operation.query === 'discussionReadState.deleteMany');
            expect(firstReconcile).toBeGreaterThan(0);
            // Admission may census the pre-state. Reconciliation resolves the
            // new audience once, before writes, then witnesses it at publication.
            const observed = operations.map((operation, index) => ({ ...operation, index }));
            const resolutions = observed.filter(operation => operation.audienceIds);
            const resolve = resolutions.filter(operation => operation.index < firstReconcile).at(-1);
            const witness = resolutions.at(-1);
            expect(witness?.index).toBeGreaterThan(firstReconcile);
            for (const operation of [resolve, witness]) expect(operation?.audienceIds?.slice().sort()).toEqual(discussionIds);
            if (provider === 'postgres') {
                const locks = observed.filter(operation => operation.accountLockIds);
                const admission = locks[0];
                const terminal = locks.at(-1);
                const cohort = [...expectedCohort].sort();
                expect(admission?.index).toBeLessThan(firstReconcile);
                expect(admission?.accountLockIds).toEqual(cohort);
                // Archive holds its exclusive admission locks through the witness.
                expect(terminal?.query).toMatch(/^(NO KEY UPDATE|UPDATE)$/);
                expect(terminal?.index).toBeLessThan(witness!.index);
                expect(terminal?.accountLockIds).toEqual(cohort);
            }
            return result;
        }
        async function revoked(accountId: string, discussionId: string, previousSeq: number) {
            expect(await readState(discussionId, accountId)).toBeNull();
            expect(await getDiscussion({ actorAccountId: accountId, discussionId, authentication: discussionAuthentication }))
                .toEqual({ ok: false, error: 'discussion_not_found' });
            expect(await db.accountChange.findFirst({ where: {
                accountId, kind: 'discussion', entityId: discussionId, cursor: { gt: previousSeq },
            } })).not.toBeNull();
        }
        const seq = async (id: string) => (await db.account.findUniqueOrThrow({ where: { id }, select: { seq: true } })).seq;

        expect(await readState(groupDiscussion, member.id)).not.toBeNull();
        const beforeRemoval = await seq(member.id);
        const beforeFormerReader = await seq(formerReader.id);
        expect(await transitioned(() => inTx(tx => removeTeamGroupMemberForActorInTx(tx, {
            ...common, groupId: group.id, accountId: member.id,
        })), [owner.id, member.id, formerReader.id])).toMatchObject({ ok: true });
        await revoked(member.id, groupDiscussion, beforeRemoval);
        await revoked(formerReader.id, groupDiscussion, beforeFormerReader);
        expect(await readState(teamDiscussion, member.id)).not.toBeNull();

        const created = await createInvitation(team.id, owner.id);
        if (!created.ok || !created.value.token) throw new Error('Expected a new invitation token');
        const token = created.value.token;
        const beforeJoin = await seq(invitee.id);
        expect(await transitioned(() => inTx(tx => acceptTeamInvitationInTx(tx, { token, accountId: invitee.id })), [owner.id, member.id, invitee.id]))
            .toMatchObject({ outcome: 'joined' });
        expect(await readState(teamDiscussion, invitee.id)).toMatchObject({ lastReadSeq: 1 });
        expect(await db.accountChange.findFirst({ where: {
            accountId: invitee.id, kind: 'discussion', entityId: teamDiscussion, cursor: { gt: beforeJoin },
        } })).not.toBeNull();
        expect(await readState(groupDiscussion, invitee.id)).toBeNull();

        const beforeArchive = await seq(invitee.id);
        expect(await transitioned(() => inTx(tx => archiveTeamInTx(tx, common)), [owner.id, member.id, invitee.id])).toMatchObject({ ok: true });
        await revoked(invitee.id, teamDiscussion, beforeArchive);
    });
});
