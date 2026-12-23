import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { StoredCredentials } from '@/persistence';
import type { NativeUsageCaptureAuthority } from './nativeUsageCaptureState';
import { isCanonicalAbsoluteObservationFilePath } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';
import { normalizeWorkspaceRootPathV1, resolveWorkspacePathBasenameV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { mutateProjectAccountOrganization, readInstalledProjectAccountRowsSnapshot, readProjectAccountRows } from '@/workspaces/projectAccountRows';
import type { ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';

export type NativeUsageProjectWitness = Readonly<{ rootPath: string; label?: string }>;
export type NativeUsageProjectResolverInput = Readonly<{
    authority: NativeUsageCaptureAuthority;
    storage: DeviceLocalSecretStorage;
    serverHttpBaseUrl: string;
    readCredentials(): Promise<StoredCredentials | null>;
    /** Private Session reads must not publish into the daemon's Active Account projection. */
    sessionCustody?: ProjectAccountSessionCustody;
}>;

/** Reuses accepted checkouts read-only; native-only labels use the existing Account organization row. */
export function createNativeUsageProjectResolver(input: NativeUsageProjectResolverInput) {
    const refusal = (code: string) => Object.assign(new Error(code), { code });
    return (signal: AbortSignal) => {
        async function readWorkspaceRefs() {
            const credentials = await input.readCredentials();
            signal.throwIfAborted();
            if (!credentials || readAccountIdFromToken(credentials.token) !== input.authority.accountId) {
                throw refusal('usage_account_authority_unavailable');
            }
            const rowInput = { credentials, serverId: input.authority.serverId, signal,
                ...(input.sessionCustody ? { sessionCustody: input.sessionCustody } : {}) };
            const installedSnapshot = await readInstalledProjectAccountRowsSnapshot(rowInput);
            const snapshot = installedSnapshot ?? await readProjectAccountRows({ ...rowInput,
                selection: { kinds: ['workspace-ref'], serverId: input.authority.serverId } });
            return { rowInput, snapshot, installedSnapshot };
        }
        // A drain shares its workspace census. Each page releases its root resolutions.
        let workspaceRefs: ReturnType<typeof readWorkspaceRefs> | undefined;
        return {
            page() {
                const resolvedByRoot = new Map<string, {
                    hasLabel: boolean;
                    promise: Promise<{ projectKey: string; workspaceId?: string }>;
                }>();
                return async (project: NativeUsageProjectWitness): Promise<{ projectKey: string; workspaceId?: string }> => {
                    signal.throwIfAborted();
                    const normalizedRoot = isCanonicalAbsoluteObservationFilePath(project.rootPath)
                        ? normalizeWorkspaceRootPathV1(project.rootPath) : null;
                    if (normalizedRoot === null) throw refusal('usage_project_root_invalid');
                    const label = project.label?.trim() || resolveWorkspacePathBasenameV1(project.rootPath)?.trim() || undefined;
                    const existing = resolvedByRoot.get(normalizedRoot);
                    if (existing && (existing.hasLabel || label === undefined)) {
                        return await existing.promise;
                    }
                    const run = async (): Promise<{ projectKey: string; workspaceId?: string }> => {
                        // If an unlabeled resolution is already in flight for this root, wait
                        // for it to settle so concurrent mutations never race on the same key.
                        if (existing) {
                            const prior = await existing.promise;
                            if (prior.workspaceId !== undefined) return prior;
                        }
                        return await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
                            const { rowInput, snapshot, installedSnapshot } = await (workspaceRefs ??= readWorkspaceRefs());
                            signal.throwIfAborted();
                            const workspace = resolveWorkspaceRefV1(snapshot.workspaceRefs, {
                                serverId: input.authority.serverId, machineId: input.authority.machineId, rootPath: project.rootPath,
                            });
                            if (workspace.kind === 'resolved') {
                                return { projectKey: workspace.ref.projectKey ?? workspace.ref.id, workspaceId: workspace.ref.id };
                            }
                            if (workspace.kind !== 'missing') throw refusal(`workspace_ref_${workspace.kind}`);
                            const projectKey = input.storage.deriveOpaqueIdentity({ purpose: 'usage_accounting_identity',
                                value: JSON.stringify(['native-project', input.authority.serverId, input.authority.accountId,
                                    input.authority.machineId, normalizedRoot]) });
                            const accepted = await mutateProjectAccountOrganization({ ...rowInput, projectKey,
                                ...(installedSnapshot ? { installedSnapshot } : {}),
                                mutate: (value, mode) => ({ ...value,
                                    ...(value.label === undefined && label !== undefined && { label }),
                                    ...(mode === 'e2ee' && value.nativeUsageRootPath === undefined && { nativeUsageRootPath: project.rootPath }),
                                }) });
                            signal.throwIfAborted();
                            if (accepted.status !== 'updated') throw refusal(`usage_project_${accepted.status}`);
                            return { projectKey };
                        });
                    };
                    const promise = run();
                    const entry = { hasLabel: label !== undefined, promise };
                    resolvedByRoot.set(normalizedRoot, entry);
                    try {
                        return await promise;
                    } catch (error) {
                        if (resolvedByRoot.get(normalizedRoot) === entry) resolvedByRoot.delete(normalizedRoot);
                        throw error;
                    }
                };
            },
        };
    };
}
