import type { HostedVoicePurpose } from "@happier-dev/protocol/voice/hostedVoice";
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";

const dictationRateMultiplier = HAPPIER_CLOUD_PLANS_CATALOG_V1.voice.dictationRateMultiplier;
export const unmeteredVoiceGrant = "unmetered";

export function hostedVoiceBilledSeconds(durationSeconds: number, purpose: string): number {
    return purpose === "dictation" ? Math.ceil(durationSeconds * dictationRateMultiplier) : durationSeconds;
}

export function hostedVoiceMaxDurationSeconds(billedSeconds: number, purpose: HostedVoicePurpose): number {
    return purpose === "dictation" ? Math.floor(billedSeconds / dictationRateMultiplier) : billedSeconds;
}

export function splitHostedVoiceCharge(lease: Readonly<{
    grantedBy: string;
    purpose: string;
    reservedSeconds: number;
    packReservedSeconds: number;
}>, durationSeconds: number) {
    if (lease.grantedBy === unmeteredVoiceGrant) return { monthlySeconds: 0, packSeconds: 0 };
    const billed = hostedVoiceBilledSeconds(durationSeconds, lease.purpose);
    const monthlyReservation = hostedVoiceBilledSeconds(lease.reservedSeconds, lease.purpose) - lease.packReservedSeconds;
    const monthlySeconds = Math.min(monthlyReservation, billed);
    return { monthlySeconds, packSeconds: billed - monthlySeconds };
}
