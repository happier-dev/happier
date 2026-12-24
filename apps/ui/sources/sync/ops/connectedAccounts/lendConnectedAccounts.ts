import { readQualifiedConnectedAccountCredentialMaterial } from '@happier-dev/cli-common/connectedAccounts';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { listWorkflowRunLentAccountsV1, readWorkflowRunSignInNeedsV1, type WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { readConnectedAccountCatalogForMutationInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readUiAccountConnectedServiceDeclarations } from '@/sync/domains/connectedServices/accountDeclarations';
import { resolveAgentConnectedServicesDefaultBindings } from '@/sync/domains/connectedServices/resolveAgentConnectedServicesDefaultBindings';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';

type LentAccount = Readonly<{ account: QualifiedConnectedAccountRef;
    result: ReturnType<typeof projectConnectedServiceSessionGrantContentV1> }>;

/** Each account read once as this person and cut to what its mode may lend, before anything starts on the other Machine. */
export async function lendConnectedAccountsInContext(account: LazyActionAccountContext,
    accounts: readonly QualifiedConnectedAccountRef[], signal?: AbortSignal): Promise<LentAccount[]> {
    if (accounts.length === 0) return [];
    const persistence = createUiConnectedAccountCredentialPersistence(account, signal);
    // The app lists a bundled plugin before it loads its declaration, which says what a sign-in may lend.
    const availability = readPluginAccountAvailability(account.accountLifetime.scope);
    await Promise.all([...new Set(accounts.map(({ service }) => service.pluginId))]
        .map(pluginId => availability.ensureCurrentAccountExecution(pluginId)));
    const declarations = readUiAccountConnectedServiceDeclarations(account.accountLifetime);
    const lent: LentAccount[] = [];
    for (const { service, accountId } of accounts) {
        const material = await readQualifiedConnectedAccountCredentialMaterial({
            account: { service, accountId },
            getAccountEncryptionMode: () => persistence.content.resolveAccountMode(),
            readCredential: ({ ref }) => persistence.readCredential(ref),
            openCredentialContent: (mode, envelope) => persistence.content.open('credential', mode, envelope),
            // A key the credential holds by reference goes to the Machine as its value only.
            secrets: { async admit() {}, async read(reference) {
                const secret = await readSavedSecretReferenceInContext(account, reference, signal);
                return secret.ok ? secret.value : null;
            } },
            signal,
        });
        const mode = material && declarations.find(declaration => declaration.service.pluginId === service.pluginId
            && declaration.service.localId === service.localId)?.descriptor.authentication.modes
            .find(candidate => candidate.id === material.snapshot.authenticationModeId);
        lent.push({ account: { service, accountId }, result: material && mode
            ? projectConnectedServiceSessionGrantContentV1({ ...resolveConnectedAccountExportDeclarationV1(mode, material.snapshot.metadata.kind),
                authenticationModeId: material.snapshot.authenticationModeId, credentialRevision: material.snapshot.credentialRevision,
                credential: material.credential, nowMs: Date.now() })
            : { ok: false, code: 'connected_account_not_lendable' } });
    }
    return lent;
}

/** What one Run's steps on another person's Machine need: the accounts they name, and this person's default for each Agent they name. */
export async function readWorkflowRunSignInsInContext(account: LazyActionAccountContext,
    input: Parameters<typeof readWorkflowRunSignInNeedsV1>[0], machineId: string, signal?: AbortSignal): Promise<WorkflowRunSignInsV1 | undefined> {
    const { agentTargets, connectedServices } = readWorkflowRunSignInNeedsV1(input);
    if (agentTargets.size === 0 && connectedServices.length === 0) return undefined;
    const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
    if (agentTargets.size > 0) {
        const [{ resolveSpawnConnectedServicesSelectionInContext }, { resolveBundledAgentIdFromContributionIdentity }] = await Promise.all([
            import('@/sync/ops/actions/agentInventoryActionDeps'), import('@/agents/catalog/catalog')]);
        // A person who never chose a default has no saved row yet; this reader creates it instead of refusing the start.
        const catalog = await readConnectedAccountCatalogForMutationInContext(account, 'purposes', signal);
        if (catalog.status !== 'ready' || catalog.record.key !== 'purposes') throw createActionExecuteFailureError({
            ok: false, errorCode: 'connected_services_default_unavailable', error: 'connected_services_default_unavailable', effectAttempted: false });
        const purposeBindings = catalog.record.value;
        for (const target of agentTargets.values()) {
            const key = buildBackendTargetKeyV2(target);
            const agent = await resolveSpawnConnectedServicesSelectionInContext(account, {
                agentId: resolveBundledAgentIdFromContributionIdentity(target.identity) ?? undefined,
                backendTargetKey: key, machineId, serverId: account.serverId, signal });
            if (!agent) continue;
            const { v, bindingsByServiceId } = resolveAgentConnectedServicesDefaultBindings({ consumer: target.identity,
                declarations: agent.projectedConnectedAccounts, purposeBindings });
            if (Object.keys(bindingsByServiceId).length > 0) defaultsByAgentTargetKey[key] = { v, bindingsByServiceId };
        }
    }
    const accounts = listWorkflowRunLentAccountsV1([...connectedServices, ...Object.values(defaultsByAgentTargetKey)]);
    const lent = await lendConnectedAccountsInContext(account, accounts, signal);
    return { defaultsByAgentTargetKey, accounts: lent.map(entry => ({ account: entry.account,
        content: entry.result.ok ? entry.result.content : { refusal: entry.result.code } })) };
}
