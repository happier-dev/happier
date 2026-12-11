import * as fs from 'node:fs/promises';
import type { BufferEncodingOption, EncodingOption, PathLike } from 'node:fs';
import { afterEach, vi } from 'vitest';
import { procfsFileHandle } from '@/testkit/process/procfsFileHandle';

const actualOpen = fs.open;
const syncProcfs = vi.hoisted(() => ({ fixture: undefined as ReturnType<typeof localServiceProcfsFixture> | undefined }));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        readFileSync(path: Parameters<typeof actual.readFileSync>[0], options?: Parameters<typeof actual.readFileSync>[1]) {
            if (!syncProcfs.fixture || !isProcessFile(path)) return actual.readFileSync(path, options);
            const contents = syncProcfs.fixture.readFileSync(String(path));
            const encoding = typeof options === 'string' ? options : options?.encoding;
            const buffer = Buffer.isBuffer(contents) ? contents : Buffer.from(contents);
            return encoding ? buffer.toString(encoding) : buffer;
        },
        readlinkSync(path: PathLike, options?: EncodingOption | BufferEncodingOption) {
            if (!syncProcfs.fixture || !isProcessFile(path)) {
                return Reflect.apply(actual.readlinkSync, actual, [path, options]);
            }
            const target = syncProcfs.fixture.readlinkSync(String(path));
            const encoding = typeof options === 'string' ? options : options?.encoding;
            return encoding === 'buffer' ? Buffer.from(target) : target;
        },
    };
});

function isProcessFile(path: unknown): boolean {
    return /^\/proc\/(?:\d+\/|self\/auxv$)/u.test(String(path));
}

// Pin the genuine OS adapter before the production census singleton is imported by the test.
vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux', configurable: true } }));
afterEach(() => {
    syncProcfs.fixture = undefined;
    vi.unstubAllGlobals();
});

/** OS procfs fixture consumed by the real census, not a substitute census implementation. */
export function localServiceProcfsFixture(rows: readonly Readonly<{
    pid: number;
    ppid?: number;
    uid?: string;
    command?: readonly string[];
    cwd?: string;
    cgroup?: string;
}>[]) {
    const processes = new Map(rows.map((row) => [row.pid, row]));
    if (!processes.has(process.pid)) processes.set(process.pid, { pid: process.pid, uid: String(process.getuid?.() ?? 501) });
    const readFileSync = (path: string) => {
        if (path === '/proc/self/auxv') return Buffer.alloc(0);
        // This fixture models one thread per process, including the kernel's child discovery interface.
        const match = /^\/proc\/(\d+)\/(?:task\/\d+\/)?(\w+)$/u.exec(path);
        const row = match ? processes.get(Number(match[1])) : undefined;
        if (!row) throw Object.assign(new Error(`Absent process ${path}`), { code: 'ENOENT' });
        switch (match?.[2]) {
            case 'stat': return `${row.pid} (node) S ${row.ppid ?? 1} ${row.pid} ${row.pid} 0 -1 0 0 0 0 0 10 5 0 0 20 0 1 0 12345 4096 1`;
            case 'status': return `Name:\tnode\nUid:\t${row.uid ?? String(process.getuid?.() ?? 501)}\t0\t0\t0\n`;
            case 'cmdline': return (row.command ?? ['node']).join('\0');
            case 'environ': return '';
            case 'cgroup': return row.cgroup ?? '0::/user.slice';
            case 'children': return [...processes.values()].filter(child => child.ppid === row.pid).map(child => child.pid).join(' ');
            default: throw new Error(`Unexpected file ${path}`);
        }
    };
    const readlinkSync = (path: string) => {
        const match = /^\/proc\/(\d+)\/(cwd|exe)$/u.exec(path);
        const row = match ? processes.get(Number(match[1])) : undefined;
        if (!row) throw Object.assign(new Error(`Absent process ${path}`), { code: 'ENOENT' });
        if (match?.[2] === 'exe') return '/usr/bin/node';
        if (row.cwd) return row.cwd;
        throw new Error(`Unavailable cwd ${path}`);
    };
    return {
        readdir: async (path: string) => {
            if (path === '/proc') return [...processes.keys()].map(String);
            const tasks = /^\/proc\/(\d+)\/task$/u.exec(path);
            if (tasks) {
                if (!processes.has(Number(tasks[1]))) throw Object.assign(new Error(`Absent process ${path}`), { code: 'ENOENT' });
                return [tasks[1]!];
            }
            throw new Error(`Unexpected directory ${path}`);
        },
        readFile: async (path: string) => readFileSync(path),
        readlink: async (path: string) => readlinkSync(path),
        readFileSync,
        readlinkSync,
    };
}

/** Targeted birth checks use synchronous procfs without reading the full process table. */
export function setLocalServiceProcfsRows(rows: Parameters<typeof localServiceProcfsFixture>[0]) {
    const fixture = localServiceProcfsFixture(rows);
    syncProcfs.fixture = fixture;
    return fixture;
}

export function installLocalServiceCensusFixture(rows: Parameters<typeof localServiceProcfsFixture>[0]) {
    // These process-table fixtures model Linux; the socket adapter under test remains platform-specific.
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux', configurable: true } }));
    const fixture = setLocalServiceProcfsRows(rows);
    vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => String(path).startsWith('/proc/')
        ? procfsFileHandle(await fs.readFile(path)) : actualOpen(path, flags, mode));
    // fs has overloads for buffers and directory entries; this fixture supplies UTF-8 process files.
    vi.mocked(fs.readFile).mockImplementation((async (path: PathLike) => fixture.readFile(String(path))) as never);
    vi.mocked(fs.readdir).mockImplementation((async (path: PathLike) => fixture.readdir(String(path))) as never);
    vi.mocked(fs.readlink).mockImplementation(async (path) => fixture.readlink(String(path)));
}
