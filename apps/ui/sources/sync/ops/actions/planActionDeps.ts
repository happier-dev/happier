import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/teams';

import { fetchAccountPlan, fetchAccountSupporter, patchSupporterProfile, PlanSurfaceRequestError, postSupporterAskClose, postSupporterLookup, postTeamBillingCheckout, putSupporterRing } from '@/sync/api/account/apiAccountPlan';
import { fetchSessionRetentionSummary } from '@/sync/api/session/apiRetentionSummary';
import { listLeavingSessions } from '@/sync/api/session/apiSessionLeaving';
import { fetchSupportersWall } from '@/sync/api/supporters/fetchSupportersWall';
import { getAccountPlanEntry, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import {
    applySupporterCode,
    claimGithubSponsorship,
    openBillingManage,
    openPlanCheckout,
    openSupporterCheckout,
    refreshBilling,
    restorePurchases,
    supportsHostedCheckout,
    usesAccountBilling,
} from '@/sync/domains/purchases/purchaseFlow';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { writeLeavingFootDismissal } from '@/sync/domains/session/retention/leavingFootDismissal';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

function refusal(errorCode: string) {
    return { ok: false as const, errorCode, error: errorCode };
}

const opened = { opened: true } as const;

type PlanActions = NonNullable<ActionExecutorDeps['planActions']>;

const publicAndDeviceActions = {
    // The public names only: a supporter who chose none is on the wall by number, not in a list of names.
    'supporter.credits.list': async ({ context }) => ({
        supporters: (await fetchSupportersWall(context.signal)).entries.flatMap(({ number, name }) => (name ? [{ number, name }] : [])),
    }),
    'app.icon.list': async () => ({ icons: [] }),
    'app.icon.set': async () => refusal('app_icon_unavailable'),
} satisfies PlanActions;

export function createPlanActionDeps(account: LazyActionAccountContext | undefined): PlanActions {
    if (!account) return publicAndDeviceActions;

    const captureFocusedAccount = () => {
        account.assertCurrent();
        const active = captureActiveServerAccountScopeLifetime();
        return active && areServerAccountScopesEqual(active.scope, account.accountLifetime.scope) ? active : null;
    };

    const readFocusedPlan = async () => {
        const active = captureFocusedAccount();
        if (!active) return null;
        if (!getAccountPlanEntry().data) await refreshAccountPlan();
        account.assertCurrent();
        return active.isCurrent() ? getAccountPlanEntry().data : null;
    };

    return {
        ...publicAndDeviceActions,
        [TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1]: ({ input, context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            if (!supportsHostedCheckout()) return refusal('checkout_unavailable');
            try {
                const { url } = await postTeamBillingCheckout(input.teamId, signal, account.request);
                account.assertCurrent();
                if (signal?.aborted) return refusal('checkout_unavailable');
                return await openExternalUrl(url) ? opened : refusal('checkout_open_failed');
            } catch (error) {
                if (error instanceof PlanSurfaceRequestError && error.code) return refusal(error.code);
                throw error;
            }
        }),
        'account.plan.get': ({ context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            const active = captureFocusedAccount();
            if (active) {
                await refreshAccountPlan();
                account.assertCurrent();
                if (!active.isCurrent()) return refusal('action_account_scope_changed');
                const entry = getAccountPlanEntry();
                if (entry.status === 'ready' && entry.data) return entry.data;
                return refusal(entry.status === 'unavailable' ? 'plans_unavailable' : 'plan_read_failed');
            }
            const result = await fetchAccountPlan(signal, account.request);
            account.assertCurrent();
            return result.kind === 'ok' ? result.plan : refusal('plans_unavailable');
        }),
        'billing.checkout.open': async ({ input: { offerId, interval, amountMinor } }) => {
            const plan = await readFocusedPlan();
            const offers = plan?.offers;
            if (!offers) return refusal('checkout_unavailable');
            const { accountId } = account;
            let result;
            if (offerId === 'supporter' && offers.supporter && interval !== 'year') {
                result = await openSupporterCheckout({
                    offer: offers.supporter, interval: interval === 'month' ? 'monthly' : 'once', accountId, amountMinor,
                });
            } else {
                const offer = offers.plans.find(candidate => candidate.id === offerId);
                if (!offer || interval === 'once' || amountMinor !== undefined) return refusal('checkout_unavailable');
                result = await openPlanCheckout({ plan: offer, interval, accountId });
            }
            if (result === 'opened') return opened;
            if (result === 'store_subscription_active') return refusal(result);
            return refusal(result === 'unavailable' ? 'checkout_unavailable' : 'checkout_open_failed');
        },
        'billing.manage.open': async () => {
            const plan = await readFocusedPlan();
            if (!plan) return refusal('plans_unavailable');
            return await openBillingManage(plan.offers?.portalUrl ?? null, {
                accountId: account.accountId, source: plan.plan?.source ?? null,
            }) ? opened : refusal('billing_manage_open_failed');
        },
        'billing.restore': async () => {
            if (!await readFocusedPlan()) return refusal('plans_unavailable');
            return await restorePurchases(account.accountId) ? { restored: true } : refusal('billing_restore_unavailable');
        },
        'billing.refresh': async () => {
            const active = captureFocusedAccount();
            if (!active || !await readFocusedPlan()) return refusal('plans_unavailable');
            await refreshBilling(active.isCurrent);
            account.assertCurrent();
            if (!active.isCurrent()) return refusal('action_account_scope_changed');
            return { ok: true };
        },
        'supporter.code.apply': async ({ input }) => {
            if (!supportsHostedCheckout()) return refusal('supporter_code_invalid');
            if (!await readFocusedPlan()) return refusal('supporter_code_failed');
            if (usesAccountBilling()) return refusal('supporter_code_invalid');
            const result = await applySupporterCode(input.code);
            return result === 'applied' ? { applied: true } : refusal(`supporter_code_${result}`);
        },
        'supporter.profile.get': ({ context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            const current = await fetchAccountSupporter(signal, account.request);
            if (!current.record) return refusal('not_a_supporter');
            const profile = current.record.publicName !== undefined ? current.record
                : await postSupporterLookup(HAPPIER_CLOUD_ORIGIN, current.record.code, signal);
            account.assertCurrent();
            if (!profile) return refusal('not_a_supporter');
            return { publicName: profile.publicName ?? null, publicLink: profile.publicLink ?? null, label: Boolean(profile.githubLogin) };
        }),
        'supporter.profile.update': ({ input: { label, ...profile }, context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            const current = await fetchAccountSupporter(signal, account.request);
            if (!current.record) return refusal('not_a_supporter');
            if (label === true && !current.record.githubLogin) return refusal('github_link_required');
            const code = current.record.publicName === undefined ? current.record.code : undefined;
            account.assertCurrent();
            await patchSupporterProfile({ ...profile, ...(label === false ? { githubLogin: null } : {}) }, {
                cloudOrigin: HAPPIER_CLOUD_ORIGIN, code, signal, request: account.request,
            });
            return { ok: true };
        }),
        'supporter.ring.set': ({ input, context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            try {
                const { visible } = await putSupporterRing(input.visible, { signal, request: account.request });
                return { visible };
            } catch (error) {
                if (error instanceof PlanSurfaceRequestError && error.code) return refusal(error.code);
                throw error;
            }
        }),
        'supporter.github.link': async () => {
            if (!await readFocusedPlan()) return refusal('plans_unavailable');
            return await claimGithubSponsorship(account.accountId) ? opened : refusal('github_link_unavailable');
        },
        'supporter.ask.close': ({ input, context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            await postSupporterAskClose(input.ask, signal, account.request);
            return { ok: true };
        }),
        'session.retention.leaving.dismiss': async ({ input }) => {
            account.assertCurrent();
            writeLeavingFootDismissal(account.serverId, { leavingThrough: input.through });
            return { dismissed: true };
        },
        'session.retention.leaving.list': ({ context }) => withActionAccountRequestSignal(account, context.signal, (signal) =>
            runWithServerRequestAuthorityForServerAccountScope({
                scope: account.accountLifetime.scope,
                activeRequest: account.request,
                signal,
            }, authority => listLeavingSessions({
                request: authority.request,
                signal,
                assertScope: account.assertCurrent,
                readTitles: async sessionIds => {
                    const snapshots = await readSessionSnapshotsForAuthority({
                        authority, sessionIds, includeTurns: false, signal, isCurrent: account.accountLifetime.isCurrent,
                    });
                    const titles = new Map<string, string>();
                    for (const [id, snapshot] of snapshots) {
                        if (snapshot.ok) titles.set(id, getSessionName(snapshot.snapshot.session, authority.scope.serverId, { snapshotOnly: true }));
                    }
                    return titles;
                },
            }))),
        'session.retention.summary.get': ({ context }) => withActionAccountRequestSignal(account, context.signal, async (signal) => {
            const summary = await fetchSessionRetentionSummary(signal, account.request);
            account.assertCurrent();
            return summary;
        }),
    };
}
