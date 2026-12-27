import type { MachineRecipeStepDeclarationV1, MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { machineStateRootStep } from './stateRoot.js';

/** Shared P20 prerequisites; P41 owns the container, listeners and route topology. */
export const nativeCaddyProfile = {
    id: 'caddy', revision: 1, containerName: 'happier-caddy',
    stateDirectory: '/var/lib/happier/caddy', adminDirectory: '/run/happier-caddy',
    portRequirement: { id: 'caddy-private-origin', exposure: 'privateNetwork', protocol: 'tcp',
        containerPort: 8080, hostPort: 8080 },
    publicPortRequirements: [
        { id: 'caddy-public-http', exposure: 'public', protocol: 'tcp', containerPort: 80, hostPort: 80 },
        { id: 'caddy-public-https', exposure: 'public', protocol: 'tcp', containerPort: 443, hostPort: 443 },
    ],
    initialConfig(ingress: 'private' | 'public'): string {
        const profile = nativeCaddyProfile;
        return JSON.stringify(materializeCaddyInitialConfigV1({
            adminSocket: `${profile.adminDirectory}/admin.sock`,
            originListen: [`:${profile.portRequirement.containerPort}`],
            ...(ingress === 'public' ? {
                publicListen: [`:${profile.publicPortRequirements[1].containerPort}`],
                publicHttpListen: [`:${profile.publicPortRequirements[0].containerPort}`],
            } : {}),
        }));
    },
} as const;

export type CaddyInitialConfigInput = Readonly<{
    adminSocket: string;
    originListen: readonly [string, ...string[]];
    privateServer?: string;
    publicListen?: readonly [string, ...string[]];
    publicHttpListen?: readonly [string, ...string[]];
    publicServer?: string;
}>;
export type CaddyInitialConfig = {
    admin: { listen: string; config: { persist: true } };
    apps: { http: { servers: Record<string, {
        listen: readonly string[]; automatic_https: { disable: true } | { disable_redirects: true };
        tls_connection_policies?: readonly Record<string, never>[];
        routes: { handle: { handler: 'static_response'; status_code: 404 }[]; terminal: true }[];
        errors: { routes: never[] };
    }> }; tls?: { automation: { policies: unknown[] }; certificates: { load_pem: unknown[] } } };
};

/** Initial seed and later exact effects share the public HTTP server identity. */
export function caddyPublicHttpServerId(publicServer: string): string { return `${publicServer}_http`; }

/** P20's durable seed; public listeners exist only for reviewed public bindings. */
export function materializeCaddyInitialConfigV1(input: CaddyInitialConfigInput): CaddyInitialConfig {
    if (Boolean(input.publicListen) !== Boolean(input.publicHttpListen)) throw new Error('public_listener_pair_required');
    const result: CaddyInitialConfig = {
        admin: { listen: `unix/${input.adminSocket}|0660`, config: { persist: true } },
        apps: { http: { servers: {
            [input.privateServer ?? 'happier_private']: {
                listen: input.originListen, automatic_https: { disable: true },
                routes: [{ handle: [{ handler: 'static_response', status_code: 404 }], terminal: true }],
                errors: { routes: [] },
            },
        } } },
    };
    if (input.publicListen && input.publicHttpListen) {
        const publicServer = input.publicServer ?? 'happier_public';
        result.apps.http.servers[publicServer] = {
            listen: input.publicListen, automatic_https: { disable_redirects: true }, tls_connection_policies: [{}],
            routes: [{ handle: [{ handler: 'static_response', status_code: 404 }], terminal: true }], errors: { routes: [] },
        };
        result.apps.http.servers[caddyPublicHttpServerId(publicServer)] = {
            listen: input.publicHttpListen, automatic_https: { disable: true },
            routes: [{ handle: [{ handler: 'static_response', status_code: 404 }], terminal: true }], errors: { routes: [] },
        };
        result.apps.tls = { automation: { policies: [] }, certificates: { load_pem: [] } };
    }
    return result;
}

export function resolveCaddyHostPaths(input: Readonly<{
    stateDirectory?: string; adminDirectory?: string; rootlessDaemonUsername?: string;
}>) {
    const rootless = input.rootlessDaemonUsername;
    const stateDirectory = input.stateDirectory ?? (rootless ? '/var/lib/happier/caddy-rootless' : nativeCaddyProfile.stateDirectory);
    return { stateDirectory, adminDirectory: input.adminDirectory
        ?? (rootless ? `${stateDirectory}/admin` : nativeCaddyProfile.adminDirectory) };
}

export const caddyInitialConfigStepId = 'caddy-initial-config';

type Directory = Extract<MachineRecipeStepDeclarationV1, { kind: 'directory' }>;
type File = Extract<MachineRecipeStepDeclarationV1, { kind: 'file' }>;
type LiteralContent = Extract<NonNullable<File['content']>, { kind: 'literal' }>;

/** Pure declarations consumed by cold recipes and the native setup adapter. */
export function createCaddyContainerSetupDeclarations(input: Readonly<{
    stateDirectory?: string; stateRootDirectory?: string; adminDirectory?: string;
    daemonGroup: string; rootlessDaemonUsername?: string; initialConfig: string; expectedContentDigest?: string;
}>): MachineRecipeStepV1[];
export function createCaddyContainerSetupDeclarations(input: Readonly<{
    stateDirectory?: string; stateRootDirectory?: string; adminDirectory?: string;
    daemonGroup: Directory['group']; initialConfig: LiteralContent['value']; expectedContentDigest?: string;
}>): MachineRecipeStepDeclarationV1[];
export function createCaddyContainerSetupDeclarations(input: Readonly<{
    stateDirectory?: string; stateRootDirectory?: string; adminDirectory?: string;
    daemonGroup: Directory['group']; rootlessDaemonUsername?: string; initialConfig: LiteralContent['value'];
    expectedContentDigest?: string;
}>): MachineRecipeStepV1[] | MachineRecipeStepDeclarationV1[] {
    const { stateDirectory, adminDirectory } = resolveCaddyHostPaths(input);
    const daemonGroup = input.daemonGroup;
    const rootless = input.rootlessDaemonUsername;
    const writableOwner = rootless ?? 'root';
    const writableGroup = rootless ? daemonGroup : 'root';
    const stateSteps: MachineRecipeStepDeclarationV1[] = [
        { ...machineStateRootStep, path: input.stateRootDirectory ?? machineStateRootStep.path },
        { id: 'caddy-state-directory', kind: 'directory', path: stateDirectory, owner: 'root', group: input.daemonGroup, mode: 0o750 },
        ...['data', 'config', 'logs'].map((name): MachineRecipeStepDeclarationV1 => ({
            id: `caddy-${name}-directory`, kind: 'directory', path: `${stateDirectory}/${name}`, owner: writableOwner, group: writableGroup, mode: 0o700,
        })),
        { id: 'caddy-admin-directory', kind: 'directory', path: adminDirectory, owner: writableOwner, group: daemonGroup, mode: rootless ? 0o700 : 0o750 },
        { id: caddyInitialConfigStepId, kind: 'file', path: `${stateDirectory}/initial.json`, owner: 'root', group: input.daemonGroup, mode: 0o640,
            ...(input.expectedContentDigest !== undefined ? { expectedContentDigest: input.expectedContentDigest } : {}),
            content: { kind: 'literal', value: input.initialConfig } },
    ];
    // RootlessKit copies up /run when Docker starts. A later host /run entry
    // is invisible there. The rootless admin mount lives on durable storage.
    if (rootless) return stateSteps;
    // Docker restarts the retained container after /run has been cleared. Its
    // bind source must exist before Docker starts, independently of the daemon.
    const bootRule = `d ${JSON.stringify(adminDirectory.replaceAll('%', '%%'))} 0750 root `;
    const bootContent: File['content'] = typeof daemonGroup === 'string'
        ? { kind: 'literal', value: `${bootRule}${daemonGroup} -\n` }
        : { kind: 'template', value: `${bootRule}${daemonGroup.kind === 'template' ? daemonGroup.value : '{daemonGroup}'} -\n`,
            variables: daemonGroup.kind === 'template' ? daemonGroup.variables : { daemonGroup } };
    return [...stateSteps,
        { id: 'caddy-boot-config-directory', kind: 'directory', path: '/etc/tmpfiles.d', owner: 'root', group: 'root', mode: 0o755 },
        { id: 'caddy-admin-boot-directory', kind: 'file', path: '/etc/tmpfiles.d/happier-caddy.conf', owner: 'root', group: 'root', mode: 0o644,
            content: bootContent },
    ];
}
