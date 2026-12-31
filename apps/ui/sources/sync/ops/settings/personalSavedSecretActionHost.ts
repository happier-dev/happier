import { createPersonalSavedSecretActionExecuteV1, isSavedSecretStorageRefusalV1, refuseSavedSecretStorageV1, resolvePersonalSavedSecretStorageV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { PluginSecretSourceVerifyResultV1Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readSavedSecretCatalogInContext, readSavedSecretCatalogLabelsInContext, readSavedSecretContentsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { createSavedSecretResource, updateSavedSecretResourceInContext, deleteSavedSecretResource,
    type SavedSecretAdmittedMutationExecute } from './savedSecretResourceOperations';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readSavedSecretUsedBy } from '@/sync/store/settings/savedSecretUsedBy';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { listSavedSecretVaultFieldsInContext, linkSavedSecretVaultItemsInContext, exportSavedSecretsToVaultInContext,
    storeSavedSecretValueInVaultInContext, verifySavedSecretSourceInContext } from './savedSecretVaultOperations';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { installedSecretSourceDeclarations, listSavedSecretSources } from '@/sync/api/account/savedSecretCatalogPresentation';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

function refusal(reason: string, details?: unknown): never {
    const code = reason === 'changed' ? 'revision_conflict' : reason;
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
        ...(details === undefined ? {} : { details }) });
}
/** Captured Account resources remain the sole personal secret storage authority. */
export function createUiPersonalSavedSecretActionExecute(account: LazyActionAccountContext,
    home: NonNullable<ActionExecutorDeps['homeDomainAction']>,
    readDeploymentAction?: () => ActionExecutorDeps['deploymentAction']): NonNullable<ActionExecutorDeps['personalSavedSecretActionExecute']> {
    return async ({ actionId, input, context }) => {
        const scope = { serverId: account.serverId, accountId: account.accountId };
        const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async mutation => {
            account.assertCurrent(); context.signal?.throwIfAborted();
            if(mutation.actionId!=='secrets.shared.create'&&mutation.actionId!=='secrets.shared.update'&&mutation.actionId!=='secrets.shared.delete'&&mutation.actionId!=='secrets.shared.promote')refusal('unsupported_action');
            const output = await home({ actionId: mutation.actionId, input: mutation.input, context, signal: context.signal });
            const failed=ActionExecuteFailureSchema.safeParse(output);
            if (failed.success) {
                return { kind: 'failed', failure: homeDomainFailureFromActionFailure(failed.data) };
            }
            return { kind: 'succeeded', value: mutation.parse(output) };
        };
        const read = async (secretId?: string) => {
            const catalog = secretId === undefined
                ? await readSavedSecretCatalogLabelsInContext(account, context.signal)
                : await readSavedSecretCatalogInContext(account, context.signal, { resourceId: secretId });
            account.assertCurrent();
            if (!catalog.ok) throw createActionExecuteFailureError(homeDomainActionFailureFromDomainFailure(actionId, catalog.failure));
            return catalog.resources.map(resource => 'entry' in resource ? resource.entry : resource)
                .filter((entry): entry is Extract<typeof entry, { ref: string }> =>
                'ref' in entry && entry.relationship === 'owner');
        };
        const execute = createPersonalSavedSecretActionExecuteV1({
            usedBy: async secretId => {
                const ref = formatSharedSavedSecretRefV1(secretId);
                const references = readSavedSecretUsedBy(scope, ref);
                if (!references?.some(row => row.owner === 'deploymentEnvironment') || context.externalActionCredential
                    || context.externalActionExecutionAuthorization || context.rpcSessionAuthorization) return references;
                const list = readDeploymentAction?.();
                if (!list) return references;
                const { resolveSavedSecretEnvironmentLabelsV1 } = await import('@happier-dev/deployments');
                try {
                    return await resolveSavedSecretEnvironmentLabelsV1(ref, references, {
                        listEnvironments: cursor => list(DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
                            { serverId: account.serverId, cursor }, { ...context, onTransportIssued: undefined }),
                        readArtifacts: ids => account.readArtifactContents(ids, { signal: context.signal, fresh: true }),
                    });
                } catch {
                    return references;
                } finally {
                    account.assertCurrent();
                    context.signal?.throwIfAborted();
                }
            },
            list: async secretId => {
                const secrets = await Promise.all((await read(secretId)).map(async entry => {
                    const ref = parseSavedSecretRefV1(entry.ref);
                    if (ref.kind !== 'shared_resource') return null;
                    if (!entry.kind || entry.revision === null) return { secretId: ref.resourceId, name: null };
                    const opened = (secretId !== undefined && entry.encryptionMode === 'e2ee') || entry.storage?.kind === 'external'
                        ? await readSavedSecretContentsInContext(account, [entry.ref], context.signal, { expectedRevision: entry.revision }) : null;
                    const content = opened?.ok ? opened.contents.get(entry.ref)?.content : undefined;
                    const name = content?.name ?? (secretId !== undefined && entry.encryptionMode === 'e2ee' ? null : entry.name);
                    if (name === null) return { secretId: ref.resourceId, name };
                    return { secretId: ref.resourceId, name, kind: entry.kind, revision: entry.revision,
                        ...(content?.v === 2 && content.source.kind === 'external' ? { source: content.source } : {}) };
                }));
                return secrets.filter(secret => secret !== null);
            },
            sources: () => listSavedSecretSources(installedSecretSourceDeclarations(readPluginAccountAvailability(scope).readInstalledPlugins()))
                .map(({ contribution, title, capabilities }) => ({ contribution, title,
                    ...(capabilities ? { capabilities } : {}) })),
            browse: query => listSavedSecretVaultFieldsInContext(account, query, context.signal),
            verify: async args => {
                if (!context.actionRequestId || context.externalActionCredential || context.externalActionExecutionAuthorization
                    || context.rpcSessionAuthorization) refusal('admission_unavailable');
                const remote = await executeOriginalAccountMachineAction({
                    account, actionId: VERIFY_SAVED_SECRET_SOURCE_ACTION_ID_V1, requestId: context.actionRequestId,
                    machineId: args.machineId, input: args, foreignTargetOnly: true,
                    authority: context.authority, actionCaller: context.actionCaller, signal: context.signal,
                });
                if (!remote) return verifySavedSecretSourceInContext(account, args, context.signal);
                account.assertResultCurrent('read');
                if (!remote.ok) throw createActionExecuteFailureError(remote);
                return PluginSecretSourceVerifyResultV1Schema.parse(remote.result);
            },
            link: args => linkSavedSecretVaultItemsInContext(account, args, executeAdmittedMutation, context.signal),
            export: args => exportSavedSecretsToVaultInContext(account, args, executeAdmittedMutation, context.signal),
            create: async args => {
                const storedSource = args.storeIn && args.value !== undefined
                    ? await storeSavedSecretValueInVaultInContext(account, args.storeIn, args.name, args.value, context.signal) : undefined;
                const source = storedSource ?? args.source;
                const result = await createSavedSecretResource({ scope, name: args.name, kind: source?.kind === 'passkey' ? 'other' : args.kind ?? 'apiKey',
                    ...(source ? { source } : { value: args.value }), signal: context.signal,
                    accountGrants: [], teamGrants: [], groupGrants: [], executeAdmittedMutation });
                if (!result.ok) {
                    const failure = result.failure?.actionFailure;
                    if (failure?.errorCode === 'broker_operation_unavailable') throw createActionExecuteFailureError(failure);
                    if (failure?.errorCode === 'recipient_key_unavailable') {
                        throw createActionExecuteFailureError({
                            ...failure,
                            ...(storedSource ? { details: { ...result.failure?.context, storedSource } } : {}),
                        });
                    }
                    refusal(result.failure?.code ?? result.reason, storedSource ? { storedSource } : result.failure?.context);
                }
                const ref = parseSavedSecretRefV1(result.resourceRef);
                if (ref.kind !== 'shared_resource') refusal('invalid_resource_reference');
                return { secretId: ref.resourceId, secretRef: result.resourceRef };
            },
            update: async args => {
                const result = await updateSavedSecretResourceInContext(account, { resourceId: args.secretId, expectedRevision: args.expectedUpdatedAt,
                    ...(args.name === undefined ? {} : { nextName: args.name }), ...(args.value === undefined ? {} : { nextValue: args.value }),
                    ...(args.source === undefined ? {} : { nextSource: args.source }), ...resolvePersonalSavedSecretStorageV1(args.storage), executeAdmittedMutation });
                if (!result.ok) {
                    const refusedCode = result.failure?.code;
                    if (isSavedSecretStorageRefusalV1(refusedCode)) refuseSavedSecretStorageV1(refusedCode);
                    // Carry the validated Home refusal through the Action owner's public failure channel.
                    if ('details' in result) throw Object.assign(new Error(result.reason, { cause: {
                        ok: false, errorCode: result.reason, error: result.reason, details: result.details,
                    } }), { code: result.reason });
                    if (result.failure) {
                        const { code, context, actionFailure } = result.failure;
                        if (code === 'broker_operation_unavailable' && actionFailure) throw createActionExecuteFailureError(actionFailure);
                        if (code === 'resource_not_found') refusal('not_found', context);
                        if (code === 'resource_changed') refusal('revision_conflict', context);
                        refusal(code, context);
                    }
                    refusal(result.reason);
                }
                return { revision: args.expectedUpdatedAt + 1, ...(result.preparation ? { preparation: result.preparation } : {}) };
            },
            delete: async args => {
                const result = await deleteSavedSecretResource({ scope, resourceId: args.secretId, expectedRevision: args.expectedUpdatedAt,
                    executeAdmittedMutation,
                    ...(args.confirmedUnreadableReferences === undefined ? {} : { confirmedUnreadableReferences: args.confirmedUnreadableReferences }) });
                if (!result.ok) {
                    refusal(result.failure?.code ?? result.reason,
                        'references' in result && result.references.length > 0
                            ? { ...result.failure?.context, references: result.references }
                            : result.failure?.context);
                }
            },
        });
        return execute(actionId, input);
    };
}
