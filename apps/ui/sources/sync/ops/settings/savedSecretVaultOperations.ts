import { PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1, PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1,
    SavedSecretVaultInvocationV1Schema, createSavedSecretVaultLinkDraftV1, selectSavedSecretSourceForVerification, selectSavedSecretVaultLinkFieldsV1,
    type SavedSecretSourceVerifyInputV1, type SavedSecretSourceVerifyTargetV1, type SavedSecretVaultQueryV1, type SavedSecretVaultTargetV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { PluginSecretSourceListResultV1Schema, PluginSecretSourceStoreResultV1Schema, PluginSecretSourceVerifyResultV1Schema,
    PluginSecretSourceFailureV1Schema, type PluginSecretSourceFailureV1, type PluginSecretSourceVerifyResultV1 } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { randomUUID } from '@/platform/randomUUID';
import { createSavedSecretResourcesWithCatalogMutationInContext, updateSavedSecretResourceInContext,
    type SavedSecretAdmittedMutationExecute } from './savedSecretResourceOperations';

type VaultInvocation = ReturnType<typeof SavedSecretVaultInvocationV1Schema.parse>;
type ExportInput = ReturnType<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.export']['parse']>;
type ExportOutput = ReturnType<typeof PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.export']['parse']>;

function refuseSavedSecretVaultOperation(code: string, repair?: PluginSecretSourceFailureV1['repair'], details?: unknown): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
        ...(details !== undefined ? { details } : repair ? { details: { repair } } : {}) });
}

/** The private native boundary shares the invoking Action's Account and lifetime. */
async function invokeVaultInContext(account: LazyActionAccountContext, machineId: string | undefined,
    operand: Omit<Extract<VaultInvocation, { operation: 'list' }>, 'accountEncryptionMode'>
        | Omit<Extract<VaultInvocation, { operation: 'store' }>, 'accountEncryptionMode'>
        | Omit<Extract<VaultInvocation, { operation: 'verify' }>, 'accountEncryptionMode'>,
    signal?: AbortSignal): Promise<unknown> {
    if (!machineId) refuseSavedSecretVaultOperation('target_unavailable');
    let dispatched = false;
    return withActionAccountRequestSignal(account, signal, async operationSignal => {
        operationSignal?.throwIfAborted();
        const { accountMode } = await account.resolveAccountEncryption();
        account.assertCurrent();
        const payload = SavedSecretVaultInvocationV1Schema.parse({ ...operand, accountEncryptionMode: accountMode });
        try {
            return await machineRpcWithServerScope<unknown, VaultInvocation>({
                machineId, serverId: account.serverId, accountId: account.accountId,
                method: RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE, payload,
                signal: operationSignal, operationTimeoutMs: null,
                onDispatched: () => { dispatched = true; },
                ...(accountMode === 'e2ee' ? { requireEncryptedPayload: true as const } : {}),
            });
        } catch (error) {
            if (operand.operation === 'store' && (dispatched || readRpcRequestDisposition(error) === 'outcomeUnknown')) {
                refuseSavedSecretVaultOperation('outcome_unknown');
            }
            if (operand.operation === 'verify' && !operationSignal?.aborted) {
                refuseSavedSecretVaultOperation(readRpcErrorCode(error) ?? 'target_unavailable');
            }
            refuseSavedSecretVaultOperation(operationSignal?.aborted ? 'cancelled' : 'target_unavailable');
        }
    });
}

export async function verifySavedSecretSourceInContext(account: LazyActionAccountContext,
    { machineId, subject }: SavedSecretSourceVerifyInputV1, signal?: AbortSignal): Promise<PluginSecretSourceVerifyResultV1> {
    let source: SavedSecretSourceVerifyTargetV1;
    if (subject.kind === 'saved') {
        const reference = formatSharedSavedSecretRefV1(subject.secretId);
        const opened = await readSavedSecretContentsInContext(account, [reference], signal,
            { expectedRevision: subject.revision, requireExternalSource: true });
        if (signal?.aborted) return { ok: false, code: 'cancelled' };
        if (!opened.ok) refuseSavedSecretVaultOperation(opened.failure?.code
            ?? (opened.reason === 'changed' ? 'revision_conflict' : 'secret_unavailable'));
        const content = opened.contents.get(reference)?.content;
        if (content?.v !== 2 || content.source.kind !== 'external') refuseSavedSecretVaultOperation('unsupported_source');
        source = selectSavedSecretSourceForVerification(content.source);
    } else {
        const { kind: _kind, ...target } = subject;
        source = target;
    }
    const raw = await invokeVaultInContext(account, machineId, { operation: 'verify', source }, signal);
    const parsed = PluginSecretSourceVerifyResultV1Schema.safeParse(raw);
    if (!parsed.success) refuseSavedSecretVaultOperation('source_unavailable');
    return parsed.data;
}

export async function listSavedSecretVaultFieldsInContext(account: LazyActionAccountContext,
    query: SavedSecretVaultQueryV1, signal?: AbortSignal) {
    const { machineId, ...source } = query;
    const raw = await invokeVaultInContext(account, machineId, { operation: 'list', source }, signal);
    const parsed = PluginSecretSourceListResultV1Schema.safeParse(raw);
    if (!parsed.success) refuseSavedSecretVaultOperation('source_unavailable');
    if (!parsed.data.ok) refuseSavedSecretVaultOperation(parsed.data.code, 'repair' in parsed.data ? parsed.data.repair : undefined);
    return { fields: parsed.data.fields, ...(parsed.data.vaults ? { vaults: parsed.data.vaults } : {}) };
}

