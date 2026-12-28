import {
    consumePendingAdministrationOAuth,
    setPendingAdministrationOAuth,
    type PendingGitHubAppManifestSetupRecord,
} from '@/sync/domains/pending/pendingAdministrationOAuth';

type PendingGitHubAppReturn = Readonly<{
    registrationId: string;
    returnTo: string;
}>;

/**
 * Where a manifest-assisted registration should land when GitHub returns.
 *
 * Neither variant carries a finished path, because the registration id only
 * exists after the exchange; the callback owner builds the destination from the
 * exact administration tree the setup was started in.
 */
export type PendingGitHubAppManifestSetup = PendingGitHubAppManifestSetupRecord;

/**
 * The shared administration OAuth store holds the return across navigation:
 * browser manifest setup replaces the current document and verification can open a new one.
 */
export function recordPendingGitHubAppVerification(value: PendingGitHubAppReturn): void {
    setPendingAdministrationOAuth({ kind: 'github_app_verification', verification: { ...value } });
}

export function consumePendingGitHubAppVerification(registrationId: string): PendingGitHubAppReturn | null {
    return consumePendingAdministrationOAuth(
        'github_app_verification',
        (pending) => pending.verification.registrationId === registrationId,
    )?.verification ?? null;
}

export function recordPendingGitHubAppManifestSetup(value: PendingGitHubAppManifestSetup): void {
    setPendingAdministrationOAuth({ kind: 'github_app_manifest_setup', setup: value });
}

export function consumePendingGitHubAppManifestSetup(): PendingGitHubAppManifestSetup | null {
    return consumePendingAdministrationOAuth('github_app_manifest_setup')?.setup ?? null;
}
