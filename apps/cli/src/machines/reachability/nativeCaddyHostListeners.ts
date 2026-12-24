import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import { basename } from 'node:path';
import { parseLinuxProcNetTcpListeners } from '@/daemon/local/services/inventory/platform/linux';
import { readProcessCensus } from '@/processes/census/processCensus';

/** This computer's own address on its default route, from the kernel's main table: an exit node
 * of a joined Network has a table of its own and does not count. */
export async function readNativeDefaultRouteAddress(): Promise<string | undefined> {
    const routes = (await readFile('/proc/net/route', 'utf8').catch(() => '')).split('\n').slice(1).map(line => line.split('\t'))
        .filter(route => route[1] === '00000000' && route[7] === '00000000').sort((left, right) => Number(left[6]) - Number(right[6]));
    return routes[0] && os.networkInterfaces()[routes[0][0]!]?.find(entry => !entry.internal && isIPv4(entry.address))?.address;
}

/** Unprivileged Linux cannot bind privileged ports even to test occupancy.
 * Read the kernel table for occupancy. Attribute only a confirmed conflict. */
export async function readNativeCaddyHostListeners(port?: number): Promise<readonly { address: string; port: number; name?: string }[]> {
    if (process.platform !== 'linux') return [];
    if (port !== undefined) {
        const { scanPlatformLocalServices } = await import('@/daemon/local/services/inventory/platform/scan');
        const { listeners } = await scanPlatformLocalServices({ includeProcessFacts: false });
        const selected = listeners.filter(listener => listener.port === port);
        const pids = selected.flatMap(listener => listener.pid === undefined ? [] : [listener.pid]);
        if (!pids.length) return selected;
        const census = await readProcessCensus({ freshness: 'fresh', pids, fields: ['executablePath'] });
        if (census.status !== 'ok') return selected;
        const names = new Map(census.rows.map(row => [row.pid, row.executablePath ? basename(row.executablePath) : row.name]));
        return selected.map(listener => ({ ...listener, name: listener.pid === undefined ? undefined : names.get(listener.pid) }));
    }
    // Preserve either address family's positive facts if the other is unavailable.
    const [tcp4, tcp6] = await Promise.all([readFile('/proc/net/tcp', 'utf8').catch(() => ''),
        readFile('/proc/net/tcp6', 'utf8').catch(() => '')]);
    return parseLinuxProcNetTcpListeners({ tcp4, tcp6, inodeToPid: new Map() });
}
