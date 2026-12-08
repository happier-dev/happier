/** The current installation must have signed the host pin before Cloud may use its repair key. */
export function repairSetupStatusForMachine(
    credential: Readonly<{ installationId: string | null; activatedAt: Date | null;
        address: string | null; hostKey: string | null }> | null | undefined,
    installationId: string | null,
): 'ready' | 'needs_setup' | undefined {
    if (!credential) return undefined;
    return credential.activatedAt && credential.installationId === installationId
        && credential.address && credential.hostKey ? 'ready' : 'needs_setup';
}