export async function storeSavedSecretValueInVaultInContext(account: LazyActionAccountContext,
    targetWithMachine: SavedSecretVaultTargetV1, title: string, value: string, signal?: AbortSignal) {
    const { machineId, ...target } = targetWithMachine;
    const raw = await invokeVaultInContext(account, machineId, { operation: 'store', target, title, value }, signal);
    const parsed = PluginSecretSourceStoreResultV1Schema.safeParse(raw);
    if (!parsed.success) refuseSavedSecretVaultOperation('outcome_unknown');
    if (!parsed.data.ok) refuseSavedSecretVaultOperation(parsed.data.code, 'repair' in parsed.data ? parsed.data.repair : undefined);
    return { kind: 'external' as const, contribution: target.contribution, account: parsed.data.account, reference: parsed.data.reference };
}

/** One metadata enumeration and one resource-owner transaction, with no native value read. */
export async function linkSavedSecretVaultItemsInContext(account: LazyActionAccountContext,
    input: ReturnType<typeof PERSONAL_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.link']['parse']>,
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute, signal?: AbortSignal) {
    const { fields } = await listSavedSecretVaultFieldsInContext(account, input.source, signal);
    const selected = selectSavedSecretVaultLinkFieldsV1(fields, input.itemIds);
    if (!selected) refuseSavedSecretVaultOperation('not_found');
    const resources = selected.map(field => ({
        id: randomUUID(), ...createSavedSecretVaultLinkDraftV1(input.source.contribution, field),
    }));
    if (!resources.length) return { secrets: [] };
    const result = await createSavedSecretResourcesWithCatalogMutationInContext(account, {
        scope: { serverId: account.serverId, accountId: account.accountId }, referenceScope: 'resources', resources,
        ...(executeAdmittedMutation ? { executeAdmittedMutation } : {}),
    });
    if (!result.ok) refuseSavedSecretVaultOperation(result.failure?.code ?? (result.reason === 'changed' ? 'revision_conflict' : result.reason),
        undefined, result.failure?.context);
    return { secrets: resources.map(resource => {
        const secretRef = result.resourceRefs.get(resource.id)!;
        const ref = parseSavedSecretRefV1(secretRef);
        if (ref.kind !== 'shared_resource') refuseSavedSecretVaultOperation('outcome_unknown');
        return { secretId: ref.resourceId, secretRef };
    }) };
}

/** A failed store never edits the inline original; a settled conversion retains its identity and references. */
export async function exportSavedSecretsToVaultInContext(account: LazyActionAccountContext, input: ExportInput,
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute, signal?: AbortSignal): Promise<ExportOutput> {
    const results: ExportOutput['results'] = [];
    for (const selected of input.secrets) {
        const identity = { secretId: selected.secretId, secretRef: formatSharedSavedSecretRefV1(selected.secretId) };
        let storedSource: Awaited<ReturnType<typeof storeSavedSecretValueInVaultInContext>> | undefined;
        try {
            signal?.throwIfAborted();
            const opened = await readSavedSecretContentsInContext(account, [identity.secretRef], signal,
                { expectedRevision: selected.expectedUpdatedAt, requireManage: true });
            signal?.throwIfAborted();
            if (!opened.ok) refuseSavedSecretVaultOperation(opened.reason === 'changed' ? 'revision_conflict' : 'secret_unavailable');
            const resource = opened.contents.get(identity.secretRef)!;
            if (resource.entry.relationship !== 'owner') refuseSavedSecretVaultOperation('not_found');
            if (resource.content.v !== 1) refuseSavedSecretVaultOperation('unsupported_source');
            storedSource = await storeSavedSecretValueInVaultInContext(account, input.target, resource.content.name, resource.content.value, signal);
            const converted = await updateSavedSecretResourceInContext(account, { resourceId: selected.secretId,
                expectedRevision: selected.expectedUpdatedAt, nextSource: storedSource,
                ...(executeAdmittedMutation ? { executeAdmittedMutation } : {}) });
            if (!converted.ok) {
                const code = converted.failure?.code;
                refuseSavedSecretVaultOperation(code === 'resource_changed' || converted.reason === 'changed' ? 'revision_conflict'
                    : code === 'resource_not_found' ? 'not_found' : code ?? converted.reason);
            }
            results.push({ ...identity, status: 'exported', updatedAt: selected.expectedUpdatedAt + 1,
                ...(converted.preparation ? { preparation: { status: converted.preparation.status } } : {}) });
        } catch (error) {
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code
                : signal?.aborted ? 'cancelled' : 'source_unavailable';
            const repair = PluginSecretSourceFailureV1Schema.shape.repair.safeParse(error instanceof Error && 'details' in error && error.details !== null && typeof error.details === 'object'
                && 'repair' in error.details ? error.details.repair : undefined);
            results.push({ ...identity, status: 'failed', code, ...(storedSource ? { storedSource } : {}),
                ...(repair.success && repair.data ? { repair: repair.data } : {}) });
        }
    }
    return { results };
}
