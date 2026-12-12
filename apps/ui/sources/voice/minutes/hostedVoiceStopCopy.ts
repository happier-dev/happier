import type { HostedVoiceStopCause } from '@happier-dev/protocol/voice/hostedVoice';

export const HOSTED_VOICE_STOP_COPY = {
    voice_no_allowance: 'settingsVoice.pages.minutes.noMinutesYourPlan',
    voice_balance_depleted: 'settingsVoice.pages.conversations.balanceDepleted',
    voice_session_cap_reached: 'errors.voiceSessionLimitExpired',
    voice_daily_cap_reached: 'settingsVoice.pages.minutes.dailyCapReached',
    voice_global_cap_reached: 'errors.voiceServiceUnavailable',
    voice_lease_expired: 'settingsVoice.pages.minutes.leaseExpired',
} as const satisfies Readonly<Record<HostedVoiceStopCause, string>>;
