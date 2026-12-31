import { z } from "zod/mini";
import { Fastify } from "../../types";
import { sendJsonWithHttpEntityTag } from "@/app/api/utils/httpEntityTag";
import { db, getDbProviderFromEnv } from "@/storage/db";
import { AccountStatus, RelationshipStatus, type RelationshipStatus as RelationshipStatusType } from "@/storage/prisma";
import { inReadSnapshot } from "@/storage/inTx";
import { friendAdd } from "@/app/social/friendAdd";
import { Context } from "@/context";
import { friendRemove } from "@/app/social/friendRemove";
import { friendList } from "@/app/social/friendList";
import { buildUserProfile, describeIdentityPresentation, toSocialIdentities } from "@/app/social/type";
import {
    FriendsDisabledError,
    FriendsIdentityProviderRequiredError,
    FriendsUsernameRequiredError,
} from "@/app/social/friendAdd";
import { resolveFriendsPolicyFromServerFeatures } from "@/app/social/resolveFriendsPolicyFromServerFeatures";
import {
    createServerFeatureGatedRouteApp,
    isServerFeatureEnabledForRequest,
} from "@/app/features/catalog/serverFeatureGate";
import { UserProfileSchema, UserRecipientEnvelopeResponseSchema, USERS_SEARCH_CURSOR_MAX_LENGTH_V1, UsersSearchQueryV1Schema, UsersSearchResponseSchema } from '@happier-dev/protocol/social/friends';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1, readKeysetCursorTextV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { NotFoundSchema } from "../../schemas/notFoundSchema";
import { readAccountResourceRecipientAdmissionsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { buildAccountPersonSearchFilter, buildAccountTextPrefixFilter } from "@/app/account/accountTextPrefixFilter";
import { readShareEligibleAccountIdsInTx } from "@/app/teams/shareEligibility";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

const USER_PROFILE_ACCOUNT_SELECT = {
    id: true,
    name: true,
    firstName: true,
    lastName: true,
    username: true,
    avatar: true,
    publicKey: true,
    contentPublicKey: true,
    contentPublicKeySig: true,
    AccountIdentity: {
        select: { provider: true, providerLogin: true, profile: true, showOnProfile: true },
        orderBy: { provider: "asc" as const },
    },
} as const;

export async function userRoutes(app: Fastify) {
    const friendsApp = createServerFeatureGatedRouteApp(app, "social.friends", process.env);

    // Exact People projection under the incumbent authenticated profile-read authority,
    // not directory discovery. A rendered page makes one read; absent ids are omitted.
    app.post('/v1/user/profiles', {
        schema: { body: z.strictObject({ ids: z.array(z.string()) }), response: { 200: UsersSearchResponseSchema } },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const ids = [...new Set(request.body.ids)];
        if (ids.length === 0) return reply.send({ users: [] });
        const [accountPages, relationshipPages] = await Promise.all([
            Promise.all(portableQueryChunks({ values: ids, bindingsPerValue: 1 }).map(chunk => db.account.findMany({
                where: { id: { in: [...chunk] } },
                select: USER_PROFILE_ACCOUNT_SELECT,
            }))),
            Promise.all(portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })
                .map(chunk => db.userRelationship.findMany({
                    where: { fromUserId: request.userId, toUserId: { in: [...chunk] } },
                    select: { toUserId: true, status: true },
                }))),
        ]);
        const accounts = accountPages.flat();
        const relationships = new Map(relationshipPages.flat().map(row => [row.toUserId, row.status]));
        const identities = new Map(accounts.map(account => [account.id, toSocialIdentities(account.AccountIdentity)]));
        const presentation = await describeIdentityPresentation([...identities.values()].flat());
        const profiles = new Map(accounts.map(account => [account.id, buildUserProfile({ ...account,
            // Avatar is the existing ImageRef JSON column at the database boundary.
            avatar: account.avatar as Parameters<typeof buildUserProfile>[0]['avatar'],
        }, relationships.get(account.id) ?? RelationshipStatus.none, identities.get(account.id) ?? [], presentation)]));
        return reply.send({ users: ids.flatMap(id => { const profile = profiles.get(id); return profile ? [profile] : []; }) });
    });

    // Get user profile
    app.get('/v1/user/:id', {
        schema: {
            params: z.object({
                id: z.string()
            }),
            response: {
                200: UserRecipientEnvelopeResponseSchema,
                304: z.undefined(),
                404: z.object({
                    error: z.literal('User not found')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const { id } = request.params;

        // Fetch user and relationship concurrently with narrow projections (no Account.settings blob).
        const [user, relationship] = await Promise.all([
            db.account.findUnique({
                where: { id },
                select: {
                    ...USER_PROFILE_ACCOUNT_SELECT,
                    encryptionMode: true,
                },
            }),
            db.userRelationship.findUnique({
                where: {
                    fromUserId_toUserId: {
                        fromUserId: request.userId,
                        toUserId: id,
                    },
                },
                select: { status: true },
            }),
        ]);

        if (!user) {
            return reply.code(404).send({ error: 'User not found' });
        }

        const status: RelationshipStatusType = relationship?.status || RelationshipStatus.none;

        // Build user profile
        const identities = toSocialIdentities(user.AccountIdentity);
        const profile = buildUserProfile(user as any, status, identities, await describeIdentityPresentation(identities));
        // Asked before something new is shared with this person. That is sealed only for the Account's current key,
        // so somebody who still has just the older one can't open it yet.
        const readiness = user.encryptionMode === "e2ee"
            ? (await inReadSnapshot(tx => readAccountResourceRecipientAdmissionsInTx(tx, [id]))).get(id)
                ?? { status: "unavailable" as const, reason: "encryption_inconsistent" as const }
            : deriveAccountRecipientEnvelopeReadinessFromRow(user);
        return sendJsonWithHttpEntityTag(request, reply, {
            user: {
                ...profile,
                recipientEnvelopeReadiness: readiness.status === "available"
                    ? { status: "available" as const }
                    : readiness,
            },
        });
    });

    // Search for users
    app.get('/v1/user/search', {
        schema: {
            querystring: UsersSearchQueryV1Schema,
            response: {
                200: UsersSearchResponseSchema,
                400: z.strictObject({ error: z.literal("invalid_cursor") }),
                404: NotFoundSchema,
            }
        },
        preHandler: [
            async (request, reply) => {
                const requestHomeEnv = await readRequestHomeEnv(request);
                if (request.query.purpose === "collaboration") return;
                if (!isServerFeatureEnabledForRequest("social.friends", requestHomeEnv)) {
                    return reply.code(404).send({ error: "not_found" });
                }
            },
            app.authenticate,
        ],
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const friendsPolicy = resolveFriendsPolicyFromServerFeatures(requestHomeEnv);
        const requiredIdentityProviderId = friendsPolicy.requiredIdentityProviderId;

        const { query, cursor, purpose } = request.query;
        // Collaboration eligibility is established by friendship/shared-Team
        // authority, not by the provider policy governing social discovery.
        const searchIdentityProviderId = purpose === "collaboration" ? null : requiredIdentityProviderId;

        const serverFlavorRaw = (process.env.HAPPIER_SERVER_FLAVOR ?? process.env.HAPPY_SERVER_FLAVOR)?.trim();
        const fallbackProvider = serverFlavorRaw === "light" ? "sqlite" : "postgres";
        const dbProvider = getDbProviderFromEnv(requestHomeEnv, fallbackProvider);
        const collaboration = purpose === "collaboration";

        const queryKey = `v1:user-search:${query}:${searchIdentityProviderId ?? "username"}:${purpose ?? "social"}${collaboration ? ":id" : ""}`;
        let after: Readonly<{ kind: "id"; id: string } | { kind: "username"; username: string; id: string }> | null = null;
        if (cursor) {
            const decoded = decodeKeysetCursorV1(cursor, queryKey, USERS_SEARCH_CURSOR_MAX_LENGTH_V1);
            const afterUsername = decoded.status === "ok" ? readKeysetCursorTextV1(decoded.parts[0]) : null;
            const afterId = decoded.status === "ok" ? readKeysetCursorIdV1(decoded.parts[collaboration ? 0 : 1]) : null;
            if (afterId === null || (!collaboration && afterUsername === null)) {
                return reply.code(400).send({ error: "invalid_cursor" });
            }
            after = collaboration ? { kind: "id", id: afterId } : { kind: "username", username: afterUsername!, id: afterId };
        }

        // Keep the released ten-row page while making the rest of the
        // directory reachable through the same query-bound keyset owner.
        const rows = collaboration
            ? await inReadSnapshot(async (tx) => {
                const eligibleIds = await readShareEligibleAccountIdsInTx(tx, request.userId);
                if (eligibleIds.length === 0) return [];
                const afterId = after?.kind === "id" ? after.id : null;
                const readChunk = (chunk: readonly string[]) => tx.account.findMany({
                    where: {
                        // Account.name is the current display identity; legacy first/last fields can be stale.
                        id: { in: [...chunk], ...(afterId !== null ? { gt: afterId } : {}) },
                        status: AccountStatus.active,
                        ...buildAccountPersonSearchFilter(query, dbProvider),
                    },
                    select: USER_PROFILE_ACCOUNT_SELECT,
                    take: 11,
                    // Username-less colleagues must remain pageable, including equal display names.
                    orderBy: [{ id: 'asc' }],
                });
                const chunks = portableQueryChunks({ values: eligibleIds, bindingsPerValue: 1, fixedBindings: 7 });
                if (chunks.length === 1) return readChunk(chunks[0]!);
                const matched: Awaited<ReturnType<typeof readChunk>> = [];
                for (const chunk of chunks) {
                    matched.push(...await readChunk(chunk));
                }
                matched.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
                return matched.slice(0, 11);
            })
            : await db.account.findMany({
                where: {
                    username: buildAccountTextPrefixFilter(query, dbProvider),
                    AND: [
                        ...(after && after.kind === "username"
                            ? [{ OR: [
                                { username: { gt: after.username } },
                                { username: after.username, id: { gt: after.id } },
                            ] }]
                            : []),
                    ],
                    ...(searchIdentityProviderId
                        ? {
                              AccountIdentity: {
                                  some: { provider: searchIdentityProviderId },
                              },
                          }
                        : {}),
                },
                select: USER_PROFILE_ACCOUNT_SELECT,
                take: 11,
                orderBy: [{ username: 'asc' }, { id: 'asc' }],
            });
        const users = rows.slice(0, 10);
        const last = rows.length > 10 ? users[users.length - 1] : undefined;

        // One provider presentation load and one batched relationship lookup for the whole search page.
        const identitiesByUser = users.map((user) => toSocialIdentities(user.AccountIdentity));
        const [presentation, relationships] = users.length === 0
            ? [new Map(), []]
            : await Promise.all([
                describeIdentityPresentation(identitiesByUser.flat()),
                db.userRelationship.findMany({
                    where: {
                        fromUserId: request.userId,
                        toUserId: { in: users.map((user) => user.id) },
                    },
                    select: { toUserId: true, status: true },
                }),
            ]);
        const relationshipStatusByUserId = new Map<string, RelationshipStatusType>(
            relationships.map((row) => [row.toUserId, row.status]),
        );

        const userProfiles = users.map((user, index) => {
            const status: RelationshipStatusType = relationshipStatusByUserId.get(user.id) ?? RelationshipStatus.none;
            return buildUserProfile(user as any, status, identitiesByUser[index]!, presentation);
        });

        return reply.send({
            users: userProfiles,
            nextCursor: last && (collaboration || last.username !== null)
                ? encodeKeysetCursorV1({ queryKey, parts: collaboration ? [last.id] : [last.username!, last.id] })
                : null,
        });
    });

    // Add friend
    friendsApp.post('/v1/friends/add', {
        schema: {
            body: z.object({
                uid: z.string()
            }),
            response: {
                200: z.object({
                    user: z.nullable(UserProfileSchema)
                }),
                400: z.union([
                    z.object({ error: z.literal("username-required") }),
                    z.object({ error: z.literal("provider-required"), provider: z.string() }),
                ]),
                404: z.union([NotFoundSchema, z.object({ error: z.literal("User not found") })]),
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        try {
            const user = await friendAdd(Context.create(request.userId), request.body.uid);
            return reply.send({ user });
        } catch (e) {
            if (e instanceof FriendsIdentityProviderRequiredError) {
                return reply.code(400).send({ error: "provider-required", provider: e.provider });
            }
            if (e instanceof FriendsUsernameRequiredError) {
                return reply.code(400).send({ error: 'username-required' });
            }
            if (e instanceof FriendsDisabledError) {
                return reply.code(404).send({ error: "not_found" });
            }
            throw e;
        }
    });

    friendsApp.post('/v1/friends/remove', {
        schema: {
            body: z.object({
                uid: z.string()
            }),
            response: {
                200: z.object({
                    user: z.nullable(UserProfileSchema)
                }),
                404: z.union([NotFoundSchema, z.object({ error: z.literal("User not found") })]),
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const user = await friendRemove(Context.create(request.userId), request.body.uid);
        return reply.send({ user });
    });

    friendsApp.get('/v1/friends', {
        schema: {
            response: {
                200: z.object({
                    friends: z.array(UserProfileSchema)
                }),
                304: z.undefined(),
                404: NotFoundSchema,
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const friends = await friendList(Context.create(request.userId));
        return sendJsonWithHttpEntityTag(request, reply, { friends });
    });
};
