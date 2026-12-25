import { fileURLToPath } from 'node:url';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { db } from '@/storage/db';
import { createHostedPlainGuest } from './hostedPlainGuest.testkit';

type Failure = 401 | 500 | 'unreachable';

/** E2B's web address. Every sandbox runs its own guest; deleting one here is what a person does in the provider's console. */
export function createE2bWeb(homeId: string) {
    const sandboxes = new Map<string, { managedId: string; state: 'running' | 'paused'; guest: ReturnType<typeof createHostedPlainGuest> }>();
    const calls: string[] = [];
    const state: { failure?: Failure; acceptedKey?: string; losesCreate?: boolean; seesNothing?: boolean; failsWhileDeleting: boolean; created: number; connected?: () => void } = { failsWhileDeleting: false, created: 0 };
    const frame = (value: unknown, flags = 0) => {
        const bytes = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(5);
        header[0] = flags;
        header.writeUInt32BE(bytes.length, 1);
        return Buffer.concat([header, bytes]);
    };
    const request: typeof fetch = async (url, init) => {
        const { origin, pathname, hostname } = new URL(String(url));
        calls.push(`${init?.method ?? 'GET'} ${pathname}`);
        if (origin === 'https://api.e2b.app') {
            if (state.failure === 'unreachable') throw new TypeError('fetch failed');
            if (state.failure) return new Response(null, { status: state.failure });
            if (state.acceptedKey && new Headers(init?.headers).get('x-api-key') !== state.acceptedKey) return new Response(null, { status: 401 });
            // Another team's key works, and that team has none of these computers.
            if (state.seesNothing) return pathname === '/v2/sandboxes' ? Response.json([]) : new Response(null, { status: 404 });
            if (state.failsWhileDeleting && await db.managedMachine.count({ where: { desired: 'delete' } })) return new Response(null, { status: 500 });
            const template = /^\/templates\/(?:aliases\/)?(happier-base-[\w-]+)$/.exec(pathname)?.[1];
            // The copy of the base image in each size exists already.
            if (template) return Response.json({ templateID: template, buildID: 'build-1', public: false, names: [template], aliases: [template],
                builds: [{ buildID: 'build-1', status: 'ready', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] });
            if (pathname === '/v2/sandboxes' && init?.method === 'POST') {
                const sandboxID = `sandbox-${++state.created}`;
                const { metadata } = JSON.parse(new TextDecoder().decode(init.body as Uint8Array));
                sandboxes.set(sandboxID, { managedId: metadata['happier-managed-id'], state: 'running', guest: createHostedPlainGuest(homeId) });
                if (state.losesCreate) { state.losesCreate = false; return new Response(null, { status: 502 }); }
                return Response.json({ sandboxID });
            }
            if (pathname === '/v2/sandboxes') return Response.json([...sandboxes].map(([sandboxID, { managedId }]) =>
                ({ sandboxID, metadata: { 'happier-managed-id': managedId } })));
            const [, id = '', action] = /^(?:\/v2)?\/sandboxes\/([^/]+)(?:\/(\w+))?$/.exec(pathname) ?? [];
            const sandbox = sandboxes.get(id);
            if (!sandbox) return new Response(null, { status: 404 });
            if (init?.method === 'DELETE') { sandboxes.delete(id); return new Response(null, { status: 204 }); }
            if (action === 'pause') { sandbox.state = 'paused'; return new Response(null, { status: 204 }); }
            if (action === 'timeout') return new Response(null, { status: 204 });
            if (action === 'connect') {
                // Its daemon goes on where it was paused.
                const machineId = sandbox.state === 'paused' ? sandbox.guest.registration()?.machineId : undefined;
                sandbox.state = 'running';
                state.connected?.();
                if (machineId) {
                    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                    emitHostedPresetWake({ kind: 'machine', machineId });
                }
                return Response.json({ sandboxID: id, envdAccessToken: 'guest-token' });
            }
            return Response.json({ sandboxID: id, state: sandbox.state, endAt: new Date(Date.now() + 3_600_000).toISOString(),
                envdAccessToken: 'guest-token', metadata: { 'happier-managed-id': sandbox.managedId } });
        }
        if (pathname.startsWith('/v1/runtime/guest-cli/payloads/')) return new Response('archive');
        const sandbox = sandboxes.get(/sandbox-\d+/.exec(hostname)?.[0] ?? '');
        if (sandbox && pathname === '/files') return Response.json([{ path: new URL(String(url)).searchParams.get('path') }]);
        if (pathname !== '/process.Process/Start' || !sandbox) throw new Error(`Unexpected E2B request: ${String(url)}`);
        const { process: command } = JSON.parse(new TextDecoder().decode((init?.body as Uint8Array).subarray(5)));
        const shell: string = command.args.join(' ');
        // Putting Happier on a new computer: the unpacking itself has its own tests.
        const unpacking = !/uname -s; uname -m|installation-public-key|enroll-remote/.test(shell) && !/\bdaemon\b.*\b(?:re)?start\b/s.test(shell);
        const stdout = unpacking ? (shell.includes('mktemp -d') && !shell.includes('sha256') ? '/root/.happier/bootstrap-upload.one\n' : '')
            : await sandbox.guest.runE2b(command);
        return new Response(Buffer.concat([frame({ event: { start: { pid: 1 } } }),
            frame({ event: { data: { stdout: encodeBase64(new TextEncoder().encode(stdout), 'base64') } } }),
            frame({ event: { end: { exited: true, exitCode: 0 } } }), frame({}, 2)]), { status: 200 });
    };
    return { request, sandboxes, calls, state };
}

/** A Home that serves its own Happier package to new computers, as a Home running from source does. */
export function homeGuestCliEnv(): Record<string, string> {
    return { HAPPIER_DEV_GUEST_CLI_EXPORT: '1', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [
        { target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), archivePath: fileURLToPath(import.meta.url) }] }) };
}
