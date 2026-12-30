import type { Server } from 'socket.io';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, artifactKindsMayIncludeKindV1,
    readAccountIdentitiesChangeV1, readArtifactKindsChangeHintV1 } from '@happier-dev/protocol/changes';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { resolvePluginUiHostReadActionIdV1 } from '@happier-dev/protocol/plugins/ui/subscriptions';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { eventRouter } from '@/app/events/eventRouter';
import type { AccountChangeRowsDeliveryRowV1 } from '@/app/events/socketRoomEmitter';
import { readStoredProjectSourceRowChange } from '@/app/projects/sources/projectSourceRowChange';

type Root = ExternalActionExecutionAuthorizationBindingV1;
type ServiceScope = readonly Readonly<{ environmentId: string; projectSourceId: string }>[];
type Scope = readonly Readonly<{ environmentId: string; projectSourceId?: string }>[];
const peerEvent = 'happier:machine-service-watch-access:v1';
const buildLogArtifactKinds = [DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1];

export function isSharedMachineServiceWatchRoot(root: Root): boolean {
    return root.actionId === resolvePluginUiHostReadActionIdV1('machines.services.list')
        && root.accountId !== root.custodianAccountId
        && 'authentication' in root && root.authentication.kind === 'account'
        && !root.sessionActionOrigin && !root.workflowActionOrigin;
}

export function readSharedBuildLogWatchEnvironmentId(root: Root): string | undefined {
    const admission = root.deploymentReadAdmission;
    if (root.accountId !== root.custodianAccountId
        && admission?.actionId === DEPLOYMENT_LOGS_READ_ACTION_ID_V1 && admission.kind === 'build') {
        return admission.environmentId;
    }
}

function watchKey(root: Root): string {
    return JSON.stringify([root.accountId, root.machineId, root.installationId, root.requestId, root.requestEnvelopeDigest]);
}

function changesAccess(row: Pick<AccountChangeRowsDeliveryRowV1, 'kind' | 'entityId' | 'hint'>, scope: Scope | undefined): boolean {
    if (scope?.length === 0 || row.kind !== 'account') return false;
    const deployment = readDeploymentAccountChangeV1(row.hint === null ? { kind: row.kind, entityId: row.entityId } : row);
    if (deployment && !deployment.deploymentId && !deployment.activityChanged)
        return scope === undefined || scope.some(entry => entry.environmentId === deployment.environmentId);
    const source = readStoredProjectSourceRowChange(row);
    if (source?.kind === 'catalog') return scope === undefined
        || scope.some(entry => entry.projectSourceId === undefined || entry.projectSourceId === source.sourceId);
    return Boolean(readAccountIdentitiesChangeV1(row))
        || row.entityId === PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1
        || row.entityId === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1
        || row.entityId === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1;
}

/** The forwarded call owns the lifetime. The signed finite read supplies its one admitted scope. */
export function createMachineServiceWatchAccess(io: Server, clustered: boolean) {
    const active = new Map<string, { scope?: Scope; cancel: () => void }>();
    const bindHere = (key: string, scope: ServiceScope): boolean => {
        const watch = active.get(key);
        if (!watch || watch.scope !== undefined) return false;
        watch.scope = scope;
        return true;
    };
    if (clustered) io.on(peerEvent, (key: string, scope: ServiceScope, ack: (bound: boolean) => void) => ack(bindHere(key, scope)));
    return {
        open(root: Root, cancel: () => void, buildEnvironmentId?: string) {
            const key = watchKey(root);
            if (active.has(key)) return null;
            const watch: { scope?: Scope; cancel: () => void } = {
                // A build receipt names its Environment. Project catalog changes
                // can require readmission even when the binding has no Project id.
                scope: buildEnvironmentId === undefined ? undefined : [{ environmentId: buildEnvironmentId }],
                cancel: () => {
                    release();
                    cancel();
                },
            };
            const releaseMachine = eventRouter.onMachineAccessLoss(event => {
                if (event.accountId === root.accountId && event.machineId === root.machineId) watch.cancel();
            });
            const releaseChanges = eventRouter.onAccountChangeDelivery(root.accountId, delivery => {
                const body = delivery.payload.body;
                const artifactChanged = buildEnvironmentId !== undefined
                    && (delivery.rows?.some(row => row.kind === 'artifact'
                        && artifactKindsMayIncludeKindV1(readArtifactKindsChangeHintV1(row.hint), buildLogArtifactKinds))
                        ?? (Array.isArray(body.changeKinds) && body.changeKinds.includes('artifact')
                            && artifactKindsMayIncludeKindV1(body.artifactKinds, buildLogArtifactKinds)));
                const changed = artifactChanged || (delivery.rows?.some(row => changesAccess(row, watch.scope))
                    ?? (body.type === 'account-change' && Array.isArray(body.entityIds)
                        && body.entityIds.some(entityId => typeof entityId === 'string'
                            && changesAccess({ kind: 'account', entityId, hint: undefined }, watch.scope))));
                if (changed) watch.cancel();
            });
            const release = () => {
                releaseMachine();
                releaseChanges();
                if (active.get(key) === watch) active.delete(key);
            };
            active.set(key, watch);
            return release;
        },
        async bind(root: Root, scope: ServiceScope): Promise<boolean> {
            const key = watchKey(root);
            if (active.has(key)) return bindHere(key, scope);
            if (!clustered) return false;
            const replies: unknown[] = await io.serverSideEmitWithAck(peerEvent, key, scope).catch(() => []);
            return replies.some(bound => bound === true);
        },
        reconcile() {
            for (const watch of active.values()) watch.cancel();
        },
    };
}
