import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { db } from '@/storage/db';
import { createHostedPlainGuest } from './hostedPlainGuest.testkit';

type Failure = 401 | 500 | 'unreachable';

type GuestCommandResult = Readonly<{ stdout: string; stderr: string; exitCode: number }>;
type SourceGuestDaemon = Readonly<{
    pause: () => Promise<void>;
    resume: () => Promise<void>;
    stop: () => Promise<void>;
}>;
type SourceGuest = Readonly<{
    storageRoot: string;
    caCertificatePath: string;
    onAuthWait?: () => void;
    startDaemon?: (home: string) => Promise<SourceGuestDaemon>;
}>;
const workspaceRoot = fileURLToPath(new URL('../../../../../', import.meta.url));

/** Run the real guest CLI with the fixture Home's HTTPS certificate authority. */
async function runSourceGuest(args: readonly string[], stdin: string | undefined, home: string, guest: SourceGuest, signal?: AbortSignal | null): Promise<GuestCommandResult> {
    const child = spawn(process.execPath, ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
        './apps/cli/src/index.ts', ...args], {
        cwd: workspaceRoot,
        env: {
            NODE_ENV: 'development',
            PATH: process.env.PATH,
            HOME: home,
            HAPPIER_HOME_DIR: home,
            NODE_EXTRA_CA_CERTS: guest.caCertificatePath,
            TSX_TSCONFIG_PATH: join(workspaceRoot, 'apps/cli/tsconfig.runtime.json'),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(signal ? { signal } : {}),
    });
    let stdout = '';
    let stderr = '';
    return await new Promise((resolve, reject) => {
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
        let processError: Error | undefined;
        // Abort emits an error before the guest has exited and finished writing to its Home.
        child.once('error', error => { processError = error; });
        child.once('close', code => {
            if (processError) reject(processError);
            else if (code === null) reject(new Error('Source guest exited without a status'));
            else resolve({ stdout, stderr, exitCode: code });
        });
        // Early CLI exit can end the pipe before its input is read. Keep its process status.
        child.stdin.on('error', () => {});
        child.stdin.end(stdin === undefined ? undefined : Buffer.from(stdin, 'base64'));
    });
}

