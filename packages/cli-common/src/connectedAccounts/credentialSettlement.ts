import { QualifiedConnectedAccountCredentialMetadataV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountCredentialErrorV4Schema, QualifiedConnectedAccountCredentialMutationV4Schema, QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountConfigurationSnapshotV4Schema, type QualifiedConnectedAccountCredentialSnapshotV4, type QualifiedConnectedAccountCredentialHealthPatchV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { parseQualifiedConnectedAccountCredentialPlaintextV1, projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedAccountAttemptSettlementRequest, ConnectedAccountAttemptSettlementResult } from './authenticationAttemptOwner.js';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { SharedSavedSecretUpdateInputV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';

type AccountMode = 'plain' | 'e2ee';
type SettlementResult = ConnectedAccountAttemptSettlementResult;
type SettledAccount = Readonly<{ account: QualifiedConnectedAccountRef; accountMode: AccountMode;
    credentialRevision: string; configurationRevision: string | null;
    completionObservation?: ConnectedAccountAttemptSettlementRequest['completionObservation'] }>;

/** `details.accountId` of its diagnostic names the account that is already there. */
export const CONNECTED_ACCOUNT_ALREADY_CONNECTED_CODE = 'connected_account_already_connected';

/** Credential CAS and lost-ack reconciliation, shared by portable and native hosts. */
export function readConnectedAccountSettlementMetadata(request: ConnectedAccountAttemptSettlementRequest) {
    return QualifiedConnectedAccountCredentialMetadataV4Schema.parse({
        ...(request.credentialKind ? { kind: request.credentialKind } : {}),
        ...(request.includesApiKey ? { includesApiKey: request.includesApiKey } : {}),
        ...(request.accessMode ? { accessMode: request.accessMode } : {}),
        ...(request.providerIdentity ? { providerIdentity: request.providerIdentity } : {}),
        ...(request.authenticationProvenance ? { authenticationProvenance: request.authenticationProvenance } : {}),
        displayName: request.displayName, scopes: request.scopes,
        ...(request.scopeSelection ? { scopeSelection: request.scopeSelection } : {}),
    });
}

export function createConnectedAccountCredentialSettlement(params: Readonly<{
    now(): number;
    resolveAccountMode(usage?: 'fresh-authority'): Promise<AccountMode>;
    seal(kind: 'credential' | 'configuration', mode: AccountMode, payload: unknown): StoredJsonContentEnvelope | Promise<StoredJsonContentEnvelope>;
    open(kind: 'credential' | 'configuration', mode: AccountMode, envelope: StoredJsonContentEnvelope): unknown | Promise<unknown>;
    parseConfigurationContent(content: unknown, revision: string): unknown;
    mutateCredential(mutation: ReturnType<typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse>, request: ConnectedAccountAttemptSettlementRequest): Promise<ReturnType<typeof QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse>>;
    mutateCredentialHealth(patch: ReturnType<typeof QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse>): Promise<void>;
    promoteCredentialSecrets?(input: Readonly<{
        accountMode: AccountMode;
        secrets: readonly Readonly<{ resourceId: string; displayName: string; kind: 'apiKey'; value: string }>[];
        credential: ReturnType<typeof QualifiedConnectedAccountCredentialMutationV4Schema.parse>;
    }>): Promise<Readonly<{ status: 'applied'; credential?: ReturnType<typeof QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse> }>
        | Readonly<{ status: 'conflict' | 'unavailable' | 'outcome_unknown' | 'invalid' }>>;
    /**
     * The existing Saved Secret update owner seals each held resource's new content
     * against its own mode and current revision; the credential write applies it.
     */
    prepareCredentialSecretRotations?(input: Readonly<{ secrets: readonly Readonly<{ resourceId: string; value: string }>[] }>):
        Promise<Readonly<{ status: 'prepared'; updates: readonly SharedSavedSecretUpdateInputV1[] }>
            | Readonly<{ status: 'conflict' }>
            | Readonly<{ status: 'unavailable' }>>;
    readCredential(account: QualifiedConnectedAccountRef): Promise<QualifiedConnectedAccountCredentialSnapshotV4 | null>;
    readConfiguration(account: QualifiedConnectedAccountRef): Promise<ReturnType<typeof QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse> | null>;
    readHttpStatus(error: unknown): number | null | undefined;
    readFailureCode(error: unknown): string | null;
    readFailureReason?(error: unknown): unknown;
    onSettled?(input: SettledAccount): Promise<void>;
    onPublicationFailure?(): void;
    onUnknown?(input: Readonly<{ account: QualifiedConnectedAccountRef; reconciliation: boolean;
        failedStage: string; recoveryStage: string; error: unknown; recoveryError: unknown }>): void;
}>): Readonly<{
    settle(request: ConnectedAccountAttemptSettlementRequest): Promise<SettlementResult>;
    reconcile(request: ConnectedAccountAttemptSettlementRequest): Promise<SettlementResult>;
    recoverHealth(intent: ConnectedAccountAttemptSettlementRequest['intent'],
        basis: Pick<SettledAccount, 'account' | 'credentialRevision' | 'configurationRevision'>): Promise<void>;
}> {
    const recoverHealth = async (intent: ConnectedAccountAttemptSettlementRequest['intent'],
        input: Pick<SettledAccount, 'account' | 'credentialRevision' | 'configurationRevision'>) => {
        if (intent === 'reconnect') {
            // Credential CAS retains prior health. Only a verified reconnect
            // settles its new revision as recovered before reporting success.
            // The time tells its readers that whatever was refused before it concerned the earlier credential.
            await params.mutateCredentialHealth({ ref: input.account, expectedCredentialRevision: input.credentialRevision,
                expectedConfigurationRevision: input.configurationRevision,
                health: { v: 1, status: 'connected', reconnectRequired: false, lastRefreshSuccessAt: params.now() } });
        }
    };
    const publish = async (input: SettledAccount, request: ConnectedAccountAttemptSettlementRequest): Promise<SettlementResult> => {
        await recoverHealth(request.intent, input);
        try { await params.onSettled?.({ ...input,
            ...(request.completionObservation ? { completionObservation: request.completionObservation } : {}),
        }); } catch { params.onPublicationFailure?.(); }
        return { status: 'connected', account: input.account };
    };
    const settle = async (request: ConnectedAccountAttemptSettlementRequest, reconciliation: boolean): Promise<SettlementResult> => {
        const account = { service: request.service, accountId: request.accountId };
        const metadata = readConnectedAccountSettlementMetadata(request);
        let stagedConfiguration: unknown;
        if (request.stagedAccountConfigurationContent !== undefined) {
            if (request.intent !== 'connect' || request.expectedCredentialRevision !== null
                || request.expectedCredentialConfigurationRevision !== null) {
                return { status: 'unavailable', code: 'connected_account_settlement_configuration_invalid' };
            }
            try { stagedConfiguration = params.parseConfigurationContent(request.stagedAccountConfigurationContent, request.expectedConfigurationRevision); }
            catch { return { status: 'unavailable', code: 'connected_account_settlement_configuration_invalid' }; }
        }
        let failedStage = 'account_mode';
        let resources = Object.entries(request.credentialSecretResources ?? {});
        const selected = Object.entries(request.credentialSecretRefs ?? {}).map(([key, selection]) => {
            const resource = parseSavedSecretRefV1(selection.ref);
            if (resource.kind !== 'shared_resource') throw new Error('connected_account_credential_secret_unavailable');
            return { key, ...selection, resourceId: resource.resourceId };
        });
        const secretKeys = new Set([...resources.map(([key]) => key), ...selected.map(secret => secret.key)]);
        let references = [...resources.map(([key, resource]) => [key, formatSharedSavedSecretRefV1(resource.resourceId)] as const),
            ...selected.map(secret => [secret.key, secret.ref] as const)];
        let expectedPayload = QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1,
            values: Object.fromEntries(Object.entries(request.stagedCredentials).filter(([key]) => !secretKeys.has(key))),
            ...(references.length ? { secretRefs: Object.fromEntries(references) } : {}),
        });
        const projectExpectedCredential = () => projectQualifiedConnectedAccountCredentialPlaintextV1({
            ref: account, authenticationModeId: request.authenticationModeId, payload: expectedPayload,
            metadata, now: params.now(),
        });
        const reconcileCommitted = async (accountMode: AccountMode): Promise<SettlementResult | null> => {
            const committed = await params.readCredential(account);
            if (!committed) return null;
            if (committed.revisionSemantics !== 'revisioned') throw new Error('connected_account_settlement_outcome_unknown');
            if (!sameQualifiedConnectedAccountRef(committed.ref, account)
                || committed.authenticationModeId !== request.authenticationModeId) {
                return { status: 'conflict', code: 'connected_account_settlement_conflict' };
            }
            if (committed.credentialRevision === request.expectedCredentialRevision) return null;
            const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account,
                authenticationModeId: committed.authenticationModeId,
                plaintext: await params.open('credential', accountMode, committed.content), metadata: committed.metadata });
            const committedMetadata = { ...committed.metadata };
            if (metadata.authenticationProvenance === undefined) delete committedMetadata.authenticationProvenance;
            // Compare both credentials through the stored format, which can fill identity from metadata.
            const expected = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account,
                authenticationModeId: request.authenticationModeId, plaintext: projectExpectedCredential(), metadata });
            if (!pluginJsonValuesEqual(payload, expected) || !pluginJsonValuesEqual(committedMetadata, metadata)
                || (stagedConfiguration === undefined && committed.configurationRevision !== request.expectedCredentialConfigurationRevision)) {
                return { status: 'conflict', code: 'connected_account_settlement_conflict' };
            }
            if (stagedConfiguration !== undefined) {
                const configuration = await params.readConfiguration(account);
                if (!configuration || configuration.credentialRevision !== committed.credentialRevision
                    || configuration.configurationRevision !== committed.configurationRevision) throw new Error('connected_account_settlement_outcome_unknown');
                let content: unknown;
                try { content = params.parseConfigurationContent(await params.open('configuration', accountMode,
                    configuration.configurationContent), configuration.configurationRevision); }
                catch { throw new Error('connected_account_settlement_outcome_unknown'); }
                if (!pluginJsonValuesEqual(content, stagedConfiguration)) throw new Error('connected_account_settlement_outcome_unknown');
            }
            failedStage = 'credential_health';
            return await publish({ account, accountMode, credentialRevision: committed.credentialRevision,
                configurationRevision: committed.configurationRevision }, request);
        };
        /** A first connect refused because this account already exists: say so and name it. Any other conflict keeps its code. */
        const writeConflict = async (code: string): Promise<SettlementResult> => {
            const exists = request.intent === 'connect' && request.expectedCredentialRevision === null
                && await params.readCredential(account).catch(() => null) !== null;
            if (!exists) return { status: 'conflict', code };
            return { status: 'conflict', code: CONNECTED_ACCOUNT_ALREADY_CONNECTED_CODE, diagnostic: {
                code: CONNECTED_ACCOUNT_ALREADY_CONNECTED_CODE, severity: 'info', details: { accountId: account.accountId },
            } };
        };
        let savedSecretResourceUpdates: readonly SharedSavedSecretUpdateInputV1[] = [];
        try {
            const accountMode = await params.resolveAccountMode('fresh-authority');
            if (reconciliation) {
                failedStage = 'committed_payload';
                const committed = await reconcileCommitted(accountMode);
                if (committed) return committed;
            }
            if (request.intent === 'reconnect' && resources.length) {
                failedStage = 'held_credential_read';
                const held = await params.readCredential(account);
                if (!held || !sameQualifiedConnectedAccountRef(held.ref, account)
                    || held.authenticationModeId !== request.authenticationModeId || held.revisionSemantics !== 'revisioned'
                    || held.credentialRevision !== request.expectedCredentialRevision
                    || held.configurationRevision !== request.expectedCredentialConfigurationRevision) {
                    return { status: 'conflict', code: 'connected_account_settlement_conflict' };
                }
                const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account,
                    authenticationModeId: held.authenticationModeId, plaintext: await params.open('credential', accountMode, held.content),
                    metadata: held.metadata });
                const rotations = resources.flatMap(([key]) => {
                    const reference = payload.secretRefs?.[key];
                    if (!reference) return [];
                    const resource = parseSavedSecretRefV1(reference);
                    if (resource.kind !== 'shared_resource') throw new Error('connected_account_credential_secret_unavailable');
                    return [{ key, resourceId: resource.resourceId, ref: reference, value: request.stagedCredentials[key]! }];
                });
                if (rotations.length) {
                    // The credential envelope cannot prove an unacknowledged resource update.
                    // Do not replay it on reconciliation; the person can deliberately retry reconnect.
                    if (reconciliation) return { status: 'unavailable',
                        code: 'connected_account_authentication_reconciliation_unavailable' };
                    if (!params.prepareCredentialSecretRotations) return { status: 'unavailable',
                        code: 'connected_account_credential_secret_rotation_unavailable' };
                    const heldRefs = new Map(rotations.map(secret => [secret.key, secret.ref]));
                    resources = resources.filter(([key]) => !heldRefs.has(key));
                    references = references.map(([key, reference]) => [key,
                        heldRefs.get(key) ?? reference] as const);
                    expectedPayload = QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ ...expectedPayload,
                        secretRefs: Object.fromEntries(references) });
                    // A credential keeps one record per key: the Home refuses an edit that
                    // also adds keys, so only a held-only edit carries its resource updates.
                    if (!resources.length) {
                        failedStage = 'credential_rotation';
                        const prepared = await params.prepareCredentialSecretRotations({ secrets: rotations.map(({ resourceId, value }) => ({ resourceId, value })) });
                        if (prepared.status === 'conflict') return { status: 'conflict', code: 'connected_account_settlement_conflict' };
                        if (prepared.status === 'unavailable') return { status: 'unavailable', code: 'connected_account_credential_secret_rotation_unavailable' };
                        savedSecretResourceUpdates = prepared.updates;
                    }
                }
            }
            failedStage = 'credential_materialization';
            const content = await params.seal('credential', accountMode, projectExpectedCredential());
            const initialConfiguration = request.expectedCredentialRevision === null && stagedConfiguration !== undefined
                ? { expectedConfigurationRevision: null, replacementContentEnvelope: await params.seal('configuration', accountMode, stagedConfiguration) } : undefined;
            failedStage = 'credential_write';
            const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse({
                ref: account, authenticationModeId: request.authenticationModeId,
                directExportContract: request.directExportContract ?? null,
                savedSecretResourceIds: [...new Set(references.map(([, reference]) => {
                    const resource = parseSavedSecretRefV1(reference);
                    if (resource.kind !== 'shared_resource') throw new Error('connected_account_credential_secret_unavailable');
                    return resource.resourceId;
                }))],
                ...(selected.length ? { savedSecretRevisions: selected.map(secret => ({ resourceId: secret.resourceId,
                    expectedRevision: secret.resourceRevision })) } : {}),
                ...(request.contributionContractVersion ? { contributionContractVersion: request.contributionContractVersion } : {}),
                content, metadata, expectedCredentialRevision: request.expectedCredentialRevision,
                ...(request.expectedCredentialRevision === null ? (initialConfiguration ? { initialConfiguration } : {})
                    : { expectedConfigurationRevision: request.expectedCredentialConfigurationRevision,
                        ...(savedSecretResourceUpdates.length ? { savedSecretResourceUpdates: [...savedSecretResourceUpdates] } : {}) }),
            });
            let acknowledgement: ReturnType<typeof QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse>;
            if (resources.length) {
                if (!params.promoteCredentialSecrets) return { status: 'unavailable', code: 'connected_account_credential_secret_promotion_unconfigured' };
                const outcome = await params.promoteCredentialSecrets({ accountMode, credential: mutation,
                    secrets: resources.map(([key, resource]) => ({ ...resource, kind: 'apiKey', value: request.stagedCredentials[key]! })) });
                if (outcome.status !== 'applied') {
                    if (outcome.status === 'conflict') return await writeConflict('connected_account_settlement_conflict');
                    if (outcome.status === 'unavailable' || outcome.status === 'invalid') {
                        const code = 'connected_account_credential_secret_promotion_refused';
                        return { status: 'unavailable', code, diagnostic: { code, severity: 'error', details: {
                            failureCause: { phase: 'connected_account.credential.secret_promotion',
                                errorClass: 'Error', errorCode: outcome.status, httpStatus: null },
                        } } };
                    }
                    throw new Error('connected_account_settlement_outcome_unknown');
                }
                if (!outcome.credential) throw new Error('connected_account_settlement_outcome_unknown');
                acknowledgement = outcome.credential;
            } else {
                acknowledgement = await params.mutateCredential(mutation, request);
            }
            failedStage = 'credential_receipt';
            if (initialConfiguration ? acknowledgement.configurationRevision === null
                : acknowledgement.configurationRevision !== request.expectedCredentialConfigurationRevision) {
                throw new Error('Qualified Connected Account settlement did not commit the exact configuration basis');
            }
            failedStage = 'credential_health';
            return await publish({ account, accountMode, credentialRevision: acknowledgement.credentialRevision,
                configurationRevision: acknowledgement.configurationRevision }, request);
        } catch (error) {
            const code = params.readFailureCode(error);
            if (code === 'revision_conflict') return { status: 'conflict', code: 'connected_account_settlement_conflict' };
            const reason = params.readFailureReason?.(error);
            const refusal = QualifiedConnectedAccountCredentialErrorV4Schema.safeParse({ error: code,
                ...(code === 'connect_credential_mutation_superseded' ? {
                    reason: reason ?? 'concurrent_mutation', credentialRevision: null, configurationRevision: null,
                } : code === 'managed_resources_review_required' ? { resources: [] } : {}),
            });
            if (refusal.success || params.readHttpStatus(error) === 409) {
                return await writeConflict(refusal.success
                    ? refusal.data.error === 'connect_credential_mutation_superseded' && reason != null
                        ? `${refusal.data.error}.${refusal.data.reason}` : refusal.data.error
                    : 'connected_account_settlement_conflict');
            }
            if (failedStage === 'committed_payload') throw error;
            if (failedStage === 'held_credential_read') {
                const code = 'connected_account_credential_persistence_unavailable';
                return { status: 'unavailable', code, diagnostic: {
                    code, severity: 'error',
                    details: { failureCause: { ...projectActionFailureCauseV1(error, 'connected_account.credential.held_credential_read') } },
                } };
            }
            if (failedStage === 'credential_health') {
                params.onUnknown?.({ account, reconciliation, failedStage, recoveryStage: 'health_update_not_replayed', error, recoveryError: error });
                throw error;
            }
            if (failedStage === 'credential_rotation') {
                params.onUnknown?.({ account, reconciliation, failedStage, recoveryStage: 'resource_update_not_replayed', error, recoveryError: error });
                throw error;
            }
            try {
                const committed = await reconcileCommitted(await params.resolveAccountMode());
                if (committed) return committed;
                throw error;
            } catch (recoveryError) {
                params.onUnknown?.({ account, reconciliation, failedStage, recoveryStage: 'committed_payload', error, recoveryError });
                throw error;
            }
        }
    };
    return Object.freeze({ settle: request => settle(request, false), reconcile: request => settle(request, true), recoverHealth });
}
