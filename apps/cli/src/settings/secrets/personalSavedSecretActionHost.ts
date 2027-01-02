import { withSavedSecretOwnerKeys } from '@/api/encryption/resourceDataKey';
import { createPersonalSavedSecretActionExecuteV1, createSavedSecretVaultLinkDraftV1, resolvePersonalSavedSecretStorageV1, selectSavedSecretSourceForVerification, selectSavedSecretVaultLinkFieldsV1, type PersonalSavedSecretActionPortV1, type SavedSecretVaultQueryV1, type SavedSecretVaultTargetV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { personalSavedSecretResourceMutationActionIdV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { formatSharedSavedSecretRefV1, projectSavedSecretUsedByV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { prepareSavedSecretResourceUpdateContentV1, sealSavedSecretResourceStoredContentV1, type SavedSecretExternalSourceV1, type SavedSecretStorageRefusalV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SharedSavedSecretMutationOutputV1Schema, SharedSavedSecretDeleteOutputV1Schema, SharedSavedSecretUpdateInputV1Schema, SharedSavedSecretPromoteOutputV1AnswerSchema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { listAccountSettingsSavedSecretReferences } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { PluginSecretSourceStoreResultV1Schema, type PluginSecretSourceListResultV1, type PluginSecretSourceStoreResultV1 } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretRecipientPreparation } from './repairSavedSecretResourceEnvelopes';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchAccountProfile } from '@/api/accountProfile';
import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createAccountScopedStoredContentHistoryReader } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, CONNECTED_PRESENTATION_ROWS_ROUTE_V1, ConnectedPresentationRowReadResponseV1Schema,
    openConnectedPresentationContentV1, projectConnectedPresentationLabelsV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { humanizeConnectedServiceIdentity, resolveConnectedAccountPrimaryNameV1,
    resolveQualifiedConnectedAccountLabel } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';
import { projectManagedMachinePresetSavedSecretReferenceV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { runWithServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getRandomBytes } from '@/api/encryption';
import { logger } from '@/ui/logger';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { assertSavedSecretNativeSourceAccessForOperation, readSavedSecretCatalogForOperation, repairRetainedOwnedSavedSecretsForOperation, SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import { type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { createSavedSecretMaterializerFromSnapshotV1, type SavedSecretCatalogResourceInputV1, type SavedSecretMaterializerV1 } from './savedSecretCatalog';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { isOriginalCliActionContext } from '@/session/actions/cliActionDeps/terminalClientActions';

type SharedSavedSecretUpdateInputV1 = ReturnType<typeof SharedSavedSecretUpdateInputV1Schema.parse>;

function refusal(code: string, details?: unknown, effect?: Readonly<{ effectAttempted: false }>): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
        ...(details === undefined ? {} : { details }), ...effect });
}
/** Deletion census refusals settle before any Home mutation. */
const beforeEffect = { effectAttempted: false } as const;
type CliOwnedSavedSecretOperationParams = Readonly<{
    credentials: StoredCredentials; operationContext?: SavedSecretOperationContextV1; serverHttpBaseUrl?: string;
    isCredentialCurrent?: () => boolean | Promise<boolean>;
}>;
type OwnedSavedSecretOperation = Readonly<{
    accountId: string;
    scopeKey: string;
    assertCurrent(): Promise<void>;
    read(secretIds?: readonly string[], predecessor?: 'exclude'): Promise<readonly SavedSecretCatalogResourceInputV1[]>;
    findOwned(secretId: string, expected?: number): Promise<SavedSecretCatalogResourceInputV1>;
    materializer(): SavedSecretMaterializerV1;
}>;
function assertMutationSucceeded(result: unknown): unknown {
    const failed = ActionExecuteFailureSchema.safeParse(result);
    if (failed.success) refusal(failed.data.errorCode, failed.data.details);
    return result;
}
async function withOwnedSavedSecretOperation<T>(params: CliOwnedSavedSecretOperationParams, signal: AbortSignal | undefined,
    operation: (owner: OwnedSavedSecretOperation) => Promise<T>): Promise<T> {
    return runWithServerHttpBaseUrl(params.operationContext?.serverHttpBaseUrl ?? params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), async () => {
        const accountId = readAccountIdFromToken(params.credentials.token);
        if (!accountId) refusal('not_authenticated');
        const scopeKey = resolveAccountSettingsScopeKey(params.credentials);
        if (!params.operationContext && getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey) {
            await bootstrapAccountSettingsContext({ credentials: params.credentials, mode: 'blocking' });
        }
        const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
        const assertCurrent = async () => {
            signal?.throwIfAborted();
            if (params.operationContext ? !await params.operationContext.isCurrent()
                : getActiveAccountSettingsSnapshotLifetimeToken() !== lifetime || getActiveAccountSettingsSnapshot()?.scopeKey !== scopeKey) refusal('account_changed');
            if (params.isCredentialCurrent && !await params.isCredentialCurrent()) refusal('account_changed');
        };
        const read = async (secretIds?: readonly string[], predecessor?: 'exclude') => {
            await assertCurrent();
            const snapshot = await readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
                ...(secretIds ? { references: secretIds.map(secretId => ({ ref: formatSharedSavedSecretRefV1(secretId), required: false })) }
                    : { refreshCatalog: true }),
                predecessor, operationContext: params.operationContext, signal });
            await assertCurrent();
            return snapshot.savedSecretResources ?? [];
        };
        const findOwned = async (secretId: string, expected?: number) => {
            const resource = (await read([secretId], 'exclude')).find(resource => resource.resourceId === secretId);
            if (!resource || resource.ownerAccountId !== accountId || resource.relationship === 'recipient') refusal('not_found');
            if (expected !== undefined && resource.revision !== expected) refusal('revision_conflict');
            return resource;
        };
        const materializer = () => {
            const snapshot = params.operationContext ? params.operationContext.readSnapshot() : getActiveAccountSettingsSnapshot();
            if (!snapshot) refusal('secret_unavailable');
            return createSavedSecretMaterializerFromSnapshotV1(snapshot);
        };
        return operation({ accountId, scopeKey, assertCurrent, read, findOwned, materializer });
    });
}
export type OwnedSavedSecretUpdateForOperationInput = CliOwnedSavedSecretOperationParams & Readonly<{
    resourceId: string; expectedRevision?: number; nextName?: string; nextValue?: string; nextSource?: SavedSecretExternalSourceV1; signal?: AbortSignal;
    toMode?: 'plain' | 'e2ee'; refuseStorage?: (reason: SavedSecretStorageRefusalV1) => never;
    executeMutation?(input: SharedSavedSecretUpdateInputV1): Promise<unknown>;
}>;
type CliAccountContentStorageContext = Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>;
/** The owner-only update content for one resource, sealed against its current mode and revision but not sent. */
async function prepareOwnedSavedSecretResourceUpdate(owner: OwnedSavedSecretOperation, resource: SavedSecretCatalogResourceInputV1,
    input: OwnedSavedSecretUpdateForOperationInput,
    resolvedStorage?: CliAccountContentStorageContext): Promise<Readonly<{ update: SharedSavedSecretUpdateInputV1; convertingToE2ee: boolean }>> {
    const { accountId, assertCurrent } = owner;
    const storage = resolvedStorage ?? await resolveCliAccountContentStorageContext({ credentials: input.credentials, signal: input.signal });
    return await withSavedSecretOwnerKeys(input.credentials, async (ownerKeys, readOwnerKeysForId) => {
        const proofKeys = storage.mode === 'e2ee' ? await readOwnerKeysForId(resource.resourceId) : [];
        const prepared = prepareSavedSecretResourceUpdateContentV1({ resourceId: resource.resourceId,
            resourceMode: resource.encryptionMode, accountMode: storage.mode, storedContent: resource.storedContent,
            resourceDataKey: resource.resourceDataKey, ownerKeys: proofKeys,
            replacement: resource.displayName ? { name: resource.displayName, kind: resource.kind } : undefined,
            nextName: input.nextName, nextValue: input.nextValue, nextSource: input.nextSource,
            toMode: input.toMode, refuseStorage: input.refuseStorage });
        if (!prepared) refusal('secret_unavailable');
        const { content, mode: nextMode } = prepared;
        const convertingToE2ee = nextMode === 'e2ee' && resource.encryptionMode === 'plain';
        const conversion = convertingToE2ee
            ? await (await import('./hydrateSavedSecretCatalog')).prepareSavedSecretResourceCreateForOperation({
                credentials: input.credentials, accountId, accountMode: nextMode, resourceId: resource.resourceId,
                displayName: content.name, kind: content.kind, content, signal: input.signal,
            }) : null;
        const storedContent = conversion?.storedContent ?? (nextMode === 'plain'
            ? sealSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode: 'plain', content, ownerKeys, renameBasis: prepared.renameBasis })
            : sealSavedSecretResourceStoredContentV1({ resourceId: resource.resourceId, mode: 'e2ee', content,
                resourceDataKey: resource.resourceDataKey!, randomBytes: getRandomBytes, ownerKeys, renameBasis: prepared.renameBasis }));
        await assertCurrent();
        return { convertingToE2ee, update: {
            resourceId: input.resourceId, expectedRevision: resource.revision, kind: content.kind, storedContent,
            ...(nextMode === 'plain' ? { displayName: content.name } : {}),
            ...(prepared.toMode === undefined ? {} : { toMode: prepared.toMode }),
            ...(conversion ? { keyEnvelopes: conversion.keyEnvelopes } : {}),
        } };
    });
}
async function updateOwnedSavedSecretResource(owner: OwnedSavedSecretOperation, resource: SavedSecretCatalogResourceInputV1, input: OwnedSavedSecretUpdateForOperationInput & Readonly<{
    executeMutation: NonNullable<OwnedSavedSecretUpdateForOperationInput['executeMutation']>;
}>) {
    const { scopeKey, assertCurrent } = owner;
    const { update, convertingToE2ee } = await prepareOwnedSavedSecretResourceUpdate(owner, resource, input);
    const receipt = SharedSavedSecretMutationOutputV1Schema.parse(assertMutationSucceeded(await input.executeMutation(update)));
    let preparation: SavedSecretRecipientPreparation = {};
    if (convertingToE2ee) {
        const { repairSavedSecretResourceEnvelopesForOperation } = await import('./repairSavedSecretResourceEnvelopes');
        preparation = await repairSavedSecretResourceEnvelopesForOperation({ credentials: input.credentials, expectedScopeKey: scopeKey,
            resourceId: receipt.resourceId, expectedRevision: receipt.revision,
            signal: input.signal, assertCurrent,
            ...(input.operationContext ? { operationContext: input.operationContext } : {}),
        }).catch(() => ({ preparation: { status: 'pending' as const } }));
    }
    return { ...receipt, ...preparation };
}
/** The admitted native credential settler and personal Action share this one resource update owner. */
export function updateOwnedSavedSecretResourceForOperation(input: OwnedSavedSecretUpdateForOperationInput): Promise<ReturnType<typeof SharedSavedSecretMutationOutputV1Schema.parse> & SavedSecretRecipientPreparation> {
    return withOwnedSavedSecretOperation(input, input.signal, async owner => updateOwnedSavedSecretResource(owner, await owner.findOwned(input.resourceId, input.expectedRevision), {
        ...input,
        executeMutation: input.executeMutation ?? (async value => {
            // This is the incumbent Home HTTP dependency, below Action admission and approval.
            const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
            const home = createAccountServerActionDeps({ credentials: input.credentials, token: input.credentials.token,
                isCredentialCurrent: async () => { await owner.assertCurrent(); return true; },
            }).homeDomainAction!;
            return home({ actionId: 'secrets.shared.update', input: value,
                context: { surface: 'cli', signal: input.signal }, signal: input.signal });
        }),
    }));
}
export function prepareSavedSecretGrantRecipientsForOperation(input: CliOwnedSavedSecretOperationParams & Readonly<{
    resourceId: string; revision: number; signal?: AbortSignal;
}>): Promise<SavedSecretRecipientPreparation> {
    return withOwnedSavedSecretOperation(input, input.signal, async ({ scopeKey, assertCurrent }) => {
        const { repairSavedSecretResourceEnvelopesForOperation } = await import('./repairSavedSecretResourceEnvelopes');
        return repairSavedSecretResourceEnvelopesForOperation({ ...input, expectedScopeKey: scopeKey,
            expectedRevision: input.revision, assertCurrent });
    });
}