/** E2B's web address. Every sandbox runs its own guest; deleting one here is what a person does in the provider's console. */
export function createE2bWeb(homeId: string, clock?: () => number) {
    const sandboxes = new Map<string, { metadata: Record<string, string>; state: 'running' | 'paused'; guest: ReturnType<typeof createHostedPlainGuest>;
        sourceGuestHome?: string; sourceMachineId?: string; sourceDaemon?: SourceGuestDaemon }>();
    const lifecycles = new Map<string, { endAt: number; autoPause: boolean; files: Map<string, string> }>();
    const calls: string[] = [];
    const state: { failure?: Failure; acceptedKey?: string; losesCreate?: boolean; seesNothing?: boolean; failsWhileDeleting: boolean; created: number; connected?: () => void; sourceGuest?: SourceGuest } = { failsWhileDeleting: false, created: 0 };
    const frame = (value: unknown, flags = 0) => {
        const bytes = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(5);
        header[0] = flags;
        header.writeUInt32BE(bytes.length, 1);
        return Buffer.concat([header, bytes]);
    };
    const request: typeof fetch = async (url, init) => {
        const { origin, pathname, hostname, searchParams } = new URL(String(url));
        const now = clock?.();
        if (now !== undefined) {
            for (const [id, lifecycle] of lifecycles) {
                const sandbox = sandboxes.get(id);
                if (sandbox?.state !== 'running' || now < lifecycle.endAt) continue;
                if (lifecycle.autoPause) sandbox.state = 'paused';
                else {
                    sandboxes.delete(id);
                    lifecycles.delete(id);
                }
            }
        }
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
                const { metadata, timeout, autoPause } = JSON.parse(new TextDecoder().decode(init.body as Uint8Array));
                sandboxes.set(sandboxID, { metadata, state: 'running', guest: createHostedPlainGuest(homeId) });
                if (now !== undefined) lifecycles.set(sandboxID, { endAt: now + timeout * 1000, autoPause, files: new Map() });
                if (state.losesCreate) { state.losesCreate = false; return new Response(null, { status: 502 }); }
                return Response.json({ sandboxID });
            }
            if (pathname === '/v2/sandboxes') return Response.json([...sandboxes].map(([sandboxID, { metadata }]) => ({ sandboxID, metadata })));
            const [, id = '', action] = /^(?:\/v2)?\/sandboxes\/([^/]+)(?:\/(\w+))?$/.exec(pathname) ?? [];
            const sandbox = sandboxes.get(id);
            if (!sandbox) return new Response(null, { status: 404 });
            if (init?.method === 'DELETE') {
                await sandbox.sourceDaemon?.stop();
                sandboxes.delete(id);
                lifecycles.delete(id);
                return new Response(null, { status: 204 });
            }
            if (action === 'pause') {
                await sandbox.sourceDaemon?.pause();
                sandbox.state = 'paused';
                return new Response(null, { status: 204 });
            }
            const lifecycle = lifecycles.get(id);
            if (now !== undefined && lifecycle && (action === 'connect' || action === 'timeout')) {
                const { timeout } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
                lifecycle.endAt = now + timeout * 1000;
            }
            if (action === 'timeout') return new Response(null, { status: 204 });
            if (action === 'connect') {
                // Its daemon goes on where it was paused.
                const wasPaused = sandbox.state === 'paused';
                const machineId = sandbox.sourceMachineId ?? sandbox.guest.registration()?.machineId;
                if (wasPaused) await sandbox.sourceDaemon?.resume();
                sandbox.state = 'running';
                state.connected?.();
                if (wasPaused && machineId && !sandbox.sourceDaemon) {
                    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                    emitHostedPresetWake({ kind: 'machine', machineId });
                }
                return Response.json({ sandboxID: id, envdAccessToken: 'guest-token' });
            }
            return Response.json({ sandboxID: id, state: sandbox.state,
                endAt: new Date(lifecycle?.endAt ?? Date.now() + 3_600_000).toISOString(),
                envdAccessToken: 'guest-token', metadata: sandbox.metadata });
        }
        if (pathname.startsWith('/v1/runtime/guest-cli/payloads/')) return new Response('archive');
        const sandboxId = /sandbox-\d+/.exec(hostname)?.[0] ?? '';
        const sandbox = sandboxes.get(sandboxId);
        if (pathname === '/files' && sandbox && (now === undefined || sandbox.state === 'running')) {
            const path = searchParams.get('path');
            const lifecycle = lifecycles.get(sandboxId);
            if (lifecycle && path !== null) {
                if (init?.method === 'POST') lifecycle.files.set(path, await new Response(init.body).text());
                else {
                    const contents = lifecycle.files.get(path);
                    return contents === undefined ? new Response(null, { status: 404 }) : new Response(contents);
                }
            }
            return Response.json([{ path }]);
        }
        if (clock && pathname === '/files') return new Response(null, { status: 404 });
        if (pathname !== '/process.Process/Start' || !sandbox) throw new Error(`Unexpected E2B request: ${String(url)}`);
        const { process: command } = JSON.parse(new TextDecoder().decode((init?.body as Uint8Array).subarray(5)));
        const shell: string = command.args.join(' ');
        let result: GuestCommandResult;
        // E2B wraps the guest's single-quoted CLI argv inside a second shell command.
        const cliCommand = shell.replaceAll("'\\''", "'").match(/'(?:auth|machine)' '(?:prepare-hosted-managed-pairing|request|wait|enroll-remote|installation-public-key)'(?: '[^']*')*/)?.[0];
        const startsDaemon = /\bdaemon\b.*\b(?:re)?start\b/s.test(shell);
        if (state.sourceGuest && cliCommand) {
            sandbox.sourceGuestHome ??= await mkdtemp(join(state.sourceGuest.storageRoot, 'source-guest-'));
            const args = [...cliCommand.matchAll(/'([^']*)'/g)].map(([, value]) => value!);
            if (args[0] === 'auth' && args[1] === 'wait') state.sourceGuest.onAuthWait?.();
            result = await runSourceGuest(args, command.envs?.HAPPIER_E2B_STDIN_B64, sandbox.sourceGuestHome, state.sourceGuest, init?.signal);
            if (result.exitCode === 0 && args[0] === 'auth' && (args[1] === 'wait' || args[1] === 'enroll-remote')) {
                const completion = JSON.parse(result.stdout);
                if (completion.kind !== 'remote_home_enrollment_result' || typeof completion.machineId !== 'string') {
                    throw new Error('The local guest did not report a registered machine');
                }
                sandbox.sourceMachineId = completion.machineId;
            }
        } else if (state.sourceGuest && startsDaemon && sandbox.sourceMachineId && sandbox.sourceGuestHome) {
            if (state.sourceGuest.startDaemon) {
                sandbox.sourceDaemon ??= await state.sourceGuest.startDaemon(sandbox.sourceGuestHome);
            } else {
                // Registration-only tests model later daemon presence at the provider boundary.
                const machineId = sandbox.sourceMachineId;
                await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(), daemonStateVersion: 1 } });
                emitHostedPresetWake({ kind: 'machine', machineId });
            }
            result = { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        } else {
            // Putting Happier on a new computer: the unpacking itself has its own tests.
            const unpacking = !/uname -s; uname -m|installation-public-key|enroll-remote/.test(shell) && !startsDaemon;
            const stdout = unpacking ? (shell.includes('mktemp -d') && !shell.includes('sha256') ? '/root/.happier/bootstrap-upload.one\n' : '')
                : await sandbox.guest.runE2b(command);
            result = { stdout, stderr: '', exitCode: 0 };
        }
        const encode = (value: string) => encodeBase64(new TextEncoder().encode(value), 'base64');
        return new Response(Buffer.concat([frame({ event: { start: { pid: 1 } } }),
            frame({ event: { data: { stdout: encode(result.stdout), ...(result.stderr ? { stderr: encode(result.stderr) } : {}) } } }),
            frame({ event: { end: { exited: true, exitCode: result.exitCode } } }), frame({}, 2)]), { status: 200 });
    };
    return { request, sandboxes, calls, state };
}

/** A Home that serves its own Happier package to new computers, as a Home running from source does. */
export function homeGuestCliEnv(): Record<string, string> {
    return { HAPPIER_DEV_GUEST_CLI_EXPORT: '1', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [
        { target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), archivePath: fileURLToPath(import.meta.url) }] }) };
}
