import { HAPPIER_CLOUD_TERMS_VERSION, HostedTermsOptInStatusSchema, type HostedTermsAcceptance, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { requestHostedTermsAcceptance } from './requestHostedTermsAcceptance';

const PATH = '/v1/account/legal/terms-acceptance';

/** Return the version to submit with the hosted effect, or null when the person declines. */
export async function prepareHostedTermsOptIn(serverId: string, context: HostedTermsOptInContext,
    consentLabel: string, signal?: AbortSignal): Promise<HostedTermsAcceptance | null | undefined> {
    return prepare(serverId, context, consentLabel, signal, false);
}

export async function ensureHostedTermsOptIn(serverId: string, context: HostedTermsOptInContext,
    consentLabel: string, signal?: AbortSignal): Promise<boolean> {
    return (await prepare(serverId, context, consentLabel, signal, true)) !== null;
}

async function prepare(serverId: string, context: HostedTermsOptInContext, consentLabel: string,
    signal: AbortSignal | undefined, recordImmediately: boolean): Promise<HostedTermsAcceptance | null | undefined> {
    const profile = getServerProfileById(serverId);
    if (!profile) throw new Error('Terms Home unavailable');
    if (!isHappierCloudServerUrl(profile.serverUrl)) return;
    const captured = await captureLazyActionAccountContext(serverId, signal);
    try {
        const status = await captured.request(`${PATH}?context=${encodeURIComponent(context)}`, { signal });
        if (!status.ok) throw new Error(`Terms status unavailable (${status.status})`);
        if (HostedTermsOptInStatusSchema.parse(await status.json()).accepted) return;
        if (!await requestHostedTermsAcceptance(signal, consentLabel)) return null;
        const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION } as const;
        if (!recordImmediately) return termsAcceptance;
        const accepted = await captured.request(PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context, termsAcceptance }), signal });
        if (!accepted.ok || !HostedTermsOptInStatusSchema.parse(await accepted.json()).accepted) {
            throw new Error(`Terms acceptance failed (${accepted.status})`);
        }
    } finally {
        captured.dispose();
    }
}
