import { ProviderErrorV1Schema, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import { providerConnectionDetailRoute, providerConnectionModelsRoute, providerConnectionRouteTargetForAddress } from '@/components/settings/providers/collection/providerCollectionModel';

type RecoveryRouter = Readonly<Pick<ReturnType<typeof useRouter>, 'push'>>;

export function resolveSessionProviderRecoveryTarget(
    session: Pick<Session, 'serverId' | 'replacementContinuation'>,
    metadataMachineId?: string | null,
): MachineAdministrationTargetV1 | undefined {
    const continuation = session.replacementContinuation;
    return providerConnectionRouteTargetForAddress({
        serverId: session.serverId ?? null,
        machineId: continuation?.status === 'resume' ? continuation.machineId : metadataMachineId ?? null,
    }).machine;
}

/** A Session can review its binding without inventing a Provider error code. */
export type ProviderConnectionReviewRecovery = Readonly<{
    action: 'review_connection';
    connectionId: NonNullable<ProviderErrorV1['connectionId']>;
    machine?: MachineAdministrationTargetV1;
}>;

export type ProviderRecoveryAvailability = Readonly<{
    retry?: boolean;
    loadModel?: boolean;
    reviewAndRestart?: boolean;
    reviewConnection?: boolean;
    reviewCurrentState?: boolean;
    configureSecret?: boolean;
    enableOnMachine?: boolean;
}>;

export function providerErrorRequestsRetry(error: ProviderErrorV1): boolean {
    return error.action === 'retry';
}

export function providerRetryRecoveryForError<TCallback>(
    error: ProviderErrorV1,
    retry: TCallback,
): Readonly<{ retry?: TCallback }> {
    return providerErrorRequestsRetry(error) ? { retry } : {};
}

export function providerModelLoadRecoveryForError<TCallback>(
    error: ProviderErrorV1,
    loadModel: TCallback,
): Readonly<{ retry?: TCallback; loadModel?: TCallback }> {
    if (providerErrorRequestsRetry(error)) return { retry: loadModel };
    if (error.action === 'load_model') return { loadModel };
    return {};
}

export function canDispatchProviderRecoveryAction(
    error: ProviderErrorV1,
    availability: ProviderRecoveryAvailability,
): boolean {
    switch (error.action) {
        case 'retry':
        case 'restart_probe':
            return availability.retry === true;
        case 'load_model':
            return availability.loadModel === true;
        case 'review_and_restart':
            return availability.reviewAndRestart === true;
        case 'review_profile_migration':
            return Boolean(error.sourceProfileId);
        case 'review_current_state':
            return availability.reviewCurrentState === true
                || Boolean(error.sourceProfileId)
                || Boolean(error.connectionId);
        case 'enable_connection':
        case 'review_account_grant':
        case 'review_machine_grant':
        case 'review_credential_transport':
            return Boolean(error.connectionId);
        case 'choose_model':
        case 'review_compatibility':
            return Boolean(error.connectedAccountTarget) || Boolean(error.connectionId);
        case 'enable_on_machine':
            return availability.enableOnMachine === true || Boolean(error.connectionId);
        case 'review_connection':
            return availability.reviewConnection === true || Boolean(error.connectedAccountTarget) || Boolean(error.connectionId);
        case 'add_secret':
        case 'replace_secret':
            return availability.configureSecret === true || Boolean(error.connectionId);
        case 'choose_connection':
        case 'review_features':
        case 'restore_plugin':
        case 'reduce_provider_settings':
            return true;
    }
}

export async function dispatchProviderRecoveryAction(input: Readonly<{
    router: RecoveryRouter;
    retry?: () => void | Promise<void>;
    loadModel?: () => void | Promise<void>;
    reviewAndRestart?: () => void | Promise<void>;
    reviewConnection?: () => void | Promise<void>;
    reviewCurrentState?: () => void | Promise<void>;
    configureSecret?: () => void | Promise<void>;
    enableOnMachine?: () => void | Promise<void>;
}> & (Readonly<{ error: ProviderErrorV1; recovery?: never;
    /** The Machine that reported the error: its page opens on it. */
    machine?: MachineAdministrationTargetV1 | null;
    serverId?: string | null }>
    | Readonly<{ recovery: ProviderConnectionReviewRecovery; error?: never }>)): Promise<boolean> {
    if (input.recovery) {
        input.router.push(providerConnectionDetailRoute(input.recovery.connectionId, { machine: input.recovery.machine }) as never);
        return true;
    }
    const parsed = ProviderErrorV1Schema.safeParse(input.error);
    if (!parsed.success) return false;
    const error = parsed.data;
    if (!canDispatchProviderRecoveryAction(error, {
        retry: input.retry !== undefined,
        loadModel: input.loadModel !== undefined,
        reviewAndRestart: input.reviewAndRestart !== undefined,
        reviewConnection: input.reviewConnection !== undefined,
        reviewCurrentState: input.reviewCurrentState !== undefined,
        configureSecret: input.configureSecret !== undefined,
        enableOnMachine: input.enableOnMachine !== undefined,
    })) return false;
    const connectionTarget = { machine: input.machine ?? undefined, serverId: input.serverId ?? undefined };
    const connectionPath = error.connectionId
        ? providerConnectionDetailRoute(error.connectionId, connectionTarget)
        : null;
    const target = error.connectedAccountTarget;
    const connectionRoute = target
        ? target.kind === 'account'
            ? buildConnectedAccountSettingsRoute(target.account.service, { kind: 'account', accountId: target.account.accountId })
            : buildConnectedAccountSettingsRoute(target.service, { kind: 'group', groupId: target.groupId })
        : connectionPath;
    switch (error.action) {
        case 'retry':
        case 'restart_probe':
            if (!input.retry) return false;
            await input.retry();
            return true;
        case 'review_and_restart':
            if (!input.reviewAndRestart) return false;
            await input.reviewAndRestart();
            return true;
        case 'load_model':
            if (!input.loadModel) return false;
            await input.loadModel();
            return true;
        case 'choose_model':
        case 'review_compatibility': {
            const path = target ? connectionRoute : error.connectionId ? providerConnectionModelsRoute(error.connectionId, connectionTarget) : null;
            if (!path) return false;
            input.router.push(path as never);
            return true;
        }
        case 'review_profile_migration':
            if (!error.sourceProfileId) return false;
            input.router.push('/(app)/settings/profiles');
            return true;
        case 'review_current_state':
            if (input.reviewCurrentState) {
                await input.reviewCurrentState();
            } else if (error.sourceProfileId) {
                input.router.push('/(app)/settings/profiles');
            } else if (connectionPath) {
                input.router.push(connectionPath as never);
            } else {
                return false;
            }
            return true;
        case 'choose_connection':
        case 'review_features':
        case 'restore_plugin':
        case 'reduce_provider_settings':
            input.router.push('/(app)/settings/providers');
            return true;
        case 'enable_connection':
        case 'review_account_grant':
        case 'review_machine_grant':
        case 'review_credential_transport':
            if (!connectionPath) return false;
            input.router.push(connectionPath as never);
            return true;
        case 'enable_on_machine':
            if (input.enableOnMachine) {
                await input.enableOnMachine();
                return true;
            }
            if (!connectionPath) return false;
            input.router.push(connectionPath as never);
            return true;
        case 'review_connection': {
            if (input.reviewConnection) {
                await input.reviewConnection();
                return true;
            }
            if (!connectionRoute) return false;
            input.router.push(connectionRoute as never);
            return true;
        }
        case 'replace_secret':
        case 'add_secret':
            if (input.configureSecret) {
                await input.configureSecret();
                return true;
            }
            if (!connectionPath) return false;
            input.router.push(connectionPath as never);
            return true;
    }
}
