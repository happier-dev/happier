import {
    ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH,
    AccountPlanResponseV1Schema,
    AccountPlanUnavailableV1Schema,
    type DeploymentCredentialCustodyV1,
    AccountPlanSwitchEstimateV1Schema,
    BACKUP_VAULT_CHECKOUT_EMAIL_PATH,
    BILLING_PLAN_CANCEL_PATH_V1,
    BILLING_PLAN_CHANGE_PATH_V1,
    BillingCheckoutSessionV1Schema,
    BillingPlanCancelResultV1Schema,
    type BillingPlanCancelInputV1,
    BillingRefreshResultV1Schema,
    type BillingRefreshInputV1,
    BillingPlanChangeResultV1Schema,
    type BillingPlanChangeInputV1,
    NATIVE_REFERRAL_OFFER_PATH,
    NativeReferralOfferV1Schema,
    type NativeReferralOfferV1,
    type NativeReferralOfferInputV1,
    BackupVaultCheckoutEmailV1Schema,
    type AccountPlanResponseV1,
    type PlanIntervalV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { TEAM_BILLING_CHECKOUT_PATH, TEAM_BILLING_PORTAL_PATH, TeamBillingCheckoutV1Schema } from '@happier-dev/protocol/teams';
import {
    SUPPORTER_ASKS_PATH_V1,
    SupporterAskDueV1Schema,
    AccountSupporterResponseV1Schema,
    SupporterLookupResponseV1Schema,
    type AccountSupporterPutRequestV1,
    type AccountSupporterResponseV1,
} from '@happier-dev/protocol/plans/supporterV1';

import { z } from 'zod/mini';
import { serverFetch, type ServerFetch } from '@/sync/http/client';

/**
 * HTTP adapters for the Plans & Supporter surfaces (plans 01, 03).
 *
 * Every function maps a route's documented outcomes to a typed result and throws only for an
 * unexpected status or a malformed body, so callers never read a failed request as "Free".
 */

export type AccountPlanReadResult =
    | Readonly<{ kind: 'ok'; plan: AccountPlanResponseV1 }>
    /** 404: neither `plans` nor `supporter` is on for this server. */
    | Readonly<{ kind: 'unavailable'; deploymentCredentialCustody?: DeploymentCredentialCustodyV1 }>;

export class PlanSurfaceRequestError extends Error {
    readonly status: number;
    readonly code: string | null;

    constructor(path: string, status: number, code: string | null) {
        super(`${path} answered ${status}${code ? ` (${code})` : ''}`);
        this.name = 'PlanSurfaceRequestError';
        this.status = status;
        this.code = code;
    }
}

async function readErrorCode(response: Response): Promise<string | null> {
    try {
        const body: unknown = await response.json();
        if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
            return (body as { error: string }).error;
        }
    } catch {
        // A non-JSON error body carries no code.
    }
    return null;
}

/** `includeQuota` asks for this month's hosted allowances, which only an open Plans page reads. */
export async function fetchAccountPlan(signal?: AbortSignal, request: ServerFetch = serverFetch, options: Readonly<{ includeQuota?: boolean }> = {}): Promise<AccountPlanReadResult> {
    const path = '/v1/account/plan';
    const response = await request(options.includeQuota ? `${path}?includeQuota=1` : path, { method: 'GET', signal });
    if (response.status === 404) {
        const unavailable = AccountPlanUnavailableV1Schema.safeParse(await response.json().catch(() => undefined));
        const custody = unavailable.success ? unavailable.data.offers?.deploymentCredentialCustody : undefined;
        return custody ? { kind: 'unavailable', deploymentCredentialCustody: custody } : { kind: 'unavailable' };
    }
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return { kind: 'ok', plan: AccountPlanResponseV1Schema.parse(await response.json()) };
}

async function fetchPlanEstimate(planId: string, interval: PlanIntervalV1, signal: AbortSignal, checkoutReturnUrl?: string) {
    const path = ACCOUNT_PLAN_SWITCH_ESTIMATE_PATH;
    const query = new URLSearchParams({ product: `plan:${planId}:${interval}` });
    if (checkoutReturnUrl !== undefined) query.set('checkoutReturnUrl', checkoutReturnUrl);
    return serverFetch(`${path}?${query}`, { method: 'GET', signal }, undefined, async (response) => {
        if (response.status === 404 || response.status === 503) return null;
        if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
        return AccountPlanSwitchEstimateV1Schema.parse(await response.json());
    });
}

