import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import type { MachineWorkspaceRefV1, WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createProjectServiceDeclarationTargetIdV1, type ProjectServiceDeclarationRefV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { ProjectNativeRefV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { databaseDiscoveryEnvironmentNames } from '@/workspaces/projectSetup/projectDotenv';
import { readProjectManifest } from '@/workspaces/projectSetup/projectManifestFile';
import { readProjectEffectiveDefinition } from '@/workspaces/projectSetup/projectEffectiveDefinition';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readInstalledProjectAccountRowsSnapshot, readProjectAccountRows, type ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import type { ProjectEffectiveDefinitionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectDefinitionCompositionV1';
import { readProjectWorktreePortSlotsV1 } from '@happier-dev/protocol/workspaces/projectSetup/worktreePortsV1';
import { inspectProjectDefinitions, inspectProjectDefinitionFiles, NATIVE_PROJECT_DEFINITION_FILES } from '@/workspaces/projectSetup/nativeDefinitionInspection';
import { collectNativePackageDirectories, readNativePackage, resolveNativePackageManager, type NativePackageManager } from '@/workspaces/projectSetup/nativePackageScripts';
import { projectNativeSourceKey } from '@/workspaces/projectSetup/projectNativeSourceKey';
import { isWorkspacePathWithin, matchWorkspaceAssociation } from '../inventory/provenance';

export type LocalServicePackageManager = NativePackageManager;

export type LocalServiceRunTargetDiscoveryOptions = Readonly<{
    /** Decided by the feed scope; declared Services are always discovered. */
    includePackageScripts?: boolean;
    /** Passive discovery uses the daemon's explicit Account, never an active requester's fallback. Null: no Account opens it. */
    projectDefinitionAccount?: Readonly<{ account: ProjectAccountRowsInput; serverHttpBaseUrl: string; signal?: AbortSignal }> | null;
    /** Active review reuses the definition already opened under its admitted requester. */
    effectiveDefinitions?: ReadonlyMap<MachineWorkspaceRefV1, ProjectEffectiveDefinitionV1>;
}>;

export type LocalServiceRunTarget = Readonly<{
    id: string;
    cwd: string;
    packageName: string;
    packageManager: LocalServicePackageManager;
    scriptName: string;
    command: string;
    launchIntent: Readonly<{
        kind: 'packageScript';
        packageManager: LocalServicePackageManager;
        cwd: string;
        scriptName: string;
    }>;
}>;

export type LocalServiceDeclarationRunTarget = Readonly<{
    id: string;
    cwd: string;
    workspaceId: string;
    workspace: WorkspaceAddressV1;
    declaration: ProjectServiceDeclarationRefV1;
    title: string;
    databaseFindingMembers?: readonly string[];
    composeDatabaseSource?: Readonly<{
        source: Extract<ProjectNativeRefV1, { kind: 'native' }>;
        variableNames: readonly string[];
    }>;
    /** Naming evidence only; it never gives a detected process managed custody. */
    displayMatch?: Readonly<{ port?: number; command?: string }>;
    packageScript?: Readonly<{ packageName: string; packageManager: LocalServicePackageManager; scriptName: string }>;
}>;
export type LocalServiceLauncherRunTarget = LocalServiceRunTarget | LocalServiceDeclarationRunTarget;

export type LocalServiceRunTargetDiscovery<T extends LocalServiceLauncherRunTarget = LocalServiceLauncherRunTarget> = Readonly<{
    targets: readonly T[];
    /** Opted-in roots observed by the same manifest read, including roots with no Services. */
    worktreePortDefinitions: readonly Readonly<{ rootPath: string; slots: number }>[];
}>;

function declarationTarget(workspace: MachineWorkspaceRefV1, selection: ProjectServiceDeclarationRefV1['selection']): LocalServiceDeclarationRunTarget {
    const declaration = { workspaceRefId: workspace.id, selection };
    // The feed id fits its wire contract; full source identity is retained separately.
    const id = createProjectServiceDeclarationTargetIdV1(workspace, selection);
    return { id, cwd: workspace.rootPath, workspaceId: workspace.id,
        workspace: { serverId: workspace.serverId, machineId: workspace.machineId, workspaceId: workspace.id, rootPath: workspace.rootPath }, declaration,
        title: selection.kind === 'manifest' ? selection.name : selection.source.target };
}

function packageScriptSource(rootPath: string, cwd: string, scriptName: string) {
    return { kind: 'native' as const, tool: 'package_script' as const,
        file: relative(rootPath, join(cwd, 'package.json')).replaceAll('\\', '/'), target: scriptName };
}

const SERVER_SCRIPT_PRIORITY = ['dev', 'serve', 'preview', 'start'] as const;
export const PACKAGE_RUN_TARGET_LAUNCHER_ID_PREFIX = 'package:';
const RUN_TARGET_ID_MAX_LENGTH = 256 - PACKAGE_RUN_TARGET_LAUNCHER_ID_PREFIX.length;
const RUN_TARGET_ID_HASH_LENGTH = 12;

function disambiguatedRunTargetId(baseId: string, cwd: string): string {
    const suffix = `:${createHash('sha256').update(cwd).digest('hex').slice(0, RUN_TARGET_ID_HASH_LENGTH)}`;
    if (baseId.length + suffix.length <= RUN_TARGET_ID_MAX_LENGTH) {
        return `${baseId}${suffix}`;
    }
    return `${baseId.slice(0, RUN_TARGET_ID_MAX_LENGTH - suffix.length)}${suffix}`;
}

function withStableRunTargetIds(targets: readonly LocalServiceRunTarget[]): readonly LocalServiceRunTarget[] {
    return targets.map(target => ({ ...target, id: disambiguatedRunTargetId(target.id, resolve(target.cwd)) }));
}
/** The accepted checkout and script an offered target names. Whether the package still has that script is read separately. */
export function findDeclaredPackageScript<T extends MachineWorkspaceRefV1>(input: Readonly<{
    cwd: string;
    runTargetId: string;
    workspaces: readonly T[];
}>): Readonly<{ workspace: T; source: ReturnType<typeof packageScriptSource> }> | null {
    for (const workspace of input.workspaces) {
        if (!isWorkspacePathWithin(workspace.rootPath, input.cwd)) continue;
        for (const scriptName of SERVER_SCRIPT_PRIORITY) {
            const source = packageScriptSource(workspace.rootPath, input.cwd, scriptName);
            if (declarationTarget(workspace, { kind: 'native', source }).id === input.runTargetId) return { workspace, source };
        }
    }
    return null;
}

/** One look reads the setup rows of all its Projects together: from the rows the Account feed keeps current here, else in one list.
 * A requester's own rows and a single Project keep their exact read. */
async function readProjectOrganizations(account: LocalServiceRunTargetDiscoveryOptions['projectDefinitionAccount'], workspaces: readonly MachineWorkspaceRefV1[]) {
    if (!account || account.account.authorization || workspaces.length === 0) return null;
    const projects = new Set(workspaces.map(({ serverId, projectKey }) => JSON.stringify([serverId, projectKey])));
    const signal = account.signal ? { signal: account.signal } : {};
    const rows = await runWithServerHttpBaseUrl(account.serverHttpBaseUrl, async () => (await Promise.all(
        [...new Set(workspaces.map(({ serverId }) => serverId))].map(async serverId => {
            const read = { ...account.account, serverId, ...signal };
            const snapshot = await readInstalledProjectAccountRowsSnapshot(read)
                ?? (projects.size > 1 ? await readProjectAccountRows({ ...read, selection: { kinds: ['project-organization'], serverId } }) : null);
            return snapshot?.organizations.filter(({ key }) => key.serverId === serverId) ?? null;
        }))));
    if (rows.includes(null)) return null;
    return new Map(rows.flatMap(row => row ?? []).map(({ key, value }) => [JSON.stringify([key.serverId, key.projectKey]), value]));
}

/** Launcher targets address a Machine checkout; the daemon's accepted census holds only Machine refs. */
export function discoverLocalServiceRunTargets(input: Readonly<{ roots: readonly string[]; acceptedWorkspaceRefs: readonly MachineWorkspaceRefV1[] }> & LocalServiceRunTargetDiscoveryOptions): Promise<LocalServiceRunTargetDiscovery>;
export function discoverLocalServiceRunTargets(input: Readonly<{ roots: readonly string[] }> & LocalServiceRunTargetDiscoveryOptions): Promise<LocalServiceRunTargetDiscovery<LocalServiceRunTarget>>;
export async function discoverLocalServiceRunTargets(input: Readonly<{
    roots: readonly string[];
    acceptedWorkspaceRefs?: readonly MachineWorkspaceRefV1[];
}> & LocalServiceRunTargetDiscoveryOptions): Promise<LocalServiceRunTargetDiscovery> {
    // Accepted parents qualify scoped declarations, not traversal demand. A
    // selected child must not reopen its parent's sibling package trees.
    const directories = input.includePackageScripts === false ? [] : await collectNativePackageDirectories(input.roots.length > 0
        ? input.roots : (input.acceptedWorkspaceRefs ?? []).map(workspace => workspace.rootPath));
    const targetsByDirectory = await Promise.all(directories.map(async (cwd): Promise<LocalServiceRunTarget[]> => {
        const packageJson = await readNativePackage(cwd);
        if (!packageJson) {
            return [];
        }
        const { manager: packageManager } = await resolveNativePackageManager(cwd);
        const dirTargets: LocalServiceRunTarget[] = [];
        for (const scriptName of SERVER_SCRIPT_PRIORITY) {
            const command = packageJson.scripts[scriptName];
            if (!command) {
                continue;
            }
            dirTargets.push({
                id: `${packageJson.name}:${scriptName}`,
                cwd,
                packageName: packageJson.name,
                packageManager,
                scriptName,
                command,
                launchIntent: {
                    kind: 'packageScript',
                    packageManager,
                    cwd,
                    scriptName,
                },
            });
        }
        return dirTargets;
    }));
    const targets: LocalServiceRunTarget[] = targetsByDirectory.flat();

    const workspaces = (input.acceptedWorkspaceRefs ?? []).map(workspace => ({ id: workspace.id, path: workspace.rootPath }));
    // An implicit package script belongs to its nearest accepted Workspace. An
    // accepted parent must not project a second declaration for the same script.
    const packageTargets = targets.map(target => ({ target,
        workspace: matchWorkspaceAssociation({ cwd: target.cwd, workspaces }).workspace }));

    // Physical files are observed once per discovery, then projected for each
    // Workspace identity. Nothing from this operation survives the next read.
    const uniqueRoots = [...new Set((input.acceptedWorkspaceRefs ?? []).map(workspace => workspace.rootPath))];
    const rootDefinitionEntries = await Promise.all(uniqueRoots.map(async (root) => {
        const uniqueTargetCwds = [...new Set(targets.filter(target => isWorkspacePathWithin(root, target.cwd)).map(target => target.cwd))];
        const [manifest, detected, packageManagerEntries] = await Promise.all([
            readProjectManifest({ root }),
            input.includePackageScripts === false
                ? inspectProjectDefinitionFiles(root, NATIVE_PROJECT_DEFINITION_FILES
                    .filter(file => file !== 'package.json').map(file => ({ file })))
                : inspectProjectDefinitions(root, {
                    packageDirectories: directories.filter(cwd => isWorkspacePathWithin(root, cwd)),
                }),
            Promise.all(uniqueTargetCwds.map(async (cwd) => [cwd, (await resolveNativePackageManager(cwd, root)).manager] as const)),
        ]);
        return [root, { manifest, detected, packageManagers: new Map<string, LocalServicePackageManager>(packageManagerEntries) }] as const;
    }));
    const definitionsByRoot = new Map(rootDefinitionEntries);
    // A malformed checkout cannot supply declarations that Start could admit.
    const acceptedWorkspaceRefs = (input.acceptedWorkspaceRefs ?? [])
        .filter(workspace => definitionsByRoot.get(workspace.rootPath)!.manifest.document?.status !== 'invalid');
    const organizations = await readProjectOrganizations(input.projectDefinitionAccount,
        acceptedWorkspaceRefs.filter(workspace => workspace.projectKey && !input.effectiveDefinitions?.has(workspace)));
    const effectiveByWorkspace = await Promise.all(acceptedWorkspaceRefs.map(async (workspace) => {
        const { manifest } = definitionsByRoot.get(workspace.rootPath)!;
        return input.effectiveDefinitions?.get(workspace) ?? (input.projectDefinitionAccount && workspace.projectKey
            ? (await readProjectEffectiveDefinition({ root: workspace.rootPath, ...input.projectDefinitionAccount,
                project: { serverId: workspace.serverId, projectId: workspace.projectKey }, repositorySnapshot: manifest,
                ...(organizations ? { organization: organizations.get(JSON.stringify([workspace.serverId, workspace.projectKey])) ?? null } : {}) })).effectiveDefinition
            : undefined);
    }));
    const declarations: LocalServiceDeclarationRunTarget[] = [];
    const worktreePortDefinitions = new Map<string, number>();
    for (let workspaceIndex = 0; workspaceIndex < acceptedWorkspaceRefs.length; workspaceIndex += 1) {
        const workspace = acceptedWorkspaceRefs[workspaceIndex]!;
        const { manifest, detected, packageManagers } = definitionsByRoot.get(workspace.rootPath)!;
        const effective = effectiveByWorkspace[workspaceIndex];
        const effectiveManifest = effective ? effective.effectiveManifest : manifest.document?.status === 'valid' ? manifest.document.manifest : null;
        const manifestServices = effectiveManifest?.services ?? {};
        const databaseFindingMembers = databaseDiscoveryEnvironmentNames(effectiveManifest?.environmentVariables ?? []);
        const slots = readProjectWorktreePortSlotsV1(effectiveManifest);
        if (slots !== null) worktreePortDefinitions.set(workspace.rootPath, slots);
        const declaredSources = new Set(Object.values(manifestServices).flatMap(service => service.source.kind === 'command'
            ? [] : [projectNativeSourceKey(workspace.rootPath, service.source)]));
        const isDeclared = (source: Extract<ProjectServiceDeclarationRefV1['selection'], { kind: 'native' }>['source']) =>
            Object.hasOwn(manifestServices, source.target) || declaredSources.has(projectNativeSourceKey(workspace.rootPath, source));
        for (const { target } of packageTargets.filter(target => target.workspace?.id === workspace.id)) {
            const packageManager = packageManagers.get(target.cwd)!;
            const selected = declarationTarget(workspace, { kind: 'native', source: packageScriptSource(workspace.rootPath, target.cwd, target.scriptName) });
            if (selected.declaration.selection.kind === 'native' && isDeclared(selected.declaration.selection.source)) continue;
            declarations.push({ ...selected, cwd: target.cwd, title: `${target.packageName}:${target.scriptName}`,
                packageScript: { packageName: target.packageName, packageManager, scriptName: target.scriptName } });
        }
        if (effectiveManifest) {
            for (const [name, service] of Object.entries(manifestServices)) {
                declarations.push({ ...declarationTarget(workspace, { kind: 'manifest', name }), databaseFindingMembers,
                    ...(service.source.kind === 'native' && service.source.tool === 'compose'
                        ? { composeDatabaseSource: { source: service.source, variableNames: databaseFindingMembers } } : {}),
                    displayMatch: { ...(service.port !== undefined ? { port: service.port } : {}),
                        ...(service.source.kind === 'command' ? { command: service.source.command } : {}) } });
            }
        }
        for (const entry of detected.entries) {
            // One named declaration owns its native source even when renamed in project.json.
            if (entry.usage === 'service' && !isDeclared(entry.source)) {
                declarations.push({ ...declarationTarget(workspace, { kind: 'native', source: entry.source }),
                    ...(entry.source.kind === 'native' && entry.source.tool === 'compose'
                        ? { composeDatabaseSource: { source: entry.source, variableNames: databaseFindingMembers } } : {}) });
            }
        }
    }
    const unqualified = packageTargets.filter(target => !target.workspace).map(target => target.target);
    return {
        targets: [...withStableRunTargetIds(unqualified), ...declarations],
        worktreePortDefinitions: [...worktreePortDefinitions].map(([rootPath, slots]) => ({ rootPath, slots })),
    };
}
