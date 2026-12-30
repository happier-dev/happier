import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { AccessProviderRouteV1, AccessProviderSelectionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';

type AccessProviderSelectionModule = typeof import('@happier-dev/protocol/plugins/contributions/accessProviderSelection');
type AccessProvidersModule = typeof import('@happier-dev/protocol/plugins/contributions/accessProviders');

let accessProviderSelectionPromise: Promise<AccessProviderSelectionModule> | undefined;
function loadAccessProviderSelection(): Promise<AccessProviderSelectionModule> {
    return (accessProviderSelectionPromise ??= import('@happier-dev/protocol/plugins/contributions/accessProviderSelection').catch(error => {
        accessProviderSelectionPromise = undefined;
        throw error;
    }));
}

let accessProvidersPromise: Promise<AccessProvidersModule> | undefined;
function loadAccessProviders(): Promise<AccessProvidersModule> {
    return (accessProvidersPromise ??= import('@happier-dev/protocol/plugins/contributions/accessProviders').catch(error => {
        accessProvidersPromise = undefined;
        throw error;
    }));
}

/** What Happier opened. A command on this computer knows the address, not which Home answers there, and names no owner. */
export type LocalRelayAccessRoute = Omit<AccessProviderRouteV1, 'ownerId'> & Partial<Pick<AccessProviderRouteV1, 'ownerId'>>;
export type LocalRelayAccessConfig = Readonly<{ selection: AccessProviderSelectionV1; route?: LocalRelayAccessRoute }>;

async function decodeLocalRelayAccessConfig(raw: string): Promise<LocalRelayAccessConfig | null> {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return null; }
    if (!isRecord(value)) return null;
    const { route, ...input } = value;
    const { AccessProviderSelectionV1Schema } = await loadAccessProviderSelection();
    const selection = AccessProviderSelectionV1Schema.safeParse(input);
    if (!selection.success) return null;
    if (route === undefined) return { selection: selection.data };
    const { AccessProviderRouteV1Schema } = await loadAccessProviders();
    if (!isRecord(route)) return null;
    const parsedRoute = AccessProviderRouteV1Schema.safeParse({ ownerId: 'unnamed', ...route });
    if (!parsedRoute.success) return null;
    const { ownerId, ...address } = parsedRoute.data;
    return { selection: selection.data, route: 'ownerId' in route ? { ownerId, ...address } : address };
}

/** The Relay install config and the signed-in Machine read the same host record. */
export async function readLocalRelayAccessConfig(homeDir: string): Promise<LocalRelayAccessConfig | null> {
    return await decodeLocalRelayAccessConfig(await readFile(join(homeDir, 'relay', 'access', 'local.json'), 'utf8').catch(() => ''));
}

/**
 * The record's text as a command reads it, on this computer or over SSH. A record this version cannot use is
 * refused: taken for "none", the public address would stay open while its record is deleted and "off" reported.
 */
export async function parseHomeRelayAccessRecord(raw: string): Promise<LocalRelayAccessConfig | null> {
    if (!raw.trim()) return null;
    const record = await decodeLocalRelayAccessConfig(raw);
    const { parseRelayAccessConfig, relayAccessProviderDescriptors } = await import('./catalog.js');
    const selection = record && parseRelayAccessConfig(record.selection, relayAccessProviderDescriptors.filter(descriptor =>
        descriptor.definition.targets.includes('homeRelay')));
    if (!selection) {
        throw Object.assign(new Error('The saved relay access setting of this computer cannot be read, so nothing was changed. Its public address may still be open. Turn that off where it was set up, then delete relay/access/local.json in the Happier folder.'),
            { code: 'relay_access_record_unreadable' });
    }
    return { ...record, selection };
}

export async function readHomeRelayAccessRecord(homeDir: string): Promise<LocalRelayAccessConfig | null> {
    return await parseHomeRelayAccessRecord(await readFile(join(homeDir, 'relay', 'access', 'local.json'), 'utf8').catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw error;
    }));
}

export async function writeLocalRelayAccessConfig(homeDir: string, config: LocalRelayAccessConfig | null): Promise<void> {
    const dir = join(homeDir, 'relay', 'access');
    const path = join(dir, 'local.json');
    if (!config) {
        await rm(path, { force: true });
        return;
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(join(dir, '.local-'));
    try {
        const draftPath = join(temporary, 'local.json');
        await writeFile(draftPath, `${JSON.stringify({ ...config.selection, ...(config.route ? { route: config.route } : {}) }, null, 2)}\n`,
            { encoding: 'utf8', mode: 0o600 });
        await rename(draftPath, path);
    } finally {
        await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    }
}