/** Held Connected Account keys: each update commits with the credential write that carries it. */
export function prepareOwnedSavedSecretCredentialRotationsForOperation(input: CliOwnedSavedSecretOperationParams & Readonly<{
    secrets: readonly Readonly<{ resourceId: string; value: string }>[]; signal?: AbortSignal;
}>): Promise<Readonly<{ status: 'prepared'; updates: readonly SharedSavedSecretUpdateInputV1[] }>> {
    return withOwnedSavedSecretOperation(input, input.signal, async owner => {
        if (input.secrets.length === 0) {
            return { status: 'prepared', updates: [] };
        }
        const uniqueResourceIds = [...new Set(input.secrets.map(secret => secret.resourceId))];
        const resources = await owner.read(uniqueResourceIds, 'exclude');
        const resourcesById = new Map<string, SavedSecretCatalogResourceInputV1>();
        for (const resource of resources) {
            if (!resourcesById.has(resource.resourceId)) {
                resourcesById.set(resource.resourceId, resource);
            }
        }
        const ownedEntries = input.secrets.map(secret => {
            const resource = resourcesById.get(secret.resourceId);
            if (!resource || resource.ownerAccountId !== owner.accountId || resource.relationship === 'recipient') {
                refusal('not_found');
            }
            return { secret, resource };
        });
        const storage = await resolveCliAccountContentStorageContext({ credentials: input.credentials, signal: input.signal });
        const updates = await Promise.all(ownedEntries.map(async ({ secret, resource }) =>
            (await prepareOwnedSavedSecretResourceUpdate(owner, resource, { ...input, resourceId: secret.resourceId,
                nextValue: secret.value }, storage)).update));
        return { status: 'prepared', updates };
    });
}

