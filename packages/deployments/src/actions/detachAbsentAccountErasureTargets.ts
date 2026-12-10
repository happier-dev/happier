import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    AccountErasureDeploymentActionDetailsV1Schema,
    type AccountErasureDeploymentBlockerV1,
} from '@happier-dev/protocol/home/governance';
import type {
    DeploymentEnvironmentGetResultV1,
    DeploymentEnvironmentHeaderV1,
    DeploymentTargetLinkHeaderV1,
    DeploymentTargetUnlinkInputV1,
    DeploymentTargetUnlinkResultV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetRoleResultV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import type { DeploymentArtifactDocumentV1 } from '../artifacts/deploymentArtifacts.js';
import type { DeploymentTargetV1 } from '../contracts/v1.js';

type PluginTargetLinkSource = Extract<DeploymentTargetLinkHeaderV1['source'], { kind: 'plugin' }>;

/**
 * Extracts a `provider_resource` deployment cleanup blocker from an Account-erasure error.
 * Returns null for any other refusal or non-provider_resource blocker so callers preserve it unchanged.
 */
export function readAccountErasureProviderResourceBlockerV1(cause: unknown): AccountErasureDeploymentBlockerV1 | null {
    if (!cause || typeof cause !== 'object') return null;
    const code = 'errorCode' in cause && typeof cause.errorCode === 'string'
        ? cause.errorCode
        : 'code' in cause && typeof cause.code === 'string'
            ? cause.code
            : null;
    if (code !== 'account_erasure_deployment_cleanup_required') return null;
    const details = 'details' in cause ? cause.details : null;
    const parsed = AccountErasureDeploymentActionDetailsV1Schema.safeParse(details);
    if (!parsed.success || parsed.data.blocker.reason !== 'provider_resource') return null;
    return parsed.data.blocker;
}

/** Resolves the declared read-only observe Action ID for a plugin TargetLink from normalized target catalog entries. */
export function selectDeploymentTargetObserveActionIdV1(
    targets: readonly DeploymentTargetV1[],
    source: PluginTargetLinkSource,
    targetKind: string,
    role: 'runtime' | 'data',
): string | null {
    const target = targets.find(entry =>
        entry.role === role
        && entry.source.kind === 'plugin'
        && entry.source.contribution.pluginId === source.contribution.pluginId
        && entry.source.contribution.localId === source.contribution.localId
        && entry.targetKind === targetKind,
    );
    if (!target) return null;
    if (target.role === 'runtime') {
        return target.actions.observe.kind === 'plugin' ? target.actions.observe.actionId : null;
    }
    const projectsObserve = target.dataV1?.projects?.observe;
    return projectsObserve?.kind === 'plugin' ? projectsObserve.actionId : null;
}

export type DetachAbsentAccountErasureTargetsPortsV1 = Readonly<{
    assertCurrent(): void;
    readEnvironment(environmentId: string): Promise<DeploymentEnvironmentGetResultV1 | ActionExecuteFailure>;
    listEnvironments?(): Promise<Readonly<{ ok: true; items: readonly DeploymentEnvironmentHeaderV1[] }> | ActionExecuteFailure>;
    readTargetLinkContent(contentArtifactId: string): Promise<DeploymentArtifactDocumentV1 | null>;
    readObserveActionId(source: PluginTargetLinkSource, targetKind: string, role: 'runtime' | 'data'): Promise<string | null>;
    observeProviderResource(args: Readonly<{
        machineId: string;
        actionId: string;
        input: Record<string, unknown>;
    }>): Promise<Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; errorCode?: string }>>;
    unlinkTarget(input: DeploymentTargetUnlinkInputV1): Promise<DeploymentTargetUnlinkResultV1 | ActionExecuteFailure>;
}>;

/**
 * When Account erasure is refused with `provider_resource`, probes each blocking
 * plugin TargetLink via its existing read-only daemon `observe` Action using the
 * requester's own credentials. Any TargetLink whose provider confirms exact absence
 * (`providerResourceAbsent: true`, i.e. 404/empty) is detached via the existing
 * `deployments.targets.unlink({ detachKeepRunning: true })` owner. Every still-present,
 * unreachable, or errored link is left untouched so today's disposition requirement holds.
 */
