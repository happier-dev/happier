import type { HostedVoicePurpose } from "@happier-dev/protocol/voice/hostedVoice";

export function hostedVoiceBilledSeconds(durationSeconds: number, purpose: string): number {
    return purpose === "dictation" ? Math.ceil(durationSeconds / 2) : durationSeconds;
}

export function hostedVoiceMaxDurationSeconds(billedSeconds: number, purpose: HostedVoicePurpose): number {
    return purpose === "dictation" ? billedSeconds * 2 : billedSeconds;
}

export function splitHostedVoiceCharge(lease: Readonly<{
    purpose: string;
    reservedSeconds: number;
    packReservedSeconds: number;
}>, durationSeconds: number) {
    const billed = hostedVoiceBilledSeconds(durationSeconds, lease.purpose);
    const monthlyReservation = hostedVoiceBilledSeconds(lease.reservedSeconds, lease.purpose) - lease.packReservedSeconds;
    const monthlySeconds = Math.min(monthlyReservation, billed);
    return { monthlySeconds, packSeconds: billed - monthlySeconds };
}
