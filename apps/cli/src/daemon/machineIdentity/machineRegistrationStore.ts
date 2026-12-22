import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import {
    readReleasedMachineRegistrations, readStoredMachineRegistration, resolveMachineRegistrationPath,
    resolveRegisteredMachineId, type MachineRegistration, type MachineReplacementCandidate,
} from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
export {
    hasReleasedMachineRegistrationKeys, omitReleasedMachineRegistrationKeys, resolveRegisteredMachineId,
    type MachineRegistration, type MachineReplacementCandidate,
} from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { configuration } from '@/configuration';
import { isServerIdFilesystemSafe, sanitizeServerIdForFilesystem } from '@/server/serverId';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';

type CachedRegistrationEntry = Readonly<{
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
    value: MachineRegistration;
}>;

const cachedRegistrations = new Map<string, CachedRegistrationEntry>();

function sameRegistrationStat(cached: CachedRegistrationEntry, stats: BigIntStats): boolean {
    return cached.ino === stats.ino
        && cached.size === stats.size
        && cached.mtimeNs === stats.mtimeNs
        && cached.ctimeNs === stats.ctimeNs;
}

async function tryStatRegistration(path: string): Promise<BigIntStats | null> {
    try {
        return await stat(path, { bigint: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

async function readCachedStoredMachineRegistration(path: string): Promise<MachineRegistration | undefined> {
    const stats = await tryStatRegistration(path);
    if (!stats) {
        cachedRegistrations.delete(path);
        return undefined;
    }
    const cached = cachedRegistrations.get(path);
    if (cached && sameRegistrationStat(cached, stats)) {
        return cached.value;
    }
    try {
        const value = await readStoredMachineRegistration(path);
        if (value === undefined) {
            cachedRegistrations.delete(path);
            return undefined;
        }
        const finalStats = await tryStatRegistration(path) ?? stats;
        cachedRegistrations.set(path, {
            ino: finalStats.ino,
            size: finalStats.size,
            mtimeNs: finalStats.mtimeNs,
            ctimeNs: finalStats.ctimeNs,
            value,
        });
        return value;
    } catch (error) {
        cachedRegistrations.delete(path);
        throw error;
    }
}

export function activeMachineRegistrationServerId(): string {
    return sanitizeServerIdForFilesystem(configuration.activeServerId, 'cloud');
}

function getRegistrationPath(serverId: string): string {
    return resolveMachineRegistrationPath(configuration.serversDir, serverId);
}

async function updateRegistrationFile(
    path: string,
    updater: (current: MachineRegistration, stored: boolean) => MachineRegistration | Promise<MachineRegistration>,
    readReleased: () => Promise<MachineRegistration | undefined>,
): Promise<MachineRegistration> {
    return withJsonOwnerFileLock({ lockPath: `${path}.lock`, timeoutMs: 5000, staleAfterMs: 10000,
        errorCode: 'machine_registration_lock_timeout' }, async () => {
        const stored = await readStoredMachineRegistration(path);
        const current = stored ?? await readReleased() ?? {};
        const next = { ...await updater(current, stored !== undefined) };
        for (const key of Object.keys(next) as Array<keyof MachineRegistration>) {
            if (next[key] === undefined) delete next[key];
        }
        if (!stored || !isDeepStrictEqual(stored, next)) {
            writeJsonAtomicSync(path, next);
            const finalStats = await tryStatRegistration(path);
            if (finalStats) {
                cachedRegistrations.set(path, {
                    ino: finalStats.ino,
                    size: finalStats.size,
                    mtimeNs: finalStats.mtimeNs,
                    ctimeNs: finalStats.ctimeNs,
                    value: next,
                });
            } else {
                cachedRegistrations.delete(path);
            }
        }
        return next;
    });
}

export async function ensureReleasedMachineRegistrationsImported(): Promise<void> {
    const released = await readReleasedMachineRegistrations(configuration.settingsFile);
    for (const [serverId, registration] of released) {
        const path = getRegistrationPath(serverId);
        if (await readCachedStoredMachineRegistration(path)) continue;
        await updateRegistrationFile(path, current => current, async () => registration);
    }
}

export async function readMachineRegistration(serverId = activeMachineRegistrationServerId()): Promise<MachineRegistration> {
    const path = getRegistrationPath(serverId);
    const stored = await readCachedStoredMachineRegistration(path);
    if (stored) return stored;
    const released = (await readReleasedMachineRegistrations(configuration.settingsFile)).get(serverId);
    if (!released) return {};
    return updateRegistrationFile(path, current => current, async () => released);
}

/** The private first-claim input is tied to the active registration and exact admitted Run. */
export async function readInstalledRestrictedRunGrant(input: Readonly<{
    serverId: string;
    homeId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    runId: string;
    automationRunId: string;
}>) {
    const registration = await readMachineRegistration(input.serverId);
    if (!registration.confirmedByServer || registration.machineId !== input.machineId || registration.accountId !== input.accountId) return null;
    if (registration.restrictedRunGrant === undefined) return null;
    const { ManagedRestrictedRunDeliveryV1Schema } = await import('@happier-dev/protocol/machines/enrollmentV1');
    const parsed = ManagedRestrictedRunDeliveryV1Schema.safeParse(registration.restrictedRunGrant);
    if (!parsed.success) return null;
    const grant = parsed.data;
    return grant.homeId === input.homeId && grant.accountId === input.accountId && grant.machineId === input.machineId
        && grant.installationId === input.installationId && grant.runId === input.runId && grant.automationRunId === input.automationRunId
        ? grant : null;
}

export function updateMachineRegistration(
    updater: (current: MachineRegistration) => MachineRegistration | Promise<MachineRegistration>,
    serverId = activeMachineRegistrationServerId(),
): Promise<MachineRegistration> {
    return updateRegistrationFile(getRegistrationPath(serverId), updater,
        async () => (await readReleasedMachineRegistrations(configuration.settingsFile)).get(serverId));
}

export async function adoptMachineRegistrationIfMissing(sourceId: string, targetId: string, adoptCredentials: () => Promise<void>): Promise<void> {
    const source = await readMachineRegistration(sourceId);
    await updateRegistrationFile(getRegistrationPath(targetId), async (current, stored) => {
        if (stored || Object.keys(current).length > 0) return current;
        await adoptCredentials();
        return source;
    },
        async () => (await readReleasedMachineRegistrations(configuration.settingsFile)).get(targetId));
}

export async function readMachineRegistrations(): Promise<ReadonlyArray<readonly [string, MachineRegistration]>> {
    const [dirs, released] = await Promise.all([
        readdir(configuration.serversDir, { withFileTypes: true }),
        readReleasedMachineRegistrations(configuration.settingsFile),
    ]);
    const serverIds = new Set([...released.keys(),
        ...dirs.filter(dir => dir.isDirectory() && isServerIdFilesystemSafe(dir.name)).map(dir => dir.name)]);
    const registrations = await Promise.all([...serverIds].map(async serverId => {
        const registration = await readStoredMachineRegistration(getRegistrationPath(serverId)) ?? released.get(serverId);
        return registration ? [serverId, registration] as const : null;
    }));
    return registrations.filter(entry => entry !== null);
}

export async function readActiveMachineId(): Promise<string | null> {
    return resolveRegisteredMachineId(await readMachineRegistration());
}

export async function readRegisteredMachineId(serverId: string, accountId: string | null): Promise<string | null> {
    return resolveRegisteredMachineId(await readMachineRegistration(serverId), accountId);
}

export async function ensureLocalMachineId(opts?: Readonly<{
    forceNew?: boolean; accountId?: string | null; initialMachineId?: string;
}>): Promise<{ machineId: string }> {
    const accountId = opts?.accountId?.trim() ?? '';
    const registration = await updateMachineRegistration(current => {
        const previousMachineId = current.machineId?.trim();
        if (!accountId) return {
            ...current, accountId: undefined, confirmedByServer: undefined, signInRefusal: undefined,
            machineId: !opts?.forceNew && previousMachineId ? previousMachineId : randomUUID(),
        };
        const previousAccount = current.accountId?.trim();
        const didAccountSwap = previousAccount && previousAccount !== accountId;
        const existingForAccount = Object.hasOwn(current.machineIdByAccountId ?? {}, accountId)
            ? current.machineIdByAccountId?.[accountId]?.trim() : undefined;
        const machineId = (!opts?.forceNew && (existingForAccount || (!didAccountSwap && previousMachineId) || opts?.initialMachineId))
            || randomUUID();
        return {
            ...current, machineId, accountId,
            machineIdByAccountId: { ...current.machineIdByAccountId, [accountId]: machineId },
            ...(previousMachineId === machineId && previousAccount === accountId ? {}
                : { confirmedByServer: undefined, signInRefusal: undefined }),
        };
    });
    if (!registration.machineId) throw new Error('Failed to ensure local Machine registration');
    return { machineId: registration.machineId };
}

export async function clearMachineId(opts?: Readonly<{
    preserveReplacementCandidate?: boolean;
    replacementAccountId?: string | null;
    replacementReason?: MachineReplacementCandidate['replacementReason'];
    now?: number;
}>): Promise<void> {
    await updateMachineRegistration(current => {
        const currentMachineId = current.machineId?.trim();
        const currentAccountId = opts?.replacementAccountId?.trim() || current.accountId?.trim();
        const replacementCandidates = opts?.preserveReplacementCandidate && currentMachineId && currentAccountId
            ? { ...current.replacementCandidates, [currentAccountId]: {
                machineId: currentMachineId, replacementReason: opts.replacementReason ?? 'reauth', createdAt: opts.now ?? Date.now(),
            } }
            : current.replacementCandidates;
        return replacementCandidates ? { replacementCandidates } : {};
    });
}
