import { Context } from "@/context";
import { buildUserProfile, describeIdentityPresentation, toSocialIdentities, UserProfile } from "./type";
import { inTx } from "@/storage/inTx";
import { relationshipSetBatch } from "./relationshipSet";
import { relationshipGetPair } from "./relationshipGet";
import { sendFriendRequestNotification, sendFriendshipEstablishedNotification } from "./friendNotification";
import { RelationshipStatus } from "@/storage/prisma";
import { acquireAccountChangePublicationLocksInTx, markAccountsChanged } from "@/app/changes/markAccountChanged";
import { resolveFriendsPolicyFromServerFeatures } from "./resolveFriendsPolicyFromServerFeatures";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";

export class FriendsIdentityProviderRequiredError extends Error {
    readonly provider: string;
    constructor(provider: string) {
        super("provider-required");
        this.name = "FriendsIdentityProviderRequiredError";
        this.provider = provider.toString().trim().toLowerCase();
    }
}

export class FriendsUsernameRequiredError extends Error {
    constructor() {
        super('username-required');
        this.name = 'FriendsUsernameRequiredError';
    }
}

export class FriendsDisabledError extends Error {
    constructor() {
        super('friends-disabled');
        this.name = 'FriendsDisabledError';
    }
}

const FRIEND_ADD_ACCOUNT_SELECT = {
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

/**
 * Add a friend or accept a friend request.
 * Handles:
 * - Accepting incoming friend requests (both users become friends)
 * - Sending new friend requests
 * - Sending appropriate notifications with 24-hour cooldown
 */
export async function friendAdd(ctx: Context, uid: string): Promise<UserProfile | null> {
    // Prevent self-friendship
    if (ctx.uid === uid) {
        return null;
    }

    // Serialize the complete pair before reading reciprocal states or cooldowns.
    // Removal uses the same Account admission, including absent relationship rows.
    return await inTx(async (tx) => {
        // Read Home configuration inside the same transaction before acquiring Account locks.
        const friendsPolicy = resolveFriendsPolicyFromServerFeatures(await readHomeEffectiveEnv({ tx }));
        if (!friendsPolicy.enabled) {
            throw new FriendsDisabledError();
        }

        await acquireAccountChangePublicationLocksInTx(tx, [ctx.uid, uid], { includeSingleAccount: true, intent: 'serializing' });

        // Load both Accounts and their identities in one batched query.
        const accounts = await tx.account.findMany({
            where: { id: { in: [ctx.uid, uid] } },
            select: FRIEND_ADD_ACCOUNT_SELECT,
        });
        const currentUser = accounts.find((account) => account.id === ctx.uid);
        const targetUser = accounts.find((account) => account.id === uid);
        if (!currentUser || !targetUser) {
            return null;
        }

        if (friendsPolicy.allowUsername) {
            if (!currentUser.username || !targetUser.username) {
                throw new FriendsUsernameRequiredError();
            }
        } else {
            const requiredProviderId = friendsPolicy.requiredIdentityProviderId;
            if (!requiredProviderId) {
                throw new Error(
                    "Friends policy misconfigured: requiredIdentityProviderId must be set when allowUsername is false",
                );
            }
            const currentHasProvider = currentUser.AccountIdentity.some((i) => i.provider === requiredProviderId);
            const targetHasProvider = targetUser.AccountIdentity.some((i) => i.provider === requiredProviderId);
            if (!currentHasProvider || !targetHasProvider) {
                throw new FriendsIdentityProviderRequiredError(requiredProviderId);
            }
        }

        // Read both directed relationships in a single query.
        const { forward, reverse } = await relationshipGetPair(tx, currentUser.id, targetUser.id);
        const currentUserRelationship = forward.status;
        const targetUserRelationship = reverse.status;

        // Case 1: There is a pending request from the target user - accept it
        if (targetUserRelationship === RelationshipStatus.requested) {
            // Accept the friend request - update both to friends in one batch
            await relationshipSetBatch(tx, [
                { from: targetUser.id, to: currentUser.id, status: RelationshipStatus.friend, exists: reverse.exists },
                { from: currentUser.id, to: targetUser.id, status: RelationshipStatus.friend, exists: forward.exists },
            ]);

            // Send friendship established notifications to both users
            await sendFriendshipEstablishedNotification(tx, currentUser.id, targetUser.id);

            await markAccountsChanged(tx, { accountIds: [currentUser.id, targetUser.id], kind: 'friends', entityId: 'self' });

            // Return the target user profile
            const identities = toSocialIdentities(targetUser.AccountIdentity);
            return buildUserProfile(targetUser as any, RelationshipStatus.friend, identities,
                await describeIdentityPresentation(identities, tx));
        }

        // Case 2: If status is none or rejected, create a new request (since other side is not in requested state)
        if (currentUserRelationship === RelationshipStatus.none
            || currentUserRelationship === RelationshipStatus.rejected) {
            const writes = [
                { from: currentUser.id, to: targetUser.id, status: RelationshipStatus.requested, exists: forward.exists },
                // If other side is in none state, set it to pending, ignore for other states
                ...(targetUserRelationship === RelationshipStatus.none
                    ? [{ from: targetUser.id, to: currentUser.id, status: RelationshipStatus.pending, exists: reverse.exists }]
                    : []),
            ];
            await relationshipSetBatch(tx, writes);

            // Send friend request notification to the receiver
            await sendFriendRequestNotification(tx, targetUser.id, currentUser.id);

            await markAccountsChanged(tx, { accountIds: [currentUser.id, targetUser.id], kind: 'friends', entityId: 'self' });

            // Return the target user profile
            const identities = toSocialIdentities(targetUser.AccountIdentity);
            return buildUserProfile(targetUser as any, RelationshipStatus.requested, identities,
                await describeIdentityPresentation(identities, tx));
        }

        // Do not change anything and return the target user profile
        const identities = toSocialIdentities(targetUser.AccountIdentity);
        return buildUserProfile(targetUser as any, currentUserRelationship, identities,
            await describeIdentityPresentation(identities, tx));
    }, { isolationLevel: "ReadCommitted" });
}
