import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
    type AccountDisplayProfileRow,
} from "@/app/account/profile/accountDisplayProfile";
import { warn } from "@/utils/logging/log";
import { inTx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { SessionMessageAccountActorV1Schema, deriveSessionMessageAuthorAccountIdV1, type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';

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
    return SessionMessageAccountActorV1Schema.parse({
        v: 1,
        accountId,
        profile,
        ...(accessibility === undefined ? {} : { accessibility }),
    });
}

type AccountDisplayProfileReader = Readonly<{
    account: {
        findMany: (args: {
            where: { id: { in: string[] } };
            select: typeof ACCOUNT_DISPLAY_PROFILE_SELECT;
        }) => Promise<readonly AccountDisplayProfileRow[]>;
    };
}>;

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
    reader: AccountDisplayProfileReader,
    accountIds: readonly (string | null)[],
    accessibility: readonly (SessionMessageAccountActorV1['accessibility'])[] = [],
): Promise<(SessionMessageAccountActorV1 | null)[]> {
    const validatedByRawId = new Map<string, string | null>();
    const validAccountIds = accountIds.map((value) => {
        if (value === null) return null;
        if (validatedByRawId.has(value)) return validatedByRawId.get(value)!;
        const parsed = SessionMessageAccountActorV1Schema.shape.accountId.safeParse(value);
        const result = parsed.success ? parsed.data : null;
        validatedByRawId.set(value, result);
        return result;
    });
    const uniqueAccountIds = [...new Set(validAccountIds.filter((id): id is string => id !== null))];
    if (uniqueAccountIds.length === 0) return validAccountIds.map(() => null);

    const accounts: Awaited<ReturnType<AccountDisplayProfileReader['account']['findMany']>>[number][] = [];
    // SQLite's unbounded findMany also binds its LIMIT/OFFSET transport values.
    for (const ids of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        accounts.push(...await reader.account.findMany({
            where: { id: { in: [...ids] } },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        }));
    }
    const profilesByAccountId = new Map(
        accounts.map((account) => [account.id, projectAccountDisplayProfileV1(account)] as const),
    );
    // Transcript pages frequently repeat the same author across dozens of rows;
    // validate and construct one actor projection per unique accountId when accessibility is absent.
    const defaultActorByAccountId = new Map<string, SessionMessageAccountActorV1>();
    return validAccountIds.map((accountId, index) => {
        if (accountId === null) return null;
        const rowAccessibility = accessibility[index];
        if (rowAccessibility === undefined) {
            let cached = defaultActorByAccountId.get(accountId);
            if (!cached) {
                cached = projectAccountActor(accountId, profilesByAccountId.get(accountId) ?? null);
                defaultActorByAccountId.set(accountId, cached);
            }
            return cached;
        }
        return projectAccountActor(accountId, profilesByAccountId.get(accountId) ?? null, rowAccessibility);
    });
}

function readSessionMessageActorAccountId(row: SessionMessageAccountActorSourceRow): string | null {
    const accountId = deriveSessionMessageAuthorAccountIdV1({
        messageRole: row.messageRole,
        inputAdmissionReceipt: row.inputAdmissionReceipt,
    }, 'stored');
    if (accountId === null) return null;
    if (row.authorAccountId != null && row.authorAccountId !== accountId) {
        warn({
            event: "session_message_author_projection_conflict",
        }, "Session message author projection disagrees with its admission receipt");
        return null;
    }
    return accountId;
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
    reader: AccountDisplayProfileReader,
    rows: readonly SessionMessageAccountActorSourceRow[],
): Promise<(SessionMessageAccountActorV1 | null)[]> {
    return projectAuthenticatedAccountActorsById(reader, rows.map(readSessionMessageActorAccountId));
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
    const accountId = readSessionMessageActorAccountId(row);
    if (accountId === null) return null;
    const profile = row.authorAccountProfile;
    if (profile !== undefined) {
        return projectAccountActor(accountId, profile?.id === accountId ? projectAccountDisplayProfileV1(profile) : null);
    }
    // Older rows can still need a profile lookup. The read-only snapshot keeps
    // a later SQLite writer from holding that lookup ahead of delivery.
    const [actor] = await projectAuthenticatedAccountActorsById({
        account: { findMany: (args) => inTx((tx) => tx.account.findMany(args), { readOnly: true }) },
    }, [accountId]);
    return actor ?? null;
}
