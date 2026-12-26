import { HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE, HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInStatusSchema, type HostedTermsAcceptance, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { tLoose } from '@/text/i18n';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext, withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { requestHostedTermsAcceptance } from './requestHostedTermsAcceptance';

const PATH = '/v1/account/legal/terms-acceptance';
const openTermsQuestions = new Map<string, Promise<boolean>>();

export function hostedTermsDeclined() {
    return Object.assign(new Error('cancelled'), { code: 'cancelled' as const });
}

async function hasRecordedTerms(account: LazyActionAccountContext, context: HostedTermsOptInContext, signal?: AbortSignal) {
    const status = await account.request(`${PATH}?context=${encodeURIComponent(context)}`, { signal });
    if (!status.ok) throw new Error(`Terms status unavailable (${status.status})`);
    return HostedTermsOptInStatusSchema.parse(await status.json()).accepted;
}

async function askAndRecordTerms(account: LazyActionAccountContext, missing: readonly HostedTermsOptInContext[], signal?: AbortSignal) {
    const consentLabel = missing.includes('provider_key_attachment')
        ? tLoose('settingsAccount.nativePassword.cloudProviderKeyTermsConsent')
        : missing.includes('cloud_machine')
            ? tLoose('settingsAccount.nativePassword.cloudMachineTermsConsent')
            : undefined;
    if (!await requestHostedTermsAcceptance(signal, consentLabel)) return false;
    signal?.throwIfAborted();
    account.assertCurrent();
    const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
    for (const context of missing) {
        const response = await account.request(PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context, termsAcceptance }), signal }, { retry: 'none' });
        if (!response.ok || !HostedTermsOptInStatusSchema.parse(await response.json()).accepted) {
            throw new Error(`Terms acceptance was not recorded (${response.status})`);
        }
    }
    return true;
}

/** Ask once for the missing contexts of an effect tied to this captured Account. */
export async function ensureHostedTermsOptIn(input: Readonly<{
    contexts: readonly HostedTermsOptInContext[];
    signal?: AbortSignal;
    interactive?: boolean;
}> & (
    { account: LazyActionAccountContext }
    | { serverId: string; expectedScope: LazyActionAccountContext['accountLifetime']['scope'] }
)): Promise<boolean> {
    if ('serverId' in input) {
        const profile = getServerProfileById(input.serverId);
        if (!profile) throw new Error('Terms Home unavailable');
        if (!isHappierCloudServerUrl(profile.serverUrl)) return true;
    }
    const account = 'account' in input ? input.account : await captureLazyActionAccountContext(
        input.serverId, input.signal, undefined, input.expectedScope,
    );
    try {
        return await withActionAccountRequestSignal(account, input.signal, async signal => {
            const statuses = await Promise.all(input.contexts.map(context => hasRecordedTerms(account, context, signal)));
            const missing = input.contexts.filter((_, index) => !statuses[index]);
            signal?.throwIfAborted();
            account.assertCurrent();
            if (missing.length === 0) return true;
            if (input.interactive === false) {
                throw Object.assign(new Error(HAPPIER_CLOUD_TERMS_REQUIRED_MESSAGE), { code: 'terms_acceptance_required' });
            }
            const key = serverAccountScopedResourceKey(account.accountLifetime.scope, ...missing.sort());
            let decision = openTermsQuestions.get(key);
            if (!decision) {
                decision = askAndRecordTerms(account, missing, signal).finally(() => openTermsQuestions.delete(key));
                openTermsQuestions.set(key, decision);
            }
            const accepted = await decision;
            if (accepted) {
                signal?.throwIfAborted();
                account.assertCurrent();
            }
            return accepted;
        });
    } finally {
        if (!('account' in input)) account.dispose();
    }
}

/** Return the version to submit with the hosted effect, or null when the person declines. */
export async function prepareHostedTermsOptIn(serverId: string, context: HostedTermsOptInContext,
    consentLabel: string, signal?: AbortSignal,
    acceptWithEffect?: (request: LazyActionAccountContext['request'], acceptance?: HostedTermsAcceptance) => Promise<void>,
    expectedScope?: LazyActionAccountContext['accountLifetime']['scope'],
): Promise<HostedTermsAcceptance | null | undefined> {
    const profile = getServerProfileById(serverId);
    if (!profile) throw new Error('Terms Home unavailable');
    if (!isHappierCloudServerUrl(profile.serverUrl)) return;
    const captured = await captureLazyActionAccountContext(serverId, signal, undefined, expectedScope);
    try {
        if (await hasRecordedTerms(captured, context, signal)) {
            await acceptWithEffect?.(captured.request);
            return;
        }
        if (!await requestHostedTermsAcceptance(signal, consentLabel)) return null;
        const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION } as const;
        await acceptWithEffect?.(captured.request, termsAcceptance);
        return termsAcceptance;
    } finally {
        captured.dispose();
    }
}