export async function detachConfirmedAbsentDeploymentTargetsForAccountErasureV1(
    input: Readonly<{
        blocker: AccountErasureDeploymentBlockerV1;
        eraserAccountId: string;
        ownedMachineIds?: ReadonlySet<string>;
        createRequestKey(): string;
    }>,
    ports: DetachAbsentAccountErasureTargetsPortsV1,
): Promise<Readonly<{ detachedCount: number }>> {
    if (input.blocker.reason !== 'provider_resource') return { detachedCount: 0 };

    const environmentIds: string[] = [];
    const seenEnvironments = new Set<string>();
    const addEnvironmentId = (id: string | undefined) => {
        if (!id || seenEnvironments.has(id)) return;
        seenEnvironments.add(id);
        environmentIds.push(id);
    };
    addEnvironmentId(input.blocker.environmentId);

    if (ports.listEnvironments) {
        try {
            ports.assertCurrent();
            const listed = await ports.listEnvironments();
            if ('ok' in listed && listed.ok && 'items' in listed) {
                for (const env of listed.items) {
                    const belongsToEraser = env.id === input.blocker.environmentId
                        || env.createdByAccountId === input.eraserAccountId
                        || (typeof env.controllerMachineId === 'string' && input.ownedMachineIds?.has(env.controllerMachineId) === true);
                    if (env.deletedAtMs === undefined && belongsToEraser) addEnvironmentId(env.id);
                }
            }
        } catch {
            // Best effort: still inspect the exact blocker Environment returned by Home.
        }
    }

    ports.assertCurrent();
    const environmentDetails = await Promise.all(environmentIds.map(async environmentId => {
        try {
            return { environmentId, detail: await ports.readEnvironment(environmentId) };
        } catch {
            return { environmentId, detail: null };
        }
    }));

    let detachedCount = 0;
    for (const { environmentId, detail } of environmentDetails) {
        ports.assertCurrent();
        if (!detail || !('ok' in detail) || !detail.ok || !('environment' in detail)) continue;
        const { controllerMachineId, deletedAtMs } = detail.environment;
        if (deletedAtMs !== undefined || !controllerMachineId) continue;

        const candidates = detail.targetLinks.filter((link): link is DeploymentTargetLinkHeaderV1 & { source: PluginTargetLinkSource } =>
            link.source.kind === 'plugin'
            && link.deletedAtMs === undefined
            && link.detachedAtMs === undefined
            && (link.state === 'configured' || link.state === 'provisioned' || link.state === 'deployed')
            && (
                (environmentId === input.blocker.environmentId && link.id === input.blocker.targetLinkId)
                || detail.environment.createdByAccountId === input.eraserAccountId
                || link.createdByAccountId === input.eraserAccountId
                || (link.machineId !== undefined && input.ownedMachineIds?.has(link.machineId) === true)
            ),
        );
        if (environmentId === input.blocker.environmentId && input.blocker.targetLinkId) {
            const blockerIndex = candidates.findIndex(link => link.id === input.blocker.targetLinkId);
            if (blockerIndex > 0) {
                const [first] = candidates.splice(blockerIndex, 1);
                candidates.unshift(first!);
            }
        }
        if (candidates.length === 0) continue;

        const initialRevision = detail.environment.revision;
        const absentCandidates = await Promise.all(candidates.map(async link => {
            ports.assertCurrent();
            let doc: DeploymentArtifactDocumentV1 | null;
            try {
                doc = await ports.readTargetLinkContent(link.contentArtifactId);
            } catch {
                return null;
            }
            const opened = readDeploymentTargetLinkArtifactV1(link, doc);
            if (!opened.ok) return null;
            const { credentialPrincipal, providerIdentity, providerEnvironment, repositoryAccess, preparedNative } = opened.content;
            if (!credentialPrincipal || !providerIdentity || !providerEnvironment) return null;
            if (credentialPrincipal.kind !== 'account'
                || credentialPrincipal.target.kind !== 'account'
                || credentialPrincipal.accountId !== input.eraserAccountId) return null;

            let observeActionId: string | null;
            try {
                observeActionId = await ports.readObserveActionId(link.source, link.targetKind, link.role);
            } catch {
                return null;
            }
            if (!observeActionId) return null;

            const observeInput: Record<string, unknown> = {
                v: 1,
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: initialRevision,
                credentialRef: credentialPrincipal.target.account,
                credentialPrincipal,
                providerIdentity,
                providerEnvironment,
                ...(repositoryAccess ? { repositoryAccess } : {}),
                ...(preparedNative ? { preparedNative } : {}),
                targetLinkId: link.id,
                expectedTargetLinkRevision: link.revision,
                ...(link.role === 'runtime' ? {
                    deploymentId: link.id,
                    expectedDeploymentRevision: link.revision,
                    actionOperationId: input.createRequestKey(),
                    operation: 'teardown',
                } : {}),
            };

            let observed: Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; errorCode?: string }>;
            try {
                observed = await ports.observeProviderResource({
                    machineId: controllerMachineId,
                    actionId: observeActionId,
                    input: observeInput,
                });
            } catch {
                return null;
            }
            if (!observed.ok) return null;
            const parsed = DeploymentTargetRoleResultV1Schema.safeParse(observed.result);
            if (!parsed.success || parsed.data.state !== 'succeeded' || parsed.data.providerResourceAbsent !== true) return null;
            return link;
        }));

        let expectedRevision = initialRevision;
        for (const link of absentCandidates) {
            if (!link) continue;
            ports.assertCurrent();
            let unlinked: DeploymentTargetUnlinkResultV1 | ActionExecuteFailure;
            try {
                unlinked = await ports.unlinkTarget({
                    serverId: detail.environment.serverId,
                    environmentId: detail.environment.id,
                    expectedRevision,
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision,
                    requestKey: input.createRequestKey(),
                    detachKeepRunning: true,
                });
            } catch {
                continue;
            }
            if ('ok' in unlinked && unlinked.ok && 'revision' in unlinked) {
                detachedCount += 1;
                expectedRevision = unlinked.revision;
            }
        }
    }

    return { detachedCount };
}
