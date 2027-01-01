import { BrokerConnectedAccountCredentialV1Schema, type BrokerConnectedAccountCredentialV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { QualifiedConnectedAccountCredentialMetadataV4, QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { QualifiedConnectedAccountCredentialSecretUnavailableError } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts/configurationOwner';
import { createConnectedAccountCredentialSettlement } from '@happier-dev/cli-common/connectedAccounts/credentialSettlement';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
    QualifiedConnectedAccountConfigurationPatchV4Schema, QualifiedConnectedAccountCredentialWriteV4Schema,
    type QualifiedConnectedAccountCredentialHealthPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { ConnectedServiceApiError, throwConnectedServiceApiError } from '@/sync/api/account/connectedServiceApiError';
import { getQualifiedConnectedAccountCredentialV4, getQualifiedConnectedAccountConfigurationV4, listQualifiedConnectedAccountsV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import { createUiConnectedAccountContent } from './connectedAccountContent';
import type { SharedSavedSecretReferenceSelectionV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

/** Physical app IO for the existing qualified credential CAS and settlement owner. */
export function createUiConnectedAccountCredentialPersistence(account: LazyActionAccountContext, signal?: AbortSignal) {
    const content = createUiConnectedAccountContent(account, signal);
    const request = (path: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown) =>
        withActionAccountRequestSignal(account, signal, ownedSignal => account.request(path, {
            method, signal: ownedSignal,
            headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }, { includeAuth: false, retry: 'none' }));
    const readCredential = async (ref: QualifiedConnectedAccountRef) => {
        const credential = await getQualifiedConnectedAccountCredentialV4(account.credentials, ref, {
            request: account.request, signal, requestPurpose: 'connected-accounts:persistence', retry: 'none',
        }).catch(error => {
            if (error instanceof ConnectedServiceApiError && error.status === 404 && error.code === 'connect_credential_not_found') return null;
            throw error;
        });
        if (credential === null) return null;
        if (!sameQualifiedConnectedAccountRef(credential.ref, ref)) {
            throw new ConnectedServiceApiError({ code: 'qualified_connected_accounts_inconsistent_peer' });
        }
        return credential;
    };
    const readConfiguration = async (ref: QualifiedConnectedAccountRef) => {
        return getQualifiedConnectedAccountConfigurationV4(account.credentials, ref, {
            request: account.request, signal, requestPurpose: 'connected-accounts:persistence', retry: 'none',
        }).catch(error => {
            if (error instanceof ConnectedServiceApiError && error.status === 404 && error.code === 'connect_configuration_not_found') return null;
            throw error;
        });
    };
    const parseConfigurationContent = (input: unknown, revision: string) => {
        const { revision: _revision, ...parsed } = parseConnectedAccountConfigurationRecordContent(input, revision);
        if (Object.keys(parsed.secretRefs).length) throw new Error('connected_account_configuration_invalid');
        return parsed;
    };
    const mutateCredential = async (mutation: ReturnType<typeof QualifiedConnectedAccountCredentialWriteV4Schema.parse>) => {
        const response = await request('/v4/connect/qualified/credential', 'POST', mutation);
        if (!response.ok) await throwConnectedServiceApiError(response);
        return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await response.json());
    };
    const mutateCredentialHealth = async (patch: ReturnType<typeof QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse>) => {
        const response = await request('/v4/connect/qualified/credential/health', 'PATCH', patch);
        if (!response.ok) await throwConnectedServiceApiError(response);
        QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await response.json());
    };
    const reconcileCredentialMutation = async <T>(
        ref: QualifiedConnectedAccountRef,
        apply: (record: Awaited<ReturnType<typeof readCredential>>) => Promise<T>,
    ): Promise<T> => {
        const current = await readCredential(ref);
        try {
            return await apply(current);
        } catch (error) {
            if (!(error instanceof ConnectedServiceApiError)
                || (error.code !== 'connect_credential_not_found'
                    && (error.code !== 'connect_credential_mutation_superseded' || error.reason === 'refresh_lease_lost'))) throw error;
            return await apply(await readCredential(ref));
        }
    };
    const parseBrokerCredential = (ref: QualifiedConnectedAccountRef, input: unknown, authenticationModeId: string | null) => {
        const kept = BrokerConnectedAccountCredentialV1Schema.parse(input);
        const entry = kept.signedEntry.entry;
        if ('savedSecret' in entry.ref || !sameQualifiedConnectedAccountRef(entry.ref, ref)
            || entry.authenticationModeId !== authenticationModeId || entry.accountId !== account.accountId) {
            throw new ConnectedServiceApiError({ code: 'qualified_connected_accounts_inconsistent_peer' });
        }
        return kept;
    };
    const openBrokerCredential = async (row: QualifiedConnectedAccountCredentialSnapshotV4) => {
        const opened = await content.openResult('credential', undefined, row.content);
        if (opened.status === 'unavailable') throw new QualifiedConnectedAccountCredentialSecretUnavailableError();
        return parseBrokerCredential(row.ref, opened.value, row.authenticationModeId);
    };
    const readBrokerCredentialSnapshot = async (ref: QualifiedConnectedAccountRef) => {
        const row = await readCredential(ref);
        return row?.metadata.secretLocation === 'broker' ? row : null;
    };
    const prepareBrokerCredential = async (input: Readonly<{
        ref: QualifiedConnectedAccountRef;
        kept: BrokerConnectedAccountCredentialV1;
        metadata?: QualifiedConnectedAccountCredentialMetadataV4;
    }>) => {
        const authenticationModeId = input.kept.signedEntry.entry.authenticationModeId;
        const kept = parseBrokerCredential(input.ref, input.kept, authenticationModeId);
        return {
            ref: input.ref, authenticationModeId,
            content: await content.seal('credential', undefined, kept),
            metadata: { ...input.metadata ?? { kind: 'oauth' as const, scopes: [] }, secretLocation: 'broker' as const },
        };
    };
    return {
        content, readCredential, openBrokerCredential, readBrokerCredentialSnapshot, prepareBrokerCredential,
        async readBrokerCredential(ref: QualifiedConnectedAccountRef) {
            const row = await readBrokerCredentialSnapshot(ref);
            return row ? openBrokerCredential(row) : null;
        },
        async writeBrokerCredential(input: Readonly<{
            ref: QualifiedConnectedAccountRef;
            expectedCredentialRevision: QualifiedConnectedAccountCredentialSnapshotV4['credentialRevision'];
            expectedConfigurationRevision: QualifiedConnectedAccountCredentialSnapshotV4['configurationRevision'];
            kept: BrokerConnectedAccountCredentialV1;
            metadata?: QualifiedConnectedAccountCredentialMetadataV4;
            stagedAccountConfigurationContent?: unknown;
        }>) {
            const mutation = { ...await prepareBrokerCredential(input), savedSecretResourceIds: [], directExportContract: null };
            const staged = input.stagedAccountConfigurationContent;
            let initialConfiguration;
            if (input.expectedCredentialRevision === null && staged !== undefined) {
                const { values, secretRefs } = parseConfigurationContent(staged, 'initial');
                // The submitted Broker operand already carries the configuration secrets.
                initialConfiguration = { expectedConfigurationRevision: null, replacementContentEnvelope: await content.seal(
                    'configuration', undefined, { values, secretRefs }) };
            }
            return mutateCredential(input.expectedCredentialRevision === null
                ? { ...mutation, expectedCredentialRevision: null, ...(initialConfiguration ? { initialConfiguration } : {}) }
                : { ...mutation, expectedCredentialRevision: input.expectedCredentialRevision,
                    expectedConfigurationRevision: input.expectedConfigurationRevision });
        }, readConfiguration, mutateCredential, mutateCredentialHealth, reconcileCredentialMutation,
        async readSelectedSecrets(selections: Readonly<Record<string, SharedSavedSecretReferenceSelectionV1>>, selectedSignal?: AbortSignal) {
            const { readSavedSecretReferencesInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
            const read = await readSavedSecretReferencesInContext(account, Object.values(selections).map(selection => selection.ref), selectedSignal);
            if (!read.ok) {
                if (read.failure) throw createActionExecuteFailureError(homeDomainActionFailureFromDomainFailure(
                    CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.submitManual, read.failure));
                throw new Error('connected_account_credential_secret_unavailable');
            }
            return Object.fromEntries(Object.entries(selections).map(([fieldId, selection]) => [fieldId, read.values.get(selection.ref)!.value]));
        },
        accounts: {
            async listProfiles(service: QualifiedConnectedAccountRef['service']) {
                const { accounts } = await listQualifiedConnectedAccountsV4(account.credentials, {
                    service, request: account.request, signal, requestPurpose: 'connected-accounts:persistence', retry: 'none',
                });
                return accounts;
            },
            async readExact(ref: QualifiedConnectedAccountRef) {
                const record = await readCredential(ref);
                if (!record || record.authenticationModeId === null || record.revisionSemantics !== 'revisioned') return null;
                return { account: record.ref, authenticationModeId: record.authenticationModeId,
                    credentialRevision: record.credentialRevision, configurationRevision: record.configurationRevision,
                    providerIdentity: record.metadata.providerIdentity };
            },
        },
        async replaceConfiguration(patch: ReturnType<typeof QualifiedConnectedAccountConfigurationPatchV4Schema.parse>) {
            const response = await request('/v4/connect/qualified/configuration', 'PATCH', patch);
            if (!response.ok) await throwConnectedServiceApiError(response);
            return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await response.json());
        },
        settlement: createConnectedAccountCredentialSettlement({
            now: Date.now,
            resolveAccountMode: usage => content.resolveAccountMode(usage),
            seal: content.seal,
            open: content.open,
            parseConfigurationContent,
            readCredential, readConfiguration,
            promoteCredentialSecrets: async ({ secrets, credential }) => {
                const { createSavedSecretResourcesWithConnectedAccountCredentialInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                return createSavedSecretResourcesWithConnectedAccountCredentialInContext(account, {
                    scope: { serverId: account.serverId, accountId: account.accountId }, secrets, credential,
                });
            },
            prepareCredentialSecretRotations: async ({ secrets }) => {
                const { prepareSavedSecretResourceCredentialRotationsInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                return prepareSavedSecretResourceCredentialRotationsInContext(account, secrets);
            },
            mutateCredential,
            mutateCredentialHealth,
            readHttpStatus: error => error instanceof ConnectedServiceApiError ? error.status : null,
            readFailureCode: error => error instanceof ConnectedServiceApiError ? error.code ?? null : null,
            readFailureReason: error => error instanceof ConnectedServiceApiError ? error.reason : null,
        }),
    };
}
