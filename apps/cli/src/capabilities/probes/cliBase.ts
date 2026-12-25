import type { CapabilityDetectRequest } from '../types';
import type { DetectCliEntry } from '../snapshots/cliSnapshot';
import { CapabilityError } from '../errors';

export function buildCliCapabilityData(opts: {
    request: CapabilityDetectRequest;
    entry: DetectCliEntry | undefined;
    agentInstallExecutionScope?: 'member';
    askedByGuest?: boolean;
}): DetectCliEntry {
    const includeLoginStatus = Boolean((opts.request.params ?? {}).includeLoginStatus);
    const entry = opts.askedByGuest && opts.entry ? withoutOwnerSignIn(opts.entry) : opts.entry ?? { available: false };
    if (entry.detectionError) {
        throw new CapabilityError(entry.detectionError.message, entry.detectionError.code);
    }

    const out: DetectCliEntry = {
        available: entry.available,
        ...(entry.installed !== undefined ? { installed: entry.installed } : {}),
        ...(entry.update ? { update: entry.update } : {}),
        ...(entry.platform ? { platform: entry.platform } : {}),
        ...(entry.install ? { install: { ...entry.install,
            ...(opts.agentInstallExecutionScope ? { executionScope: opts.agentInstallExecutionScope } : {}),
        } } : {}),
        ...(entry.dependencies ? { dependencies: entry.dependencies } : {}),
        ...(entry.runsInSessionTarget !== undefined ? { runsInSessionTarget: entry.runsInSessionTarget } : {}),
        ...(entry.signIn ? { signIn: entry.signIn } : {}),
        ...(opts.request.params?.sessionSource === 'cloud' && entry.cloudSupport ? { cloudSupport: entry.cloudSupport } : {}),
        ...(opts.request.params?.sessionSource === 'cloud' && entry.cloudPayerScope ? { cloudPayerScope: entry.cloudPayerScope } : {}),
        ...(entry.resolvedPath ? { resolvedPath: entry.resolvedPath } : {}),
        ...(entry.resolvedCommand ? { resolvedCommand: entry.resolvedCommand } : {}),
        ...(entry.resolutionSource ? { resolutionSource: entry.resolutionSource } : {}),
        ...(entry.resolutionReadOnly ? { resolutionReadOnly: entry.resolutionReadOnly } : {}),
        ...(entry.version ? { version: entry.version } : {}),
        ...(includeLoginStatus ? { isLoggedIn: entry.isLoggedIn ?? null } : {}),
        ...(includeLoginStatus ? { authStatus: entry.authStatus ?? null } : {}),
    };

    return out;
}

/**
 * A guest's Session never runs on the sign-in of the computer's owner (`resolveScopedSessionCredentialRefusal`), so for
 * them it is none. An Agent whose start needs no credential of theirs stays unknown, which refuses nothing; any other
 * doesn't count as working without a sign-in for them.
 */
function withoutOwnerSignIn(entry: DetectCliEntry): DetectCliEntry {
    if (!entry.signIn) return entry;
    const { accountLabel: _owner, required, ...facts } = entry.signIn;
    const signIn = { ...facts, ...(required || (required === false && entry.observesLocalCredentials) ? { required } : {}) };
    if (signIn.status !== 'signedIn') return { ...entry, signIn };
    return { ...entry, signIn: { ...signIn, status: entry.observesLocalCredentials ? 'unknown' : 'signedOut' },
        isLoggedIn: entry.observesLocalCredentials ? null : false, authStatus: null };
}
