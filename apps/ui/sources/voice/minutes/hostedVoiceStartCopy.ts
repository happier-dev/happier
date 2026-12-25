export const HOSTED_VOICE_START_COPY = {
    plan_config_unavailable: 'errors.hostedVoicePlanUnavailable',
    voice_bridge_unavailable: 'errors.hostedVoiceBridgeUnavailable',
    misconfigured: 'voice.readiness.hosted_voice_unconfigured',
} as const;

export type HostedVoiceStartFailure = keyof typeof HOSTED_VOICE_START_COPY;

export function isHostedVoiceStartFailure(reason: unknown): reason is HostedVoiceStartFailure {
    return typeof reason === 'string' && Object.hasOwn(HOSTED_VOICE_START_COPY, reason);
}
