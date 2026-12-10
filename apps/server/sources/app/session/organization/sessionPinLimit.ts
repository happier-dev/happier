import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS } from "@happier-dev/protocol/sessions/organization/constants";

import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { readAccountLimitsInTx } from "@/app/plans/accountPlanEntitlement";

import type { SessionOrganizationTx } from "./types";

/** Count every pin that still protects a Session from retention, including archive pins. */
export function countAccountPinsInTx(tx: SessionOrganizationTx, accountId: string): Promise<number> {
    return tx.sessionPin.count({ where: { accountId } });
}

/**
 * The Account's pin limit: its plan limit, never above the structural ceiling that released
 * snapshot readers enforce (`SESSION_ORGANIZATION_MAX_PINNED_SESSIONS`). Read only when a request
 * would add a pin, so unpins and re-pins cost no extra query.
 */
export async function readSessionPinLimitInTx(tx: SessionOrganizationTx, accountId: string): Promise<number> {
    const limits = await readAccountLimitsInTx(tx, accountId, await readHomeEffectiveEnv({ tx }));
    return limits.pinnedSessions ?? SESSION_ORGANIZATION_MAX_PINNED_SESSIONS;
}
