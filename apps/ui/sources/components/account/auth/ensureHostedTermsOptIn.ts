import { HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInStatusSchema, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { requestHostedTermsAcceptance } from './requestHostedTermsAcceptance';

const PATH = '/v1/account/legal/terms-acceptance';

/** Ask once for this hosted use, then let its owning server effect read the recorded Account assent. */
export async function ensureHostedTermsOptIn(serverId: string, context: HostedTermsOptInContext,
    consentLabel: string, signal?: AbortSignal): Promise<boolean> {
    const profile = getServerProfileById(serverId);
    if (!profile) throw new Error('Terms Home unavailable');
    if (!isHappierCloudServerUrl(profile.serverUrl)) return true;
    const captured = await captureLazyActionAccountContext(serverId, signal);
    try {
        const status = await captured.request(`${PATH}?context=${encodeURIComponent(context)}`, { signal });
        if (!status.ok) throw new Error(`Terms status unavailable (${status.status})`);
        if (HostedTermsOptInStatusSchema.parse(await status.json()).accepted) return true;
        if (!await requestHostedTermsAcceptance(signal, consentLabel)) return false;
        const accepted = await captured.request(PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } }), signal });
        if (!accepted.ok || !HostedTermsOptInStatusSchema.parse(await accepted.json()).accepted) {
            throw new Error(`Terms acceptance failed (${accepted.status})`);
        }
        return true;
    } finally {
        captured.dispose();
    }
}
