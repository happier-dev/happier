import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { log } from "@/utils/logging/log";

import {
    listSessionBadgeRefreshPushAccountIds,
    listSessionBadgeRefreshPushAccountIdsForSessions,
} from "@/app/session/personal/backgroundDelivery";

import { sendAccountExpoPushMessages, type AccountPushDelivery } from "./accountPushTransport";
import { computeAccountActivityBadgeCounts } from "./accountActivityBadge";

const BADGE_REFRESH_COALESCE_MS = 25;

/**
 * Home owns remote badge updates. Remember the last count Expo accepted per
 * registration so unchanged attention doesn't resend it. Failed sends remain
 * eligible on the next refresh. This memory belongs to this Home process and
 * is bounded strictly by active device liveness: each account refresh prunes
 * any device token no longer present in `AccountPushToken`.
 */
type BadgeDeliveryRegistration = {
    acceptedBadge?: number;
    inFlight: number;
    overlapped: boolean;
    pruned?: boolean;
};

const badgeDeliveryByAccount = new Map<string, Map<string, BadgeDeliveryRegistration>>();

function deleteTrackedBadgeDevice(accountId: string, token: string): void {
    const accountDevices = badgeDeliveryByAccount.get(accountId);
    if (!accountDevices) return;
    accountDevices.delete(token);
    if (accountDevices.size === 0) badgeDeliveryByAccount.delete(accountId);
}

function pruneInactiveBadgeDevices(
    accountIds: ReadonlyArray<string>,
    activeTokensByAccount: ReadonlyMap<string, ReadonlySet<string>>,
): void {
    for (const accountId of accountIds) {
        const accountDevices = badgeDeliveryByAccount.get(accountId);
        if (!accountDevices) continue;
        const activeTokens = activeTokensByAccount.get(accountId);
        for (const [token, registration] of accountDevices) {
            if (activeTokens?.has(token)) continue;
            if (registration.inFlight > 0) {
                registration.pruned = true;
            } else {
                accountDevices.delete(token);
            }
        }
        if (accountDevices.size === 0) badgeDeliveryByAccount.delete(accountId);
    }
}
const pendingBadgeRefreshAccountIds = new Set<string>();
const pendingBadgeRefreshSessionIds = new Set<string>();
let pendingBadgeRefreshTimer: NodeJS.Timeout | null = null;

async function drainBadgeRefresh(): Promise<void> {
    pendingBadgeRefreshTimer = null;
    const accountIds = new Set(pendingBadgeRefreshAccountIds);
    const sessionIds = [...pendingBadgeRefreshSessionIds];
    pendingBadgeRefreshAccountIds.clear();
    pendingBadgeRefreshSessionIds.clear();
    if (sessionIds.length === 1) {
        try {
            for (const accountId of await listSessionBadgeRefreshPushAccountIds(sessionIds[0]!)) accountIds.add(accountId);
        } catch (error) {
            log({ module: "activity-badges", level: "warn" }, "failed to resolve Session badge recipients", error);
        }
    } else if (sessionIds.length > 1) {
        try {
            for (const accountId of await listSessionBadgeRefreshPushAccountIdsForSessions(sessionIds)) accountIds.add(accountId);
        } catch (error) {
            log({ module: "activity-badges", level: "warn" }, "failed to resolve Session badge recipients", error);
        }
    }
    await refreshAccountActivityBadgePushes({ accountIds: [...accountIds] });
}

function scheduleCoalescedBadgeRefresh(): void {
    if (pendingBadgeRefreshTimer !== null) return;
    pendingBadgeRefreshTimer = setTimeout(() => {
        void drainBadgeRefresh().catch((error) => {
            log({ module: "activity-badges", level: "warn" }, "failed to refresh coalesced badge pushes", error);
        });
    }, BADGE_REFRESH_COALESCE_MS);
}