export async function fetchAccountPlanSwitchEstimate(planId: string, interval: PlanIntervalV1, signal: AbortSignal) {
    return (await fetchPlanEstimate(planId, interval, signal))?.estimate ?? null;
}

export async function fetchAccountPlanCheckoutPrice(planId: string, interval: PlanIntervalV1, checkoutReturnUrl: string, signal: AbortSignal) {
    return (await fetchPlanEstimate(planId, interval, signal, checkoutReturnUrl))?.checkout ?? null;
}

export async function postBillingPlanChange(input: BillingPlanChangeInputV1, request: ServerFetch, signal?: AbortSignal) {
    const path = BILLING_PLAN_CHANGE_PATH_V1;
    const response = await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return BillingPlanChangeResultV1Schema.parse(await response.json());
}

/** An optional, authenticated purchase result. It carries no Account verification evidence. */
export async function fetchBackupVaultCheckoutEmail(checkoutId: string, signal: AbortSignal): Promise<string | null> {
    const path = BACKUP_VAULT_CHECKOUT_EMAIL_PATH.replace(':checkoutId', encodeURIComponent(checkoutId));
    const response = await serverFetch(path, { method: 'GET', signal });
    if (!response.ok) return null;
    return BackupVaultCheckoutEmailV1Schema.parse(await response.json()).email;
}

/**
 * A checkout this server makes for the account (`POST /v1/billing/checkout`): `product` is
 * `plan:<planId>:<interval>` or `supporter:monthly` / `supporter:once`. Keep the Home's
 * refusal code so callers can show the appropriate billing guidance.
 */
export async function postBillingCheckout(input: Readonly<{ product: string; amountCents?: number; returnUrl: string }>, request: ServerFetch = serverFetch, signal?: AbortSignal): Promise<
    Readonly<{ url: string; checkoutId?: string }> | Readonly<{ error: string }> | null
> {
    const response = await request('/v1/billing/checkout', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
    });
    if (!response.ok) {
        const error = await readErrorCode(response);
        return error ? { error } : null;
    }
    const body = BillingCheckoutSessionV1Schema.safeParse(await response.json());
    return body.success ? body.data : null;
}

export async function postNativeReferralOffer(input: NativeReferralOfferInputV1): Promise<NativeReferralOfferV1> {
    const path = NATIVE_REFERRAL_OFFER_PATH;
    const response = await serverFetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    if (response.status === 404) return { kind: 'none' };
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return NativeReferralOfferV1Schema.parse(await response.json());
}

/**
 * A signed-in billing portal for the account (`POST /v1/billing/portal`). `customer_not_found` when the
 * provider keeps no customer under this Account (it paid with an email another Account already holds);
 * null where the server has none for another reason (older servers, provider down).
 */
