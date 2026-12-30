import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess/catalog';
import { createDesktopHostInternals } from './desktopHttpHost';

/** What a server's own `home create` returns: its main address is that server's loopback; Iroh is what reaches it. */
export const createdSshHomeDescriptor = {
    v: 1, homeServerIdentityId: 'srv_made_over_ssh', canonicalServerUrl: 'http://127.0.0.1:43123', revision: 1,
    endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }],
} as const;

const resultData: Readonly<Record<string, unknown>> = {
    'local.ssh.discoverConfiguredHosts.v1': [],
    'remote.ssh.manageHost.v1': {
        action: 'personalHome.create',
        personalHome: {
            status: 'complete', homeServerIdentityId: createdSshHomeDescriptor.homeServerIdentityId,
            canonicalServerUrl: createdSshHomeDescriptor.canonicalServerUrl, accountCreated: true, channel: 'preview', mode: 'user',
            descriptor: createdSshHomeDescriptor,
            pairing: { kind: 'not_requested' }, invokingClientEnrollment: { kind: 'enrolled' },
        },
    },
    'relay.access.status.v1': { configured: true, providerId: 'localOnly', selection: createBuiltinRelayAccessSelection('localOnly', {}), status: { state: 'enabled', shareUrl: null, details: null } },
};
let startedTasks = 0;

/** The desktop shell's IPC with a setup program that makes a Personal Home over SSH and answers as the real one does. */
export function createPersonalHomeOverSshHost(options?: Readonly<{ appSignInFailure?: string }>) {
    const tasks = new Map<string, Readonly<{ kind: string; params: unknown }>>();
    const host = createDesktopHostInternals(({ command, args }) => {
        if (command === 'start_system_task') {
            const taskId = `task-${++startedTasks}`;
            tasks.set(taskId, JSON.parse(String(args.specJson)));
            return { taskId };
        }
        if (command === 'get_system_task_snapshot') {
            const taskId = String(args.taskId);
            const kind = tasks.get(taskId)?.kind;
            const data = resultData[kind ?? ''];
            const signedInHome = kind === 'remote.ssh.manageHost.v1' && options?.appSignInFailure
                ? {
                    ...(data as { personalHome: Record<string, unknown> }),
                    personalHome: {
                        ...(data as { personalHome: Record<string, unknown> }).personalHome,
                        appSignIn: { kind: 'failed', code: options.appSignInFailure },
                    },
                } : data;
            return { events: [], result: { protocolVersion: 1, taskId, ...(signedInHome
                ? { ok: true, data: signedInHome } : { ok: false, error: { code: 'unknown_task', message: 'No native answer in this test' } }) } };
        }
        if (command.endsWith('_read')) return null;
        throw new Error(`No native answer in this test: ${command}`);
    });
    return { internals: host.internals, setups: () => [...tasks.values()].filter(({ kind }) => kind === 'remote.ssh.manageHost.v1') };
}
