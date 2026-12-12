import { HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInStatusSchema, type HostedTermsAcceptance, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { tLoose } from '@/text';
import { requestHostedTermsAcceptance } from './requestHostedTermsAcceptance';

const PATH = '/v1/account/legal/terms-acceptance';

/** For an effect that can't carry the acceptance itself: asks once and records it first. False when the person declines. */
export async function ensureHostedTermsOptIn(serverId: string, context: HostedTermsOptInContext, signal: AbortSignal,
    expectedScope: LazyActionAccountContext['accountLifetime']['scope'],
): Promise<boolean> {
    const result = await prepareHostedTermsOptIn(serverId, context, tLoose('settingsAccount.nativePassword.cloudTermsConsent'), signal,
        async (request, termsAcceptance) => {
            if (!termsAcceptance) return;
            const recorded = await request(PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ context, termsAcceptance }), signal });
            if (!recorded.ok) throw new Error(`Terms acceptance was not recorded (${recorded.status})`);
        }, expectedScope);
    return result !== null;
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
        const status = await captured.request(`${PATH}?context=${encodeURIComponent(context)}`, { signal });
        if (!status.ok) throw new Error(`Terms status unavailable (${status.status})`);
        if (HostedTermsOptInStatusSchema.parse(await status.json()).accepted) {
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
