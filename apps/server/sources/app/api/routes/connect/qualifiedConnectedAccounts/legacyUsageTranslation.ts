import { ConnectedServiceQuotaSnapshotV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { resolveConnectedServiceQuotaFreshUntilMs } from '@happier-dev/protocol/connect/quotaObservationTime';
import { projectBuiltInLegacyConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';

function projectUsageSource(source: string) {
    switch (source) {
        case "runtimeSignal":
            return "in_band_provider_snapshot";
        case "providerHttp":
            return "provider_api";
        case "proxy":
            return "background_fetch";
        case "connectedServiceProbe":
            return "user_probe";
        case "cached":
            return "cached";
        case "manual":
            return "manual_refresh";
        default:
            return "unknown";
    }
}

function projectUsageConfidence(confidence: string) {
    if (confidence === "confirmed") return "exact";
    if (confidence === "estimated") return "estimated";
    return "unknown";
}

export function projectProviderAccountUsageSnapshotToLegacyQuota(
    params: Readonly<{
        serviceId: string;
        profileId: string;
        snapshot: unknown;
    }>,
) {
    const snapshot =
        ProviderAccountUsageSnapshotV1Schema.parse(params.snapshot);
    return projectBuiltInLegacyConnectedServiceQuotaSnapshotV1(
        ConnectedServiceQuotaSnapshotV1Schema.parse({
            v: 1,
            serviceId: params.serviceId,
            profileId: params.profileId,
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            planLabel: snapshot.planLabel ?? null,
            accountLabel: snapshot.accountLabel ?? null,
            providerId: snapshot.providerId,
            activeAccountId:
                snapshot.recordKey.accountSubjectId,
            fetchedAtMs: snapshot.fetchedAtMs,
            staleAtMs: resolveConnectedServiceQuotaFreshUntilMs(snapshot.fetchedAtMs, snapshot.staleAfterMs) ?? undefined,
            source: projectUsageSource(snapshot.source),
            confidence:
                projectUsageConfidence(snapshot.confidence),
            ...(snapshot.recoveryCredits
                ? { recoveryCredits: snapshot.recoveryCredits }
                : {}),
            ...(snapshot.recoveryCreditDetails
                ? { recoveryCreditDetails: snapshot.recoveryCreditDetails }
                : {}),
            meters: snapshot.meters,
        }),
    );
}