export async function postBillingPortal(): Promise<Readonly<{ url: string }> | 'customer_not_found' | null> {
    const response = await serverFetch('/v1/billing/portal', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (response.status === 404 && await readErrorCode(response) === 'customer_not_found') return 'customer_not_found';
    if (!response.ok) return null;
    const body = z.object({ url: z.url({ protocol: /^https$/ }) }).safeParse(await response.json());
    return body.success ? { url: body.data.url } : null;
}

/** Ends the named web subscription of the Account at the end of its paid period; refusals keep the server's code. */
export async function postBillingPlanCancel(input: BillingPlanCancelInputV1, request: ServerFetch, signal?: AbortSignal) {
    const path = BILLING_PLAN_CANCEL_PATH_V1;
    const response = await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal,
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return BillingPlanCancelResultV1Schema.parse(await response.json());
}

/** Behind Check again on Cloud: re-reads the provider and writes only a real change. */
export async function postBillingRefresh(request: ServerFetch = serverFetch, signal?: AbortSignal, input?: BillingRefreshInputV1) {
    const path = '/v1/billing/refresh';
    const response = await request(path, {
        method: 'POST', signal,
        ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    if (input?.checkoutId !== undefined || input?.teamId !== undefined) {
        return BillingRefreshResultV1Schema.parse(await response.json()).checkoutReceipt;
    }
}

async function postTeamBillingLink(pathTemplate: string, teamId: string, signal: AbortSignal | undefined, request: ServerFetch, receiptEmail?: string) {
    const path = pathTemplate.replace(':teamId', encodeURIComponent(teamId));
    const response = await request(path, {
        method: 'POST', signal,
        ...(receiptEmail ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptEmail }) } : {}),
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return TeamBillingCheckoutV1Schema.parse(await response.json());
}

export function postTeamBillingCheckout(teamId: string, signal: AbortSignal | undefined, request: ServerFetch, receiptEmail?: string) {
    return postTeamBillingLink(TEAM_BILLING_CHECKOUT_PATH, teamId, signal, request, receiptEmail);
}

export function postTeamBillingPortal(teamId: string, signal: AbortSignal | undefined, request: ServerFetch) {
    return postTeamBillingLink(TEAM_BILLING_PORTAL_PATH, teamId, signal, request);
}

export async function fetchSupporterAsk(signal: AbortSignal, request: ServerFetch = serverFetch) {
    const response = await request(SUPPORTER_ASKS_PATH_V1, { method: 'GET', signal });
    if (!response.ok) throw new PlanSurfaceRequestError(SUPPORTER_ASKS_PATH_V1, response.status, await readErrorCode(response));
    return SupporterAskDueV1Schema.parse(await response.json());
}

/** The session's own supporter record, including its code. Never an Action: the code is a bearer. */
export async function fetchAccountSupporter(signal?: AbortSignal, request: ServerFetch = serverFetch): Promise<AccountSupporterResponseV1> {
    const path = '/v1/account/supporter';
    const response = await request(path, { method: 'GET', signal });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return AccountSupporterResponseV1Schema.parse(await response.json());
}

/** Self-hosted only; Cloud answers 403 `billing_configured`. */
export async function putAccountSupporter(input: AccountSupporterPutRequestV1, request: ServerFetch = serverFetch, signal?: AbortSignal): Promise<void> {
    const path = '/v1/account/supporter';
    const response = await request(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal,
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
}

/**
 * Asks Happier Cloud about a supporter code (self-hosted settle path, plan 03 F6). The code goes in
 * the body, never the URL, and no credential is sent: this is a public route on another origin.
 */
export async function postSupporterLookup(cloudServerUrl: string, code: string, signal?: AbortSignal) {
    const url = `${cloudServerUrl.replace(/\/+$/, '')}/v1/supporter/lookup`;
    const response = await serverFetch(url, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
    }, { includeAuth: false });
    if (response.status === 404) return null;
    if (!response.ok) throw new PlanSurfaceRequestError('/v1/supporter/lookup', response.status, await readErrorCode(response));
    return SupporterLookupResponseV1Schema.parse(await response.json());
}

/** A detached supporter record uses body proof; an attached record uses its own Home credential. */
export async function patchSupporterProfile(
    profile: Readonly<{ publicName?: string | null; publicLink?: string | null; githubLogin?: null }>,
    options: Readonly<{ cloudOrigin: string; code?: string; signal?: AbortSignal; request: ServerFetch }>,
): Promise<void> {
    const path = '/v1/supporter/profile';
    const code = options.code;
    const request = code ? serverFetch : options.request;
    const response = await request(code ? `${options.cloudOrigin}${path}` : path, {
        method: 'PATCH',
        signal: options.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...profile, ...(code ? { code } : {}) }),
    }, code ? { includeAuth: false } : undefined);
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
}

export type SupporterWalletCard = 'supporter' | 'contributor';

/** The signed Apple Wallet pass for the Account's own card, as bytes for the platform's file handoff. */
export async function fetchSupporterApplePass(card: SupporterWalletCard): Promise<Uint8Array> {
    const path = `/v1/supporter/wallet/apple.pkpass?card=${card}`;
    const response = await serverFetch(path, { method: 'GET' });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return new Uint8Array(await response.arrayBuffer());
}

/** Issues the Google Wallet pass for the Account's own card and returns Google's save link. */
export async function postSupporterGooglePass(card: SupporterWalletCard): Promise<string> {
    const path = '/v1/supporter/wallet/google';
    const response = await serverFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card }),
    });
    if (!response.ok) throw new PlanSurfaceRequestError(path, response.status, await readErrorCode(response));
    return z.object({ saveUrl: z.url({ protocol: /^https$/, hostname: /^pay\.google\.com$/ }) }).parse(await response.json()).saveUrl;
}
