import { HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInStatusSchema, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createServerFetchForActiveServer } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { requestHostedTermsAcceptance } from './requestHostedTermsAcceptance';

const PATH = '/v1/account/legal/terms-acceptance';

/** Ask once for this hosted use, then let its owning server effect read the recorded Account assent. */
export async function ensureHostedTermsOptIn(context: HostedTermsOptInContext, consentLabel: string, signal?: AbortSignal): Promise<boolean> {
    if (!isHappierCloudServerUrl(getActiveServerSnapshot().serverUrl)) return true;
    const request = createServerFetchForActiveServer();
    const status = await request(`${PATH}?context=${encodeURIComponent(context)}`, { signal });
    if (!status.ok) throw new Error(`Terms status unavailable (${status.status})`);
    if (HostedTermsOptInStatusSchema.parse(await status.json()).accepted) return true;
    if (!await requestHostedTermsAcceptance(signal, consentLabel)) return false;
    const accepted = await request(PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } }), signal });
    if (!accepted.ok || !HostedTermsOptInStatusSchema.parse(await accepted.json()).accepted) {
        throw new Error(`Terms acceptance failed (${accepted.status})`);
    }
    return true;
}
