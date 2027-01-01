import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { db } from '@/storage/db';
import { answerPlatformProbe, createHostedPlainGuest } from './hostedPlainGuest.testkit';

type Refusal = Readonly<{ status: number; code: string }>;
type FailedSandboxState = 'error' | 'cancelled';
type Sandbox = {
    managedId: string; type: string; ttlSeconds: number; state: 'provisioning' | 'ready' | 'archiving' | 'archived' | FailedSandboxState;
    health?: 'degraded';
    guest: ReturnType<typeof createHostedPlainGuest>;
    /** What of Happier comes back after a stop: Boat ends every process and only starts the system's enabled services again. */
    enabled: { service: boolean; userServicesAtBoot: boolean };
    stoppedAt?: number;
};

/** Boat deletes the disk of a sandbox this long after its stop. https://docs.boat.dev/snapshots/stop.md */
const keepsStoppedMs = 14 * 24 * 60 * 60_000;

/** Boat's web address. A create, a stop and a start are answered before they are done, as Boat does. */
export function createBoatWeb(homeId: string, now: () => number = Date.now, createGuest = () => createHostedPlainGuest(homeId)) {
    const sandboxes = new Map<string, Sandbox>();
    const calls: string[] = [];
    const deletions = new Map<string, string>();
    const madeWith = new Map<string, string>();
    const state: { createFailure?: FailedSandboxState; refusesCreate?: Refusal; losesCreate?: 'before' | 'after'; refusesResume?: Refusal; isDown?: boolean; deferDeletion?: boolean; created: number } = { created: 0 };

    const setOnline = async (sandbox: Sandbox, active: boolean) => {
        const machineId = sandbox.guest.registration()?.machineId;
        if (!machineId) return;
        await db.machine.update({ where: { id: machineId }, data: { active, lastActiveAt: new Date() } });
        emitHostedPresetWake({ kind: 'machine', machineId });
    };
    const show = (id: string, { state, health, ttlSeconds, stoppedAt }: Sandbox) => ({ id, state, health, ttlSeconds,
        archiveAfter: state === 'ready' ? new Date(Date.now() + ttlSeconds * 1000).toISOString() : null,
        ...(state === 'archived' ? { stoppedAt: new Date(stoppedAt!).toISOString(), dataExpiredAt: null } : {}) });
    const ok = (body: object) => Response.json({ ok: true, type: 'answer', ...body });
    const refuse = ({ status, code }: Refusal) => Response.json({ ok: false, code }, { status });

    async function runCommand(sandbox: Sandbox, command: string, stdin: string): Promise<string> {
        const probe = answerPlatformProbe(command);
        if (probe !== undefined) return probe;
        if (/enable-linger/.test(command) && /add-wants\b.*multi-user\.target.*user@/s.test(command)) { sandbox.enabled.userServicesAtBoot = true; return ''; }
        if (/service\W+install\b/.test(command)) {
            sandbox.enabled.service = true;
            return await sandbox.guest.run('daemon');
        }
        if (/installation-public-key|enroll-remote|daemon\W+start\b/.test(command)) return await sandbox.guest.run(command, stdin);
        // Putting Happier on a new computer: the unpacking itself has its own tests.
        return command.includes('mktemp -d') && !command.includes('sha256') ? '/root/.happier/bootstrap-upload.one\n' : '';
    }

    const request: typeof fetch = async (url, init) => {
        const { origin, pathname, searchParams } = new URL(String(url));
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${pathname}`);
        if (pathname.startsWith('/v1/runtime/guest-cli/payloads/')) return new Response('archive');
        if (origin !== 'https://boat.dev') throw new Error(`Unexpected request: ${String(url)}`);
        if (state.isDown) return new Response(null, { status: 500 });
        const headers = new Headers(init?.headers);
        if (!headers.get('authorization')?.startsWith('Bearer key-of-')) return refuse({ status: 401, code: 'unauthorized' });
        const path = pathname.slice('/api/v1'.length);
        const body = init?.body === undefined || init.body === null ? {} : JSON.parse(await new Response(init.body).text());

        if (path === '/limits') return ok({ sandboxPlanKey: 'sandbox-plan-s' });
        if (path === '/sandboxes' && method === 'POST') {
            if (state.refusesCreate) return refuse(state.refusesCreate);
            if (state.losesCreate === 'before') { state.losesCreate = undefined; throw new TypeError('fetch failed'); }
            const key = headers.get('idempotency-key')!;
            let id = madeWith.get(key);
            if (!id) {
                // Boat IDs have eight characters and exclude 0 and 1.
                const suffix = (++state.created).toString(16).padStart(8, '0').replaceAll('0', 'g').replaceAll('1', 'h');
                id = `bx_${suffix}`;
                madeWith.set(key, id);
                sandboxes.set(id, { managedId: body.labels['happier-managed-id'], type: body.type, ttlSeconds: body.ttlSeconds,
                    state: state.createFailure ?? 'provisioning', guest: createGuest(), enabled: { service: false, userServicesAtBoot: false } });
            }
            if (state.losesCreate === 'after') { state.losesCreate = undefined; return new Response(null, { status: 502 }); }
            return ok({ sandbox: show(id, sandboxes.get(id)!) });
        }
        if (path === '/sandboxes') {
            const label = searchParams.get('label');
            return ok({ sandboxes: [...sandboxes].filter(([, { managedId }]) => !label || label === `happier-managed-id=${managedId}`)
                .map(([id, sandbox]) => show(id, sandbox)), pageInfo: { hasMore: false, nextCursor: null } });
        }
        const deletion = /^\/deletion-operations\/(\w+)$/.exec(path)?.[1];
        if (deletion) {
            const targetId = deletions.get(deletion)!;
            return ok({ operation: { id: deletion, kind: 'sandbox', targetId, status: sandboxes.has(targetId) ? 'pending' : 'completed' } });
        }

        for (const [old, { stoppedAt }] of sandboxes) if (stoppedAt !== undefined && now() >= stoppedAt + keepsStoppedMs) sandboxes.delete(old);
        const [, id = '', action] = /^\/sandboxes\/(\w+)(?:\/(\w+))?$/.exec(path) ?? [];
        const sandbox = sandboxes.get(id);
        if (!sandbox) return refuse({ status: 404, code: 'not_found' });
        if (method === 'DELETE') {
            const operation = `bdop_${String(deletions.size + 1).padStart(32, '0')}`;
            deletions.set(operation, id);
            if (!state.deferDeletion) sandboxes.delete(id);
            return ok({ operation: { id: operation, kind: 'sandbox', targetId: id, status: 'pending' } });
        }
        if (method === 'PATCH') { sandbox.ttlSeconds = body.ttlSeconds; return ok({ sandbox: show(id, sandbox) }); }
        if (action === 'commands') {
            if (sandbox.state !== 'ready') return refuse({ status: 409, code: 'sandbox_not_ready' });
            const stdout = await runCommand(sandbox, body.command, body.stdin === undefined ? '' : Buffer.from(body.stdin, 'base64').toString('utf8'));
            return Response.json({ ok: true, exitCode: 0, signal: null, stdout, stderr: '' });
        }
        if (action === 'stop') {
            sandbox.state = 'archiving';
            sandbox.stoppedAt = now();
            await setOnline(sandbox, false);
            return ok({ sandbox: show(id, sandbox) });
        }
        if (action === 'resume') {
            if (state.refusesResume) return refuse(state.refusesResume);
            sandbox.state = 'provisioning';
            sandbox.stoppedAt = undefined;
            sandbox.ttlSeconds = body.ttlSeconds;
            return ok({ sandbox: show(id, sandbox) });
        }
        const seen = show(id, sandbox);
        // The next look sees it done.
        if (sandbox.state === 'archiving') sandbox.state = 'archived';
        else if (sandbox.state === 'provisioning') {
            sandbox.state = 'ready';
            if (sandbox.enabled.service && sandbox.enabled.userServicesAtBoot) await setOnline(sandbox, true);
        }
        return ok({ sandbox: seen });
    };
    return { request, sandboxes, calls, state };
}