/** Plaintext lives only in the caller process; resources use the incumbent mode/sealing/census owners. */
export function createCliPersonalSavedSecretActionExecute(params: CliOwnedSavedSecretOperationParams & Readonly<{
    home: NonNullable<ActionExecutorDeps['homeDomainAction']>;
    serverIdentityId?: string;
    readingMachineId?: string;
    onlyIfUnshared?: true;
    resolveNativeSecretSourceRuntime?(contribution: PluginContributionIdentityV1, signal?: AbortSignal): Promise<Readonly<{
        secretSources?: SavedSecretOperationContextV1['secretSources'];
        dispose(): Promise<void>;
    }>>;
}>): NonNullable<ActionExecutorDeps['personalSavedSecretActionExecute']> {
    return async ({ actionId, input, context }) => withOwnedSavedSecretOperation(params, context.signal, async owner => {
        const { accountId, scopeKey, assertCurrent, read, findOwned, materializer } = owner;
        const captureReferences = async (secretId: string) => {
            const { captureSavedSecretSourcePreparationForOperation } = await import('./hydrateSavedSecretCatalog');
            const [captured, profile, response] = await Promise.all([
                captureSavedSecretSourcePreparationForOperation({ credentials: params.credentials,
                    expectedScopeKey: scopeKey, operationContext: params.operationContext, signal: context.signal }),
                fetchAccountProfile({ token: params.credentials.token, projection: 'connected-accounts', signal: context.signal }),
                axios.get<unknown>(`${resolveServerHttpBaseUrl()}${CONNECTED_PRESENTATION_ROWS_ROUTE_V1}`, {
                    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${params.credentials.token}` },
                    signal: context.signal, validateStatus: () => true,
                }),
            ]);
            if (profile.id !== accountId) refusal('saved_secret_account_lifetime_changed');
            if (response.status !== 200) refusal('secret_unavailable');
            const row = ConnectedPresentationRowReadResponseV1Schema.parse(response.data);
            let labelsByKey: Readonly<Record<string, string>> = {};
            if (row.status === 'present') {
                const { mode, material, readPredecessorHistory } = captured.source;
                const history = createAccountScopedStoredContentHistoryReader(readPredecessorHistory);
                try {
                    const opened = await history.open({ kind: CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, mode, content: row.content },
                        predecessorHistory => openConnectedPresentationContentV1({ mode, material, content: row.content, predecessorHistory }));
                    if (opened.status === 'unavailable') refusal('secret_unavailable');
                    labelsByKey = projectConnectedPresentationLabelsV1(opened.record);
                } finally {
                    history.dispose();
                }
            } else if (row.status !== 'absent' && row.status !== 'deleted') refusal('secret_unavailable');
            await assertCurrent();
            const references = listAccountSettingsSavedSecretReferences(captured.rawSettings, formatSharedSavedSecretRefV1(secretId), {
                ...captured.referenceCatalogs,
                connectedAccountCredentials: profile.connectedAccountsV4.map(account => ({
                    account: account.ref, displayName: resolveConnectedAccountPrimaryNameV1({
                        serviceTitle: humanizeConnectedServiceIdentity(account.ref.service.localId),
                        userLabel: resolveQualifiedConnectedAccountLabel({ labelsByKey, service: account.ref.service, accountId: account.ref.accountId }),
                        displayName: account.displayName, accountId: account.ref.accountId,
                        providerAccountId: account.providerIdentity?.accountId,
                    }).name ?? undefined,
                    savedSecretResourceIds: account.savedSecretResourceIds ?? [],
                })),
            });
            return { captured, references };
        };
        const capturePresetReferences = async (secretId: string) => {
            const { captureManagedMachinePresetSavedSecretReferencesForOperation } = await import('./managedPresetSavedSecretPromotion');
            return captureManagedMachinePresetSavedSecretReferencesForOperation({ credentials: params.credentials,
                accountId, serverHttpBaseUrl: resolveServerHttpBaseUrl(), resourceRef: formatSharedSavedSecretRefV1(secretId),
                signal: context.signal });
        };
        let nativeRuntime: Awaited<ReturnType<NonNullable<typeof params.resolveNativeSecretSourceRuntime>>> | undefined;
        const mutate = async (value: unknown) => {
            await assertCurrent();
            const mutationActionId = personalSavedSecretResourceMutationActionIdV1(actionId);
            if (!mutationActionId) refusal('unsupported_action');
            const result = await params.home({ actionId: mutationActionId, input: value, context, signal: context.signal });
            return assertMutationSucceeded(result);
        };
        // The source signs in as this Action's requester, whichever Account's runtime carries it.
        const sourceOptions = { signal: context.signal, ...(params.operationContext ? { requester: params.operationContext } : {}) };
        const nativeSources = async (target: SavedSecretVaultQueryV1) => {
            await assertCurrent();
            if (target.machineId) refusal('target_unavailable');
            try { assertSavedSecretNativeSourceAccessForOperation(params.operationContext?.machineAdmission); }
            catch (error) {
                if (error instanceof SavedSecretOperationAdmissionError) refusal(error.reason);
                throw error;
            }
            if (params.operationContext?.secretSources) return params.operationContext.secretSources;
            if (!nativeRuntime && params.resolveNativeSecretSourceRuntime) {
                try { nativeRuntime = await params.resolveNativeSecretSourceRuntime(target.contribution, context.signal); }
                catch (error) {
                    context.signal?.throwIfAborted();
                    if (error instanceof Error && error.name === 'AbortError') throw error;
                    refusal('target_unavailable');
                }
            }
            const sources = nativeRuntime?.secretSources;
            if (!sources) refusal('target_unavailable');
            return sources;
        };
        const nativeFailure = (failure: Extract<PluginSecretSourceListResultV1 | PluginSecretSourceStoreResultV1, { ok: false }>): never => {
            if (failure.code === 'cancelled') throw new DOMException('Aborted', 'AbortError');
            const repair = 'repair' in failure ? failure.repair : undefined;
            refusal(failure.code, { sourceFailure: { code: failure.code, ...(repair ? { repair } : {}) } });
        };
        const browse = async (query: SavedSecretVaultQueryV1) => {
            const { contribution, machineId: _machineId, ...source } = query;
            const result = await (await nativeSources(query)).listFields(contribution, source, sourceOptions);
            if (!result.ok) return nativeFailure(result);
            await assertCurrent();
            return { fields: result.fields, ...(result.vaults ? { vaults: result.vaults } : {}) };
        };
        const store = async (target: SavedSecretVaultTargetV1, title: string, value: string): Promise<SavedSecretExternalSourceV1> => {
            const result = await (await nativeSources(target)).store(target.contribution, {
                account: target.account, vaultId: target.vaultId, title, value,
            }, sourceOptions);
            if (!result.ok) return nativeFailure(result);
            return { kind: 'external', contribution: target.contribution, account: result.account, reference: result.reference };
        };
        const execute = createPersonalSavedSecretActionExecuteV1({
            usedBy: async secretId => {
                const { references } = await captureReferences(secretId);
                const ref = formatSharedSavedSecretRefV1(secretId);
                const resources = await readSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey,
                    references: [{ ref, required: false }], operationContext: params.operationContext,
                    signal: context.signal, includeReferenceCensus: true });
                await assertCurrent();
                const deploymentReferenceState = resources.savedSecretResources?.find(resource => resource.resourceId === secretId)?.deploymentReferenceState;
                // A received credential only authorizes its admitted Action. The installed Account cannot lend a Preset or Deployment read.
                const received = Boolean(context.externalActionCredential
                    || context.externalActionExecutionAuthorization || context.rpcSessionAuthorization);
                const presets = received ? null : await capturePresetReferences(secretId);
                if (presets?.kind === 'unavailable') return null;
                const known = [...references, ...(presets?.presetUses ?? []).map(projectManagedMachinePresetSavedSecretReferenceV1)];
                // Presets that weren't or can't be read never prove the secret unused.
                if ((!presets || presets.warning) && known.length === 0) return null;
                const coarse = projectSavedSecretUsedByV1({ ref, references: known, deploymentReferenceState });
                const serverId = params.serverIdentityId ?? context.serverIdentityId;
                if (deploymentReferenceState !== 'referenced' || !serverId || received) return coarse;
                const [{ resolveSavedSecretEnvironmentLabelsV1 }, { createCliDeploymentActionDeps }, { createCredentialedAccountArtifactStore }] = await Promise.all([
                    import('@happier-dev/deployments'), import('@/deployments/createCliDeploymentActionDeps'), import('@/api/artifacts/accountArtifactStore'),
                ]);
                const { deploymentAction } = createCliDeploymentActionDeps({ serverHttpBaseUrl: resolveServerHttpBaseUrl(),
                    admitAccount: async () => { await assertCurrent(); return null; },
                    resolveRequestHeaders: () => ({ ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                        Authorization: `Bearer ${params.credentials.token}` }),
                    dispatchReceipt: async () => refusal('unsupported_action'),
                });
                const artifacts = createCredentialedAccountArtifactStore(params.credentials);
                try {
                    return await resolveSavedSecretEnvironmentLabelsV1(ref, coarse, {
                        listEnvironments: cursor => deploymentAction!(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
                            { serverId, cursor }, { ...context, serverIdentityId: serverId, onTransportIssued: undefined }),
                        readArtifacts: ids => artifacts.readArtifactContents(ids, { signal: context.signal }),
                    });
                } catch {
                    return coarse;
                } finally {
                    await assertCurrent();
                }
            },
            sources: () => params.operationContext?.secretSources?.list() ?? [],
            list: async secretId => {
                const resources = await read(secretId === undefined ? undefined : [secretId]);
                const reader = materializer();
                return resources.flatMap((resource): Awaited<ReturnType<PersonalSavedSecretActionPortV1['list']>> => {
                    // Exact reads retain other catalog rows for their consumers.
                    if (secretId !== undefined && resource.resourceId !== secretId) return [];
                    if (resource.ownerAccountId !== accountId || resource.relationship === 'recipient') return [];
                    const opened = resource.encryptionMode === 'e2ee' || resource.storedContent?.storage?.kind === 'external'
                        ? reader.resolveContent(formatSharedSavedSecretRefV1(resource.resourceId)) : null;
                    const name = resource.encryptionMode === 'e2ee'
                        ? (opened?.status === 'ready' ? opened.content.name : null)
                        : resource.displayName;
                    if (!name) return [{ secretId: resource.resourceId, name: null }];
                    const source = opened?.status === 'ready' && opened.content.v === 2 && opened.content.source.kind === 'external'
                        ? opened.content.source : undefined;
                    return [{ secretId: resource.resourceId, name, kind: resource.kind, revision: resource.revision,
                        ...(source ? { source } : {}) }];
                });
            },
            browse,
            verify: async ({ machineId, subject }) => {
                const admission = context.externalActionExecutionAuthorization?.binding;
                if (admission && admission.accountId !== accountId) refusal('requester_account_material_unavailable');
                const readingMachineId = admission?.machineId ?? params.readingMachineId;
                if (readingMachineId !== machineId) refusal('target_unavailable');
                const source = await (async () => {
                    if (subject.kind === 'source') {
                        const { kind: _kind, ...target } = subject;
                        return target;
                    }
                    const resource = (await read([subject.secretId])).find(resource => resource.resourceId === subject.secretId);
                    if (!resource) refusal('not_found');
                    if (resource.revision !== subject.revision) refusal('revision_conflict');
                    if (resource.storedContent?.storage?.kind !== 'external') refusal('unsupported_source');
                    const opened = materializer().resolveContent(formatSharedSavedSecretRefV1(subject.secretId));
                    if (opened.status !== 'ready') refusal('secret_unavailable');
                    if (opened.content.v !== 2 || opened.content.source.kind !== 'external') refusal('unsupported_source');
                    return selectSavedSecretSourceForVerification(opened.content.source);
                })();
                const { contribution, ...request } = source;
                const result = await (await nativeSources(source)).verify(contribution, request, sourceOptions);
                await assertCurrent();
                return result;
            },
            link: async args => {
                const { fields } = await browse(args.source);
                const selected = selectSavedSecretVaultLinkFieldsV1(fields, args.itemIds);
                if (!selected) refusal('not_found');
                const drafts = selected.map(field => createSavedSecretVaultLinkDraftV1(args.source.contribution, field));
                if (!drafts.length) return { secrets: [] };
                const storage = await resolveCliAccountContentStorageContext({ credentials: params.credentials, signal: context.signal });
                const { prepareSavedSecretResourceCreateForOperation } = await import('./hydrateSavedSecretCatalog');
                const resources = await Promise.all(drafts.map(draft => prepareSavedSecretResourceCreateForOperation({ credentials: params.credentials, accountId,
                    accountMode: storage.mode, displayName: draft.name, kind: draft.kind, source: draft.source, signal: context.signal })));
                const [first, ...additionalSavedSecretResources] = resources;
                SharedSavedSecretPromoteOutputV1AnswerSchema.parse(await mutate({ ...first,
                    additionalSavedSecretResources, nextSettings: null, profileMutations: [],
                    referenceCensus: { scope: 'catalogs', accountMode: storage.mode, catalogs: {} } }));
                return { secrets: resources.map(resource => ({ secretId: resource.resourceId, secretRef: formatSharedSavedSecretRefV1(resource.resourceId) })) };
            },
            export: async args => {
                const results: Awaited<ReturnType<NonNullable<PersonalSavedSecretActionPortV1['export']>>>['results'] = [];
                for (const selected of args.secrets) {
                    const identity = { secretId: selected.secretId, secretRef: formatSharedSavedSecretRefV1(selected.secretId) };
                    let storedSource: SavedSecretExternalSourceV1 | undefined;
                    try {
                        const resource = await findOwned(selected.secretId, selected.expectedUpdatedAt);
                        const opened = materializer().resolveContent(identity.secretRef);
                        if (opened.status !== 'ready') refusal('secret_unavailable');
                        if (opened.content.v !== 1) refusal('unsupported_source');
                        storedSource = await store(args.target, opened.content.name, opened.content.value);
                        const receipt = await updateOwnedSavedSecretResource(owner, await findOwned(resource.resourceId, resource.revision), { ...params, resourceId: resource.resourceId,
                            expectedRevision: resource.revision, nextSource: storedSource, signal: context.signal,
                            executeMutation: mutate });
                        results.push({ ...identity, status: 'exported', updatedAt: receipt.revision,
                            ...(receipt.preparation ? { preparation: receipt.preparation } : {}) });
                    } catch (error) {
                        if (!storedSource && error instanceof Error && error.name === 'AbortError') throw error;
                        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'secret_unavailable';
                        const failure = error instanceof Error && 'details' in error && error.details && typeof error.details === 'object'
                            && 'sourceFailure' in error.details ? error.details.sourceFailure : null;
                        const parsedFailure = failure && typeof failure === 'object'
                            ? PluginSecretSourceStoreResultV1Schema.safeParse({ ...failure, ok: false }) : null;
                        const repair = parsedFailure?.success && !parsedFailure.data.ok && 'repair' in parsedFailure.data ? parsedFailure.data.repair : undefined;
                        results.push({ ...identity, status: 'failed', code, ...(storedSource ? { storedSource } : {}),
                            ...(repair ? { repair } : {}) });
                    }
                }
                return { results };
            },
            create: async args => {
                const { prepareSavedSecretResourceCreateForOperation } = await import('./hydrateSavedSecretCatalog');
                const storage = await resolveCliAccountContentStorageContext({ credentials: params.credentials, signal: context.signal });
                await assertCurrent();
                const storedSource = args.storeIn ? await store(args.storeIn, args.name, args.value!) : undefined;
                const source = storedSource ?? args.source;
                try {
                    const request = await prepareSavedSecretResourceCreateForOperation({ credentials: params.credentials, accountId,
                        accountMode: storage.mode, displayName: args.name,
                        kind: source?.kind === 'passkey' ? 'other' : args.kind ?? 'apiKey', value: source ? undefined : args.value, source, signal: context.signal });
                    const receipt = SharedSavedSecretMutationOutputV1Schema.parse(await mutate(request));
                    return { secretId: receipt.resourceId, secretRef: formatSharedSavedSecretRefV1(receipt.resourceId) };
                } catch (error) {
                    if (!storedSource) throw error;
                    const { normalizeActionExecutorThrownError } = await import('@happier-dev/protocol/actions/executor/resultProjection');
                    refusal(normalizeActionExecutorThrownError(error).errorCode, { storedSource });
                }
            },
            update: async args => {
                let resource = await findOwned(args.secretId, args.expectedUpdatedAt);
                if (resource.encryptionMode === 'e2ee' && !resource.resourceDataKey && isOriginalCliActionContext(context)) {
                    const repaired = await repairRetainedOwnedSavedSecretsForOperation({ credentials: params.credentials,
                        revisions: new Map([[resource.resourceId, resource.revision]]), operationContext: params.operationContext,
                        signal: context.signal, assertCurrent });
                    resource = repaired.get(resource.resourceId) ?? resource;
                }
                return updateOwnedSavedSecretResource(owner, resource, { ...params, resourceId: args.secretId,
                    expectedRevision: args.expectedUpdatedAt, nextName: args.name, nextValue: args.value, nextSource: args.source,
                    signal: context.signal, ...resolvePersonalSavedSecretStorageV1(args.storage), executeMutation: mutate });
            },
            delete: async args => {
                await findOwned(args.secretId, args.expectedUpdatedAt);
                const { captured, references } = await captureReferences(args.secretId);
                if (references.length) refusal('in_use', { references }, beforeEffect);
                const opaque = await capturePresetReferences(args.secretId);
                if (opaque.kind !== 'ready') refusal('secret_unavailable', undefined, beforeEffect);
                if (opaque.warning && args.confirmedUnreadableReferences !== true) refusal(opaque.warning.code, {
                    count: opaque.warning.count, consequence: opaque.warning.consequence,
                }, beforeEffect);
                SharedSavedSecretDeleteOutputV1Schema.parse(await mutate({ resourceId: args.secretId,
                    expectedRevision: args.expectedUpdatedAt, expectedSettingsVersion: captured.expectedSettingsVersion,
                    referenceCensus: { ...captured.referenceCensus, opaquePresetReferences: opaque.opaquePresetReferences },
                    ...(params.onlyIfUnshared ? { onlyIfUnshared: true } : {}) }));
            },
        });
        try {
            return await execute(actionId, input);
        } finally {
            try {
                await nativeRuntime?.dispose();
            } catch {
                logger.warn('[PLUGIN RUNTIME] Saved Secret source runtime cleanup failed');
            }
        }
    });
}