export async function refreshAccountActivityBadgePushes(params: Readonly<{ accountIds: ReadonlyArray<string> }>): Promise<void> {
    const accountIds = [...new Set(params.accountIds.filter((accountId) => typeof accountId === "string" && accountId.trim().length > 0))];
    if (accountIds.length === 0) return;

    const pushTokens: Array<{ accountId: string; token: string }> = [];
    for (const accountIdChunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1 })) {
        pushTokens.push(...await db.accountPushToken.findMany({
            where: { accountId: { in: [...accountIdChunk] } },
            select: { accountId: true, token: true },
        }));
    }
    const activeTokensByAccount = new Map<string, Set<string>>();
    for (const pushToken of pushTokens) {
        let tokens = activeTokensByAccount.get(pushToken.accountId);
        if (!tokens) {
            tokens = new Set<string>();
            activeTokensByAccount.set(pushToken.accountId, tokens);
        }
        tokens.add(pushToken.token);
    }
    // Bound in-memory tracking strictly to live AccountPushToken registrations:
    // any token absent from this authoritative read (including accounts now at 0 tokens)
    // is evicted immediately.
    pruneInactiveBadgeDevices(accountIds, activeTokensByAccount);
    if (pushTokens.length === 0) return;

    const tokenAccountIds = [...activeTokensByAccount.keys()];
    const badgeCounts = await computeAccountActivityBadgeCounts(tokenAccountIds);

    const attempts = pushTokens.flatMap((pushToken) => {
        const badge = badgeCounts.get(pushToken.accountId) ?? 0;
        let accountDevices = badgeDeliveryByAccount.get(pushToken.accountId);
        if (!accountDevices) {
            accountDevices = new Map<string, BadgeDeliveryRegistration>();
            badgeDeliveryByAccount.set(pushToken.accountId, accountDevices);
        }
        const registration = accountDevices.get(pushToken.token) ?? { inFlight: 0, overlapped: false };
        if (registration.acceptedBadge === badge) return [];
        delete registration.acceptedBadge;
        delete registration.pruned;
        if (registration.inFlight > 0) registration.overlapped = true;
        registration.inFlight += 1;
        accountDevices.set(pushToken.token, registration);
        const delivery: AccountPushDelivery = {
            accountId: pushToken.accountId,
            token: pushToken.token,
            message: {
                to: pushToken.token,
                badge,
                data: { type: "badge_refresh" },
            },
        };
        return [{ delivery, accountId: pushToken.accountId, token: pushToken.token, registration, badge }];
    });
    if (attempts.length === 0) return;

    let accepted: ReadonlySet<AccountPushDelivery> | undefined;
    try {
        ({ accepted } = await sendAccountExpoPushMessages(attempts.map(({ delivery }) => delivery), "activity-badges"));
    } finally {
        for (const { delivery, accountId, token, registration, badge } of attempts) {
            if (badgeDeliveryByAccount.get(accountId)?.get(token) !== registration) continue;
            registration.inFlight -= 1;
            if (registration.inFlight > 0) continue;
            // Overlapping sends can be accepted out of order. Let the next refresh send again.
            if (!registration.pruned && !registration.overlapped && accepted?.has(delivery)) registration.acceptedBadge = badge;
            else deleteTrackedBadgeDevice(accountId, token);
        }
    }
}

export function resetAccountActivityBadgeDeliveryMemoryForTests(): void {
    badgeDeliveryByAccount.clear();
}

export function getTrackedAccountActivityBadgeDeviceCountForTests(): number {
    let total = 0;
    for (const accountDevices of badgeDeliveryByAccount.values()) {
        total += accountDevices.size;
    }
    return total;
}

/** A (re-)registered device starts from an unknown badge, so its next refresh always sends. */
export function forgetAccountActivityBadgeDevice(accountId: string, token: string): void {
    deleteTrackedBadgeDevice(accountId, token);
}

/**
 * Schedules the existing coalesced badge refresh for an exact Account set.
 * Recipient selection belongs to the personal candidate owner; this function
 * only batches and transports.
 */
export function scheduleAccountActivityBadgeRefresh(params: Readonly<{
    badgeAttentionChanged: boolean;
    accountIds: ReadonlyArray<string>;
}>): void {
    if (!params.badgeAttentionChanged) return;
    for (const accountId of params.accountIds) {
        if (typeof accountId === "string" && accountId.trim().length > 0) pendingBadgeRefreshAccountIds.add(accountId);
    }
    if (pendingBadgeRefreshAccountIds.size > 0) scheduleCoalescedBadgeRefresh();
}

/**
 * The Session-scoped replacement for the removed projection-recipient helper.
 * Badge refresh follows the exact owner-or-active-Follow tracking relation
 * rather than every Account that can read the Session, so broad Team access can
 * no longer become badge fanout (L09B-R6), and the personal owner admits those
 * recipients through the one background-delivery decision — the push's arrival
 * says this Session changed, so an unqualified restricted-Team follower is not
 * a recipient at all rather than a recipient of a withheld count.
 */
export function scheduleTrackedSessionBadgeRefresh(params: Readonly<{
    badgeAttentionChanged: boolean;
    sessionId: string;
}>): void {
    if (!params.badgeAttentionChanged) return;
    pendingBadgeRefreshSessionIds.add(params.sessionId);
    scheduleCoalescedBadgeRefresh();
}
