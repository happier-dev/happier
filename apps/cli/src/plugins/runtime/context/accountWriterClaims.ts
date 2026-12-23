import type { PluginError } from '@happier-dev/plugin-sdk';
import type { CanonicalPluginManifest } from '@/plugins/manifest/types';

export type PendingAccountPluginWriterClaim = {
    readonly promise: Promise<PluginError | null>;
    readonly prioritize?: () => void;
    tracedWait?: Promise<PluginError | null>;
};

/** Claim attempts are private to the host. A settled result does not confer Data authority. */
export type AccountPluginWriterClaim = Readonly<{
    manifest: CanonicalPluginManifest;
    occurrenceId: string | undefined;
    accountLifetimeToken: number;
    availabilityChangeKey: string;
    diagnosticClaimAttemptId?: string;
}> & {
    result: PendingAccountPluginWriterClaim | PluginError | null;
    /** The stored rows a quota refusal was decided on. Another key lets the next save claim again. */
    storedRowsKey: string | null;
};

export type AccountPluginWriterClaims = Map<string, AccountPluginWriterClaim>;

/** Daemon replacements and one-shot Account registries in this process share writer admission. */
export const processAccountPluginWriterClaims: AccountPluginWriterClaims = new Map();
