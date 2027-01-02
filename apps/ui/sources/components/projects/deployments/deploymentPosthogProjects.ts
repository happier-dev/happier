import { readConnectedAccountPurposeInventory } from '@happier-dev/cli-common/connectedAccounts';
import {
    ListConnectedReleasesResultSchema, parsePosthogLocalInstanceKey,
    POSTHOG_CONNECTED_ACCOUNT_PURPOSE, POSTHOG_CONNECTED_RELEASE_ACTION_IDS, POSTHOG_METRIC_ACTION_IDS, POSTHOG_PLUGIN_ID,
    PosthogConfigurationDirectoryResultV1Schema, SetConnectedFlagEnabledResultSchema,
    type PosthogConfigurationDirectoryInputV1,
} from '@happier-dev/plugins-posthog/connected-releases';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { DeploymentPosthogProjectSelectionV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    connectedReleaseActionFailure, type ConnectedReleaseFailure, type ConnectedReleaseTransport,
} from './versions/connectedReleaseRead';

export const deploymentPosthogService = { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_CONNECTED_ACCOUNT_PURPOSE };

async function readAccounts(lifetime: ServerAccountScopeLifetime, signal: AbortSignal) {
    const [{ captureLazyActionAccountContext }, { createUiConnectedAccountMetadataSource }] = await Promise.all([
        import('@/sync/ops/actions/actionAccountContext'),
        import('@/sync/ops/connectedAccounts/connectedAccountFormOptions'),
    ]);
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const { entries } = await readConnectedAccountPurposeInventory(createUiConnectedAccountMetadataSource(account),
            { serviceRefs: [deploymentPosthogService], signal });
        account.assertCurrent();
        return entries.filter(entry => entry.state === 'connected').map(({ account, displayName }) => ({ account, displayName }));
    } finally {
        account.dispose();
    }
}

async function invoke(lifetime: ServerAccountScopeLifetime, localId: string, input: unknown, signal: AbortSignal) {
    const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    signal.throwIfAborted();
    const { serverId, accountId } = lifetime.scope;
    const execute = createFrontDoorUiActionExecutor(undefined, { serverId, expectedAccountId: accountId });
    return execute('action.invoke', { action: { pluginId: POSTHOG_PLUGIN_ID, localId }, input }, { signal });
}

export function createDeploymentPosthogReleaseTransport(lifetime: ServerAccountScopeLifetime): ConnectedReleaseTransport {
    return {
        async accounts(signal) {
            return (await readAccounts(lifetime, signal)).map(({ account }) => account);
        },
        async list(input, signal) {
            return ListConnectedReleasesResultSchema.parse(
                await invoke(lifetime, POSTHOG_CONNECTED_RELEASE_ACTION_IDS.listConnectedReleases, input, signal));
        },
        async set(input, signal) {
            return SetConnectedFlagEnabledResultSchema.parse(
                await invoke(lifetime, POSTHOG_CONNECTED_RELEASE_ACTION_IDS.setConnectedFlagEnabled, input, signal));
        },
    };
}

type DirectoryResult<T> = Readonly<{ status: 'ready'; value: T }>
    | Readonly<{ status: 'unavailable'; failure: ConnectedReleaseFailure }>;

export type DeploymentPosthogAccountOption = Readonly<{ account: QualifiedConnectedAccountRef; displayName: string }>;
export type DeploymentPosthogProjectOption = Readonly<{
    id: string;
    name: string;
    organization: string;
    selection: DeploymentPosthogProjectSelectionV1;
}>;
type ProjectOptions = Readonly<{
    projects: readonly DeploymentPosthogProjectOption[];
    onlyProject: DeploymentPosthogProjectOption | null;
}>;

/** Call again on retry. Only the requesting Account's connected profiles are selectable. */
export async function readDeploymentPosthogAccounts(
    lifetime: ServerAccountScopeLifetime, signal: AbortSignal,
): Promise<DirectoryResult<readonly DeploymentPosthogAccountOption[]>> {
    try {
        return { status: 'ready', value: await readAccounts(lifetime, signal) };
    } catch (error) {
        signal.throwIfAborted();
        return { status: 'unavailable', failure: connectedReleaseActionFailure(error) };
    }
}

type Query = { kind: 'organizations' } | { kind: 'environments'; organizationUuid: string };

/** No directory request is made until the sheet supplies the account it selected. */
export async function readDeploymentPosthogProjects(
    lifetime: ServerAccountScopeLifetime, account: QualifiedConnectedAccountRef | null, signal: AbortSignal,
): Promise<DirectoryResult<ProjectOptions> | Readonly<{ status: 'idle' }>
    | Readonly<{ status: 'unavailable'; failure: ConnectedReleaseFailure; projects: readonly DeploymentPosthogProjectOption[] }>> {
    if (!account) return { status: 'idle' };
    const binding = { account, purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE };
    async function readPage(query: Query, next?: string) {
        const input: PosthogConfigurationDirectoryInputV1 = {
            v: 1, ...query, binding, page: next === undefined ? { kind: 'initial' } : { kind: 'continuation', next },
        };
        return PosthogConfigurationDirectoryResultV1Schema.parse(
            await invoke(lifetime, POSTHOG_METRIC_ACTION_IDS.configuration, input, signal));
    }

    const projects = new Map<string, DeploymentPosthogProjectOption>();
    const incomplete = () => ({ status: 'unavailable', failure: {
        class: 'action', code: 'connected_project_directory_incomplete', retryable: true,
    }, projects: [...projects.values()] } as const);
    let partial = false;

    try {
        let orgCursor: string | undefined;
        do {
            const orgPage = await readPage({ kind: 'organizations' }, orgCursor);
            if (orgPage.kind === 'unavailable') return { status: 'unavailable', failure: orgPage.failure };
            if (orgPage.kind !== 'organizations') return incomplete();
            partial ||= orgPage.incomplete === true;
            for (const organization of orgPage.rows) {
                const instance = parsePosthogLocalInstanceKey(organization.localInstanceKey);
                if (!instance) { partial = true; continue; }
                let teamCursor: string | undefined;
                do {
                    const page = await readPage({ kind: 'environments', organizationUuid: organization.organizationUuid }, teamCursor);
                    if (page.kind === 'unavailable') return { status: 'unavailable', failure: page.failure };
                    if (page.kind !== 'environments' || page.organizationUuid !== organization.organizationUuid) return incomplete();
                    partial ||= page.incomplete === true;
                    for (const row of page.rows) {
                        const id = String(row.teamPathId);
                        const name = row.displayName;
                        projects.set(id, { id, name, organization: organization.displayName,
                            selection: { origin: instance.origin, projectId: id, name, account } });
                    }
                    teamCursor = page.next;
                } while (teamCursor !== undefined);
            }
            orgCursor = orgPage.next;
        } while (orgCursor !== undefined);
        if (partial) return incomplete();
        const options = [...projects.values()];
        return { status: 'ready', value: { projects: options, onlyProject: options.length === 1 ? options[0]! : null } };
    } catch (error) {
        signal.throwIfAborted();
        return { status: 'unavailable', failure: connectedReleaseActionFailure(error) };
    }
}
