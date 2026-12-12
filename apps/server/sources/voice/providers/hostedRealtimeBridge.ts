import jwt from "jsonwebtoken";
import {
    defaultHappierVoicePersonaId, defaultHostedVoicePurpose, type HappierVoicePersonaId, type HostedVoicePurpose, type HostedVoiceDeadlineCause,
} from "@happier-dev/protocol/voice/hostedVoice";

export const hostedRealtimeBridgeProviderId = "hosted_realtime_bridge";

function readUrl(value: string | undefined, protocols: readonly string[]): URL | null {
    if (!value) return null;
    const url = URL.parse(value);
    return url && protocols.includes(url.protocol) && !url.username && !url.password && !url.hash ? url : null;
}

function readConfig(env: NodeJS.ProcessEnv) {
    const endpointUrl = readUrl(env.VOICE_BRIDGE_WS_URL, ["ws:", "wss:"]);
    const signingSecret = env.VOICE_BRIDGE_SIGNING_SECRET?.trim();
    const internalSecret = env.VOICE_BRIDGE_INTERNAL_SECRET?.trim();
    if (!endpointUrl || !signingSecret || !internalSecret) return null;
    return { endpointUrl: endpointUrl.href, signingSecret };
}

export function createHostedRealtimeBridge(env: NodeJS.ProcessEnv) {
    const config = readConfig(env);
    if (!config) return null;

    return {
        endpointUrl: config.endpointUrl,
        mintLease(leaseId: string, expiresAt: Date, options?: { personaId: HappierVoicePersonaId; purpose: HostedVoicePurpose; deadlineCause?: HostedVoiceDeadlineCause }) {
            const { personaId = defaultHappierVoicePersonaId, purpose = defaultHostedVoicePurpose, deadlineCause } = options ?? {};
            return jwt.sign({ leaseId, exp: expiresAt.getTime() / 1000, personaId, purpose, deadlineCause }, config.signingSecret, {
                algorithm: "HS256",
                noTimestamp: true,
            });
        },
    };
}
