import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
    type AccountDisplayProfileRow,
} from "@/app/account/profile/accountDisplayProfile";
import { warn } from "@/utils/logging/log";
import { inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import { SessionMessageAccountActorV1Schema, type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { parseSessionMessageRole } from '@/app/session/messageRole/resolveSessionMessageRole';
import { readVerifiedSessionInputActorAccountId } from '@/app/session/messages/sessionInputAdmission';
import { readSessionInputSentWithLimitedAccess, readStoredSessionInputAdmissionReceipt } from './storedSessionInputAdmissionReceipt';

let resolvedAccountActorSchema: typeof SessionMessageAccountActorV1Schema | null = null;
function getResolvedAccountActorSchema(): typeof SessionMessageAccountActorV1Schema {
    if (resolvedAccountActorSchema === null) {
        void SessionMessageAccountActorV1Schema._zod;
        resolvedAccountActorSchema = getResolvedLazyDefinitionValue(
            SessionMessageAccountActorV1Schema,
        ) as typeof SessionMessageAccountActorV1Schema;
    }
    return resolvedAccountActorSchema;
}

let resolvedActorAccountIdSchema: (typeof SessionMessageAccountActorV1Schema)['shape']['accountId'] | null = null;
function getResolvedActorAccountIdSchema() {
    if (resolvedActorAccountIdSchema === null) {
        const shapeSchema = getResolvedAccountActorSchema().shape.accountId;
        void shapeSchema._zod;
        resolvedActorAccountIdSchema = getResolvedLazyDefinitionValue(shapeSchema);
    }
    return resolvedActorAccountIdSchema;
}

/**
 * The transcript/Pending columns this projector reads. `authorAccountId` is the
 * derived relational query projection; it is consistency-checked here and never
 * treated as the actor authority.
 */
export type SessionMessageAccountActorSourceRow = Readonly<{
    messageRole: unknown;
    inputAdmissionReceipt: unknown;
    authorAccountId?: string | null;
}>;

function projectAccountActor(
    accountId: string,
    profile: ReturnType<typeof projectAccountDisplayProfileV1> | null,
    accessibility?: SessionMessageAccountActorV1['accessibility'],
): SessionMessageAccountActorV1 {
    return getResolvedAccountActorSchema().parse({
        v: 1,
        accountId,
        profile,
        ...(accessibility === undefined ? {} : { accessibility }),
    });
}

// SQLite's unbounded findMany also binds its LIMIT/OFFSET transport values.
const profileQueryBindings = { bindingsPerValue: 1, fixedBindings: 2 } as const;
export const SESSION_MESSAGE_ACTOR_PROFILE_BATCH_SIZE = portableQueryMaxChunkSize(profileQueryBindings);

type AccountDisplayProfileReader = Readonly<{
    account: {
        findMany: (args: {
            where: { id: { in: string[] } };
            select: typeof ACCOUNT_DISPLAY_PROFILE_SELECT;
        }) => Promise<readonly AccountDisplayProfileRow[]>;
    };
}>;

type AccountActorProfileSource = AccountDisplayProfileReader & (Tx | Readonly<{
    readSupporterEnabled: () => Promise<boolean>;
}>);

/**
 * Projects sanitized Account actors for already-authorized domain rows whose
 * canonical writer directly stamped an authenticated Account id.
 *
 * Session transcript/Pending rows must continue through the receipt-checking
 * projector below. Discussion rows do not carry Session input receipts: their
 * server mutation owner authenticates and stamps `authorAccountId` directly.
 * Keeping the profile lookup here gives both domains one disclosure/fallback
 * policy without pretending the two authorship proofs are interchangeable.
 */
export async function projectAuthenticatedAccountActorsById(
    reader: AccountActorProfileSource,
    accountIds: readonly (string | null)[],
    accessibility: readonly (SessionMessageAccountActorV1['accessibility'])[] = [],
): Promise<(SessionMessageAccountActorV1 | null)[]> {
    const length = accountIds.length;
    if (length === 0) return [];

    let firstNonNull = -1;
    for (let i = 0; i < length; i += 1) {
        if (accountIds[i] !== null) {
            firstNonNull = i;
            break;
        }
    }
    if (firstNonNull === -1) return new Array<SessionMessageAccountActorV1 | null>(length).fill(null);

    const accountIdSchema = getResolvedActorAccountIdSchema();
    const validatedByRawId = new Map<string, string | null>();
    const validAccountIds = new Array<string | null>(length).fill(null);
    const uniqueAccountIds: string[] = [];
    for (let i = firstNonNull; i < length; i += 1) {
        const value = accountIds[i]!;
        if (value === null) continue;
        let resolved = validatedByRawId.get(value);
        if (resolved === undefined) {
            const parsed = accountIdSchema.safeParse(value);
            resolved = parsed.success ? parsed.data : null;
            validatedByRawId.set(value, resolved);
            if (resolved !== null) {
                // `validatedByRawId` guarantees each unique valid `resolved` string is checked once per raw value;
                // guard against two distinct raw strings normalizing to the same accountId.
                if (resolved === value || !uniqueAccountIds.includes(resolved)) {
                    uniqueAccountIds.push(resolved);
                }
            }
        }
        validAccountIds[i] = resolved;
    }
    if (uniqueAccountIds.length === 0) return new Array<SessionMessageAccountActorV1 | null>(length).fill(null);

    const profileReader: AccountDisplayProfileReader = reader;
    const accounts: AccountDisplayProfileRow[] = [];
    for (const ids of portableQueryChunks({ values: uniqueAccountIds, ...profileQueryBindings })) {
        accounts.push(...await profileReader.account.findMany({
            where: { id: { in: [...ids] } },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        }));
    }
    const supporterEnabled = accounts.some((account) => account.supporterRing === true)
        && ("homeSettings" in reader
            ? await isServerFeatureEnabledForHome("supporter", { tx: reader })
            : await reader.readSupporterEnabled());
    const profilesByAccountId = new Map<string, ReturnType<typeof projectAccountDisplayProfileV1>>();
    for (let i = 0; i < accounts.length; i += 1) {
        const account = accounts[i]!;
        profilesByAccountId.set(account.id, projectAccountDisplayProfileV1(account, supporterEnabled));
    }
    // Transcript pages frequently repeat the same author across dozens of rows;
    // validate and construct one actor projection per unique accountId when accessibility is absent.
    const defaultActorByAccountId = new Map<string, SessionMessageAccountActorV1>();
    const out = new Array<SessionMessageAccountActorV1 | null>(length);
    for (let i = 0; i < length; i += 1) {
        const accountId = validAccountIds[i]!;
        if (accountId === null) {
            out[i] = null;
            continue;
        }
        const rowAccessibility = accessibility[i];
        if (rowAccessibility === undefined) {
            let cached = defaultActorByAccountId.get(accountId);
            if (!cached) {
                cached = projectAccountActor(accountId, profilesByAccountId.get(accountId) ?? null);
                defaultActorByAccountId.set(accountId, cached);
            }
            out[i] = cached;
        } else {
            out[i] = projectAccountActor(accountId, profilesByAccountId.get(accountId) ?? null, rowAccessibility);
        }
    }
    return out;
}

function readSessionMessageActor(row: SessionMessageAccountActorSourceRow): Readonly<{
    accountId: string;
    sentWithLimitedAccess: true | undefined;
}> | null {
    const role = parseSessionMessageRole(row.messageRole);
    if (role !== 'user' && role !== 'event') return null;
    const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    const accountId = readVerifiedSessionInputActorAccountId(receipt);
    if (accountId === null) return null;
    if (row.authorAccountId != null && row.authorAccountId !== accountId) {
        warn({
            event: "session_message_author_projection_conflict",
        }, "Session message author projection disagrees with its admission receipt");
        return null;
    }
    return { accountId, sentWithLimitedAccess: readSessionInputSentWithLimitedAccess(receipt) };
}

function withLimitedAccess(
    actor: SessionMessageAccountActorV1 | null,
    sentWithLimitedAccess: true | undefined,
): SessionMessageAccountActorV1 | null {
    return actor && sentWithLimitedAccess ? { ...actor, sentWithLimitedAccess } : actor;
}

/**
 * Resolves the sanitized authenticated-reader actor for already-authorized rows.
 *
 * The immutable admission receipt is the only actor authority: the derived
 * `authorAccountId` column may lag (pre-backfill) or be nulled by Account
 * deletion, and a non-null disagreement is an input-admission fault that fails
 * closed rather than disclosing a guessed identity.
 *
 * Profiles are batch-loaded once per call from the unique valid actor ids, so a
 * page with repeated authors performs one bounded lookup. Actor resolution
 * deliberately does not require the historical actor to still hold Session,
 * Team, or Group access.
 */
export async function projectSessionMessageAccountActors(
    reader: AccountActorProfileSource,
    rows: readonly SessionMessageAccountActorSourceRow[],
): Promise<(SessionMessageAccountActorV1 | null)[]> {
    const length = rows.length;
    if (length === 0) return [];
    const accountIds = new Array<string | null>(length);
    let hasActor = false;
    let limitedAccessRows: number[] | undefined;
    for (let i = 0; i < length; i += 1) {
        const actor = readSessionMessageActor(rows[i]!);
        accountIds[i] = actor?.accountId ?? null;
        if (actor) hasActor = true;
        if (actor?.sentWithLimitedAccess) (limitedAccessRows ??= []).push(i);
    }
    if (!hasActor) return accountIds as null[];
    const actors = await projectAuthenticatedAccountActorsById(reader, accountIds);
    for (const index of limitedAccessRows ?? []) {
        actors[index] = withLimitedAccess(actors[index] ?? null, true);
    }
    return actors;
}

/**
 * Publisher-side convenience over the batch projector for one just-written row.
 *
 * Realtime and page projection therefore resolve identical actor semantics from
 * the same owner instead of diverging per event builder.
 */
export async function resolveSessionMessageAccountActor(
    row: SessionMessageAccountActorSourceRow & Readonly<{ authorAccountProfile?: AccountDisplayProfileRow | null }>,
): Promise<SessionMessageAccountActorV1 | null> {
    const attribution = readSessionMessageActor(row);
    if (attribution === null) return null;
    const { accountId, sentWithLimitedAccess } = attribution;
    const profile = row.authorAccountProfile;
    if (profile?.id === accountId) {
        const supporterEnabled = profile.supporterRing === true && await isServerFeatureEnabledForHome("supporter");
        return withLimitedAccess(projectAccountActor(accountId, projectAccountDisplayProfileV1(profile, supporterEnabled)),
            sentWithLimitedAccess);
    }
    // Older rows, and rows a computer passed on, can still need a profile lookup. The read-only snapshot keeps
    // a later SQLite writer from holding that lookup ahead of delivery.
    const [actor] = await inTx((tx) => projectAuthenticatedAccountActorsById(tx, [accountId]), { readOnly: true });
    return withLimitedAccess(actor ?? null, sentWithLimitedAccess);
}
