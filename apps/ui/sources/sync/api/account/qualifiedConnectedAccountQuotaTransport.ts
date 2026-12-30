import type { ServerAccountReadContext } from './serverAccountReadContext';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import {
    isTokenOnlyAuthCredentials,
    type AuthCredentials,
} from '@/auth/storage/tokenStorage';
import {
    forgetQualifiedConnectedAccountReads,
    getQualifiedConnectedAccountQuotaV4,
    getQualifiedConnectedAccountCredentialV4,
} from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import { createServerFetchForActiveServer, type ExpectedActiveServerFetchBasis } from '@/sync/http/client';
import type { ProviderAccountUsageOrganizationContext } from '@happier-dev/protocol/connect/accountUsage';
import { openQualifiedConnectedAccountQuotaResponseV4, type QualifiedConnectedAccountQuotaSnapshotV4, type QualifiedConnectedAccountQuotaResponseV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { ProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createProviderAccountUsageRecoveryReader } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readMachineAdministrationTargetObservation, readMachineAdministrationTargetPreferenceFromDevice } from '@/sync/domains/state/machineAdministrationUiState';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1, readSelectedMachineAdministrationTarget } from '@/sync/domains/machines/administration/selectionPreferences';
import { doesMachineAdministrationTargetMatchActiveAccount, resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/useTargetSelection';
import { storage } from '@/sync/domains/state/storageStore';
import { parseToken } from '@/utils/auth/parseToken';
import { fetchAccountEncryptionMode } from './apiAccountEncryptionMode';
import { createProviderAccountDaySummaryBatch, getAddressedProviderAccountUsageRecord, openAddressedProviderAccountUsageRecord, resolveActiveProviderAccountUsageStorage, resolveAddressedProviderAccountUsageStorage } from './apiProviderAccountUsage';
import { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { resolveConnectedServicePlanLabel } from '@/sync/domains/connectedServices/connectedServiceRegistry';

export type QualifiedConnectedAccountQuotaTransportContext = Readonly<{
    credentials: AuthCredentials;
    ref: QualifiedConnectedAccountRef;
    serverBasis: ExpectedActiveServerFetchBasis;
    accountRead?: ServerAccountReadContext;
    /** Null disables Machine execution. Omission uses the Administration choice for Machine-scoped refresh. */
    refreshMachineId?: string | null;
}>;

type QuotaResponse = QualifiedConnectedAccountQuotaResponseV4 | null | undefined;
type QueuedQuotaRead = Readonly<{
    ref: QualifiedConnectedAccountRef;
    settle: (result: Promise<QuotaResponse>) => void;
}>;
const quotaReadWaves = new Map<string, QueuedQuotaRead[]>();

function readQualifiedQuotaInWave(context: QualifiedConnectedAccountQuotaTransportContext): Promise<QuotaResponse> {
    const { credentials, ref, serverBasis, accountRead } = context;
    const key = accountRead?.readTransport.key ?? JSON.stringify([serverBasis.serverId, serverBasis.generation, resolveAuthCredentialsScopeKey(credentials)]);
    let wave = quotaReadWaves.get(key);
    if (!wave) {
        const queued: QueuedQuotaRead[] = [];
        wave = queued;
        quotaReadWaves.set(key, queued);
        queueMicrotask(() => {
            quotaReadWaves.delete(key);
            if (queued.length === 1) {
                queued[0]!.settle(Promise.resolve(undefined));
                return;
            }
            const requests = queued.map(({ ref }) => ({ source: { ref, bindingKind: 'account' as const }, query: { quota: { ref } } }));
            const readBatch = createProviderAccountDaySummaryBatch(requests);
            for (const [index, item] of queued.entries()) {
                item.settle(readBatch(requests[index]!.source, credentials, accountRead ? { readTransport: accountRead.readTransport } : { expectedActiveServer: serverBasis })!.quota!);
            }
        });
    }
    return new Promise(resolve => wave.push({ ref, settle: resolve }));
}

/** Public current-credential metadata is the cloud allowance's identity proof. */
export async function readQualifiedConnectedAccountQuotaCredentialContext(
    context: QualifiedConnectedAccountQuotaTransportContext,
): Promise<ProviderAccountUsageOrganizationContext> {
    const credential = await getQualifiedConnectedAccountCredentialV4(context.credentials, context.ref, {
        request: context.accountRead?.request ?? createServerFetchForActiveServer(context.serverBasis),
    });
    if (!sameQualifiedConnectedAccountRef(credential.ref, context.ref)) {
        throw Object.assign(new Error('qualified_connected_account_credential_invalid'), {
            code: 'qualified_connected_account_credential_invalid',
        });
    }
    return {
        providerAccountId: credential.metadata.providerIdentity?.accountId ?? null,
        providerOrganizationId: credential.metadata.providerIdentity?.organizationId ?? null,
    };
}

export async function readQualifiedConnectedAccountQuota(
    context: QualifiedConnectedAccountQuotaTransportContext,
    recordId?: ProviderAccountUsageRecordId,
): Promise<Readonly<{
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4 | null;
    recordId: ProviderAccountUsageRecordId | null;
    status: QualifiedConnectedAccountQuotaResponseV4['metadata']['status'];
    diagnostics?: QualifiedConnectedAccountQuotaSnapshotV4['diagnostics'];
    refreshRequestedAt?: number;
}> | null> {
    const hasContentCredential = !isTokenOnlyAuthCredentials(context.credentials);
    const readStorage = () => context.accountRead
        ? resolveAddressedProviderAccountUsageStorage(context.accountRead)
        : resolveActiveProviderAccountUsageStorage(context.credentials, context.serverBasis);
    let accountStorageRead: ReturnType<typeof readStorage> | undefined;
    if (recordId) {
        const storagePromise = hasContentCredential ? (accountStorageRead = readStorage()) : fetchAccountEncryptionMode(context.credentials, {
            usage: 'identity', request: context.accountRead?.request ?? createServerFetchForActiveServer(context.serverBasis, { credentials: context.credentials }),
        }).then(({ mode }) => mode);
        // Prevent an unhandled rejection if the addressed record falls through to the qualified route.
        void storagePromise.catch(() => undefined);
        const record = await getAddressedProviderAccountUsageRecord(context.credentials, recordId, {
            ...(context.accountRead ? { readTransport: context.accountRead.readTransport } : { expectedActiveServer: context.serverBasis }),
        });
        // Source withdrawal and storage recovery still require the original
        // qualified read, which carries the server's typed refusal.
        if (record?.sources.some(source => sameQualifiedConnectedAccountRef(source.ref, context.ref))) {
            const opened = await openAddressedProviderAccountUsageRecord(recordId, record, await storagePromise);
            const snapshot = projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({ snapshot: opened, ref: context.ref });
            return presentQualifiedQuota(snapshot, recordId, record.metadata);
        }
    }
    // The server serves and scopes the read; the opened response is checked against `ref`.
    const batched = await readQualifiedQuotaInWave(context);
    const response = batched !== undefined ? batched : await getQualifiedConnectedAccountQuotaV4(
        context.credentials,
        context.ref,
        context.accountRead ? { request: context.accountRead.request } : { expectedActiveServer: context.serverBasis },
    );
    if (!response) {
        // A connected account can have no provider usage record until its first
        // Session reports usage. Keep that absence typed at the quota owner so
        // every consumer renders "usage appears after a Session" instead of a
        // quota acquisition failure.
        return {
            snapshot: {
                v: 1,
                ref: context.ref,
                fetchedAt: 0,
                staleAfterMs: 1,
                planLabel: null,
                accountLabel: null,
                meters: [],
                state: 'not_loaded',
            },
            recordId: null,
            status: 'unavailable',
        };
    }
    const accountStorage = response.content.t === 'encrypted' && hasContentCredential
        ? await (accountStorageRead ?? readStorage()) : undefined;
    const recovery = createProviderAccountUsageRecoveryReader(accountStorage?.readPredecessorHistory);
    const opened = await recovery.open(predecessorHistory => openQualifiedConnectedAccountQuotaResponseV4({
        response, expectedRef: context.ref, material: accountStorage?.material, predecessorHistory,
        ...(accountStorage?.mode === 'e2ee' ? { requireDecryptable: true } : {}),
    })).finally(recovery.dispose);
    if (!opened) {
        throw Object.assign(
            new Error('qualified_connected_account_quota_invalid'),
            { code: 'qualified_connected_account_quota_invalid' },
        );
    }
    // V4's numeric quota projection uses zero before any provider observation.
    // Preserve the canonical `not_loaded` snapshot and its record binding: an
    // observation-only provider has answered successfully with no sample yet.
    return presentQualifiedQuota(opened, response.sourceResolution.recordId, response.metadata);
}

function presentQualifiedQuota(opened: QualifiedConnectedAccountQuotaSnapshotV4, recordId: ProviderAccountUsageRecordId,
    metadata: QualifiedConnectedAccountQuotaResponseV4['metadata']) {
    const planLabel = resolveConnectedServicePlanLabel(opened.ref.service, opened.planLabel);
    const snapshot = planLabel === opened.planLabel ? opened : { ...opened, planLabel };
    return { snapshot, recordId, status: metadata.status,
        ...(opened.diagnostics ? { diagnostics: opened.diagnostics } : {}),
        ...(metadata.refreshRequestedAt === undefined ? {} : { refreshRequestedAt: metadata.refreshRequestedAt }) };
}

export function offersQualifiedAccountQuotaRefresh(
    availability: Pick<ReturnType<typeof readPluginAccountAvailability>, 'readAccountUiProjection'> | null,
    service: QualifiedConnectedAccountRef['service'],
): boolean {
    const descriptor = availability?.readAccountUiProjection()?.connectedAccountDescriptorsById?.[
        buildQualifiedPluginContributionKey(service)]?.definition;
    return descriptor?.accountQuota === true
        && (descriptor.requiresMachineInBrowser !== true || resolveLocalServicePreviewPlatform() !== 'web');
}

export async function refreshQualifiedConnectedAccountQuota(
    context: QualifiedConnectedAccountQuotaTransportContext,
    onAccepted?: () => void,
): Promise<void> {
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const active = getActiveServerSnapshot();
    if (active.generation !== context.serverBasis.generation
        || !areServerProfileIdentifiersEquivalent(active.serverId, context.serverBasis.serverId)) {
        throw Object.assign(new Error('STALE_SERVER_GENERATION'), { code: 'STALE_SERVER_GENERATION' });
    }
    const accountId = parseToken(context.credentials.token);
    const scope = getActiveServerAccountScope();
    const availability = scope && scope.accountId === accountId ? readPluginAccountAvailability(scope) : null;
    let input: { account: QualifiedConnectedAccountRef; scope: 'account' } | { account: QualifiedConnectedAccountRef; machineId: string };
    if (typeof context.refreshMachineId !== 'string' && offersQualifiedAccountQuotaRefresh(availability, context.ref.service)) {
        input = { account: context.ref, scope: 'account' };
    } else {
        const state = storage.getState();
        const selected = readSelectedMachineAdministrationTarget(
            readMachineAdministrationTargetPreferenceFromDevice(state.settingsScope,
                MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts),
            readMachineAdministrationTargetObservation(state.settingsScope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts),
        );
        if (!selected) {
            throw Object.assign(new Error('connected_account_machine_required'), { code: 'connected_account_machine_required' });
        }
        const target = doesMachineAdministrationTargetMatchActiveAccount({
            target: selected, activeAccountServerId: context.serverBasis.serverId,
        }) ? resolveFreshMachineAdministrationExecutionTarget(selected) : null;
        if (!target || context.refreshMachineId === null
            || (context.refreshMachineId !== undefined && context.refreshMachineId !== target.machine.id)) {
            throw Object.assign(new Error('connected_account_daemon_unavailable'), { code: 'connected_account_daemon_unavailable' });
        }
        input = { account: context.ref, machineId: target.machine.id };
    }
    const result = await createDefaultActionExecutor().execute('connectedServices.quota.refresh', input, {
        surface: 'ui', authority: 'present_user', serverId: context.serverBasis.serverId, expectedAccountId: accountId,
    });
    if (!result.ok) throw createActionExecuteFailureError(result);
    if (!CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.quota.refresh'].safeParse(result.result).success) {
        throw Object.assign(new Error('connected_account_quota_refresh_unavailable'), { code: 'connected_account_quota_refresh_unavailable' });
    }
    // The accepted request marks the snapshot; the read that follows must not share one begun before it.
    onAccepted?.();
    forgetQualifiedConnectedAccountReads(context.credentials, context.serverBasis);
}
