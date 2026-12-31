import { readKeptWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { prepareUiWorkflowStartContent } from '@/sync/ops/actions/readUiStartContentOmissions';
import { readQualifiedConnectedAccountConfigurationMaterial, readQualifiedConnectedAccountCredentialMaterial } from '@happier-dev/cli-common/connectedAccounts';
import type { ReadKeptWorkflowSignInsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { t } from '@/text';
import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef, type ReviewedConnectedAccountV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED, resolveConnectedAccountExportDeclarationV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { readBackgroundRunAgentTargetV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectConnectedServiceSessionGrantContentV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { createOwnAgentVersionSourceV1, readKeptAccountVersionV1, type OwnAgentVersionSourceV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { prepareKeptOwnAgentsV1, prepareRunOwnAgentsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { assertRunProviderPlacementV1, lendRunProviderKeysV1, listRunProviderKeyRefsV1, readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { readArmedWorkflowSignInNeedsV1, type readWorkflowRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { CONNECTED_ACCOUNT_NOT_LENDABLE, listBackgroundRunOwnAgentTargetsV1, listWorkflowRunLentAccountsV1, readBackgroundRunSignInNeedsV1, readBackgroundRunSignInRefusalV1, readPressedWorkflowOwnMachineRefusalV1, resolveWorkflowRunPoolSignInsV1, withRunOwnAgentsV1, withWorkflowRunPermissionDefaultsV1, type WorkflowRunSignInsV1, type WorkflowSignInNeeds } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { readDetachedStartProviderConnectionIdsV1, readInitialReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import type { ReviewEngineReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { readConnectedAccountCatalogForMutationInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { readProviderCatalogInContext } from '@/sync/api/account/apiProviderCatalog';
import { readAcpCatalogInContext } from '@/sync/api/account/apiAcpCatalog';
import { createSavedSecretComputerInContext, readSavedSecretCatalogMetadataInContext, readSavedSecretReferenceInContext, readSavedSecretValuesInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readUiAccountConnectedServiceDeclarations } from '@/sync/domains/connectedServices/accountDeclarations';
import { selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { resolveAgentConnectedServicesDefaultBindings } from '@/sync/domains/connectedServices/resolveAgentConnectedServicesDefaultBindings';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { listQualifiedConnectedAccountSummariesV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';

import { createUiConnectedAccountCredentialPersistence } from './connectedAccountCredentialPersistence';
import { createStartPoolReads } from './prepareForeignStartPools';

type LentAccount = Readonly<{ account: QualifiedConnectedAccountRef; credentialRevision: string | null;
    result: ReturnType<typeof projectConnectedServiceSessionGrantContentV1> }>;

/** A schedule preview may resolve the requester's exact account from metadata alone. */
export async function readFixedReadConnectedAccountInContext(account: LazyActionAccountContext,
    ref: QualifiedConnectedAccountRef, signal?: AbortSignal): Promise<ReviewedConnectedAccountV1 | null> {
    return withActionAccountRequestSignal(account, signal, async signal => {
        account.assertCurrent();
        const { accounts } = await listQualifiedConnectedAccountSummariesV4(account.credentials, ref, {
            request: account.request, requestPurpose: 'connected-accounts:qualification', signal, retry: 'none',
        });
        account.assertCurrent();
        return accounts.some(entry => sameQualifiedConnectedAccountRef(entry.ref, ref))
            ? { account: ref, ownerAccountId: account.accountId } : null;
    });
}

/** Each account read once as this person and cut to what its mode may lend, before anything starts on the other Machine. */
export async function lendConnectedAccountsInContext(account: LazyActionAccountContext,
    accounts: readonly QualifiedConnectedAccountRef[], signal?: AbortSignal, ownMachine = false): Promise<LentAccount[]> {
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
        lent.push({ account: { service, accountId }, credentialRevision: readKeptAccountVersionV1(material?.snapshot), result: material && mode
            ? projectConnectedServiceSessionGrantContentV1({ ...resolveConnectedAccountExportDeclarationV1(mode, material.snapshot.metadata.kind),
                authenticationModeId: material.snapshot.authenticationModeId, credentialRevision: material.snapshot.credentialRevision,
                credential: material.credential, nowMs: Date.now(), ownMachine,
                // Settings such as the region decide where the account's key is good.
                configuration: await readQualifiedConnectedAccountConfigurationMaterial({ material, readConfiguration: persistence.readConfiguration,
                    openConfigurationContent: (accountMode, envelope) => persistence.content.open('configuration', accountMode, envelope) }) })
            : { ok: false, code: 'connected_account_not_lendable' } });
    }
    return lent;
}

/** The lead and helpers of one start share the same saved purpose choices. */
export function createSessionStartAgentDefaultsReaderInContext(account: LazyActionAccountContext, machineId: string, signal?: AbortSignal) {
    let purposes: ReturnType<typeof readConnectedAccountCatalogForMutationInContext> | undefined;
    const readPurposes = () => purposes ??= readConnectedAccountCatalogForMutationInContext(account, 'purposes', signal);
    return (targets: Iterable<AgentExecutionTargetV1>, source: 'local' | 'cloud' = 'local') =>
        readAgentSignInDefaultsInContext(account, targets, machineId, signal, source, undefined, readPurposes);
}

/** This person's default accounts for each Agent, by its target key. */
export async function readAgentSignInDefaultsInContext(account: LazyActionAccountContext, agentTargets: Iterable<AgentExecutionTargetV1>,
    machineId: string, signal?: AbortSignal, sessionSource: 'local' | 'cloud' = 'local',
    defaultServiceIdsByAgentTargetKey?: WorkflowSignInNeeds['defaultServiceIdsByAgentTargetKey'],
    readPurposes = () => readConnectedAccountCatalogForMutationInContext(account, 'purposes', signal),
): Promise<Record<string, ConnectedServiceBindingsV2>> {
    const defaultsByAgentTargetKey: Record<string, ConnectedServiceBindingsV2> = {};
    const [{ resolveSpawnConnectedServicesSelectionInContext }, { resolveBundledAgentIdFromContributionIdentity }] = await Promise.all([
        import('@/sync/ops/actions/agentInventoryActionDeps'), import('@/agents/catalog/catalog')]);
    // A person who never chose a default has no saved row yet; this reader creates it instead of refusing the start.
    const catalog = await readPurposes();
    if (catalog.status !== 'ready' || catalog.record.key !== 'purposes') throw createActionExecuteFailureError({
        ok: false, errorCode: 'connected_services_default_unavailable', error: 'connected_services_default_unavailable', effectAttempted: false });
    const purposeBindings = catalog.record.value;
    for (const target of agentTargets) {
        // Without a saved choice for this Agent there is nothing to ask the Machine about; it may be asleep.
        const consumer = buildQualifiedPluginContributionKey(target.identity);
        if (![...purposeBindings.bindings, ...purposeBindings.teamResourceSelections ?? []]
            .some(saved => buildQualifiedPluginContributionKey(saved.purpose.consumer) === consumer)) continue;
        const key = buildBackendTargetKeyV2(target);
        const agent = await resolveSpawnConnectedServicesSelectionInContext(account, {
            agentId: resolveBundledAgentIdFromContributionIdentity(target.identity) ?? undefined,
            backendTargetKey: key, machineId, serverId: account.serverId, signal });
        if (!agent) continue;
        const named = defaultServiceIdsByAgentTargetKey?.get(key);
        const declarations = selectAgentConnectedAccountPurposesForSessionSource(agent.projectedConnectedAccounts, sessionSource);
        const { v, bindingsByServiceId } = resolveAgentConnectedServicesDefaultBindings({ consumer: target.identity,
            declarations: named ? declarations.filter(entry => named.has(buildQualifiedPluginContributionKey(entry.service))) : declarations, purposeBindings });
        if (Object.keys(bindingsByServiceId).length > 0) defaultsByAgentTargetKey[key] = { v, bindingsByServiceId };
    }
    return defaultsByAgentTargetKey;
}

type SignInChoiceNeeds = Pick<WorkflowSignInNeeds, 'agentTargets' | 'connectedServices' | 'fixedReadAccount' | 'providerConnectionIds' | 'defaultServiceIdsByAgentTargetKey'>
    & Partial<Pick<ReturnType<typeof readArmedWorkflowSignInNeedsV1>, 'poolModelChoices'>>;

/** Which accounts a Run uses, by name: those it names, and this person's default for each Agent it names. */
export async function readSignInChoicesInContext(account: LazyActionAccountContext,
    { agentTargets, connectedServices, fixedReadAccount, defaultServiceIdsByAgentTargetKey, poolModelChoices }: Omit<SignInChoiceNeeds, 'providerConnectionIds'>,
    machineId: string, signal?: AbortSignal,
    readPoolMember?: ReturnType<typeof createStartPoolReads>['readPoolMember'],
    preparedDefaults?: Record<string, ConnectedServiceBindingsV2>) {
    if (agentTargets.size === 0 && connectedServices.length === 0 && !fixedReadAccount) return undefined;
    const defaultsByAgentTargetKey = preparedDefaults ?? (agentTargets.size > 0
        ? await readAgentSignInDefaultsInContext(account, agentTargets.values(), machineId, signal, 'local', defaultServiceIdsByAgentTargetKey) : {});
    const choices = [...connectedServices, ...Object.values(defaultsByAgentTargetKey)];
    const poolReads = createStartPoolReads(account, signal);
    const { pools, personal } = await resolveWorkflowRunPoolSignInsV1({ choices, defaultsByAgentTargetKey,
        poolModelChoices: machineId ? poolModelChoices : undefined, readPoolMember: readPoolMember ?? poolReads.readPoolMember,
        selectBorrowedPoolModel: (credential, agent, modelId) => poolReads.selectBorrowedPoolModel(credential,
            { agentTargetKey: agent.key, machineId, modelId, allowDirect: true }),
    });
    return { signIns: { defaultsByAgentTargetKey, ...(pools.length > 0 ? { pools } : {}) }, accounts: listWorkflowRunLentAccountsV1(choices, personal, fixedReadAccount) };
}

/** Another person's computer: which one, and whose. */
type OtherComputer = Readonly<{ machineId: string; custodianAccountId: string }>;

/** What one Run on another person's Machine needs: those accounts and the Provider connections its steps name, read now. */
async function readSignInsInContext(account: LazyActionAccountContext,
    needs: SignInChoiceNeeds, computer: OtherComputer, signal?: AbortSignal,
    readPoolMember?: ReturnType<typeof createStartPoolReads>['readPoolMember'],
    preparedDefaults?: Record<string, ConnectedServiceBindingsV2>): ReturnType<ReadKeptWorkflowSignInsV1> {
    const chosen = await readSignInChoicesInContext(account, needs, computer.machineId, signal, readPoolMember, preparedDefaults);
    const lentProviders = await lendProvidersInContext(account, needs.providerConnectionIds, computer, signal);
    if (!chosen) return { accounts: [], ...(lentProviders.providers ? { signIns: { defaultsByAgentTargetKey: {}, accounts: [], ...lentProviders } } : {}) };
    const lent = await lendConnectedAccountsInContext(account, chosen.accounts, signal, computer.custodianAccountId === account.accountId);
    return { accounts: lent.map(({ account, credentialRevision }) => ({ account, credentialRevision })),
        signIns: { ...chosen.signIns, accounts: lent.map(entry => ({ account: entry.account,
            content: entry.result.ok ? entry.result.content : { refusal: entry.result.code } })), ...lentProviders } };
}

async function lendProvidersInContext(account: LazyActionAccountContext, providerConnectionIds: WorkflowSignInNeeds['providerConnectionIds'],
    { machineId, custodianAccountId }: OtherComputer, signal?: AbortSignal): Promise<Pick<WorkflowRunSignInsV1, 'providers' | 'providerKeys'>> {
    const providers = providerConnectionIds.size > 0 ? readRunProvidersV1(providerConnectionIds,
        { snapshot: await readProviderCatalogInContext(account, signal),
            definitions: readAccountProviderDeclarations({ kind: 'account' }), computer: { kind: 'machine', machineId } }) : undefined;
    return providers ? { providers, providerKeys: await lendRunProviderKeysV1(listRunProviderKeyRefsV1(providers, { machineId, own: false }),
        refs => readSavedSecretValuesInContext(account, refs, createSavedSecretComputerInContext(account, custodianAccountId, signal), signal)) } : {};
}

export async function readPlainDetachedStartProviderSignInsInContext(account: LazyActionAccountContext,
    selection: Parameters<typeof readDetachedStartProviderConnectionIdsV1>[0], computer: OtherComputer, signal?: AbortSignal) {
    const signIns = await lendProvidersInContext(account, readDetachedStartProviderConnectionIdsV1(selection), computer, signal);
    assertRunProviderPlacementV1(signIns);
    return signIns.providers?.length ? signIns : undefined;
}

/**
 * What a start names that this person's Home holds for them: the accounts and Provider connections of its steps, and the
 * saved keys those connections use. It holds no account and no key, and there is no computer to ask yet.
 */
export async function readHeldSignInChoicesInContext(account: LazyActionAccountContext,
    needs: SignInChoiceNeeds,
    signal?: AbortSignal) {
    const chosen = await readSignInChoicesInContext(account, needs, '', signal);
    const { providerConnectionIds } = needs;
    const providers = providerConnectionIds.size > 0 ? readRunProvidersV1(providerConnectionIds, { snapshot: await readProviderCatalogInContext(account, signal),
        definitions: readAccountProviderDeclarations({ kind: 'account' }), computer: { kind: 'new-own' } }) : undefined;
    if (!chosen && !providers) return undefined;
    const signIns: Pick<WorkflowRunSignInsV1, 'defaultsByAgentTargetKey' | 'pools' | 'providers'> = {
        defaultsByAgentTargetKey: {}, ...chosen?.signIns, ...(providers ? { providers } : {}) };
    return { accounts: chosen?.accounts ?? [], signIns, providerKeyRefs: listRunProviderKeyRefsV1(providers ?? [], { machineId: 'new', own: true }) };
}

/** The Home reads only the person's own keys that are saved here: not one linked to a vault, nor one somebody else shared. */
export async function readKeysHomeCannotHoldInContext(account: LazyActionAccountContext, refs: readonly string[], signal?: AbortSignal): Promise<string[]> {
    const own = refs.length > 0 ? await readSavedSecretValuesInContext(account, refs, undefined, signal) : new Map<string, never>();
    return refs.filter(ref => !own.has(ref) || !own.get(ref)!.sendable);
}

/** This person's own Agents and which version of each saved key they have now. Unreadable is not "deleted", so it fails. */
export async function readOwnAgentVersionSourceInContext(account: LazyActionAccountContext, signal?: AbortSignal): Promise<OwnAgentVersionSourceV1> {
    const [{ catalog }, secrets] = await Promise.all([readAcpCatalogInContext(account, signal), readSavedSecretCatalogMetadataInContext(account, signal)]);
    if (catalog.status !== 'ready' || !secrets.ok) throw createActionExecuteFailureError({
        ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', error: 'ACP_CATALOG_UNAVAILABLE', effectAttempted: false });
    return createOwnAgentVersionSourceV1(catalog.record.definitions, secrets.resources);
}

/** The accounts and own Agents themselves, for a saved start that another person's computer keeps, and which version of each that is. */
export async function readKeptWorkflowSignInsInContext(account: LazyActionAccountContext,
    start: Parameters<ReadKeptWorkflowSignInsV1>[0] & Pick<Parameters<typeof readArmedWorkflowSignInNeedsV1>[0], 'launchProfiles'>, computer: OtherComputer, renewal: boolean, signal?: AbortSignal, keepStartContent = false,
    permissionSettings?: Readonly<Record<string, string>>): ReturnType<ReadKeptWorkflowSignInsV1> {
    const needs = readArmedWorkflowSignInNeedsV1(start);
    const { signIns, accounts } = await readSignInsInContext(account, needs, computer, signal);
    const own = await prepareKeptOwnAgentsV1(needs.startAgentTargets.values(), {
        requiredDefinitionIds: renewal ? undefined : needs.stepAgentDefinitionIds,
        readOwnAgentVersionSource: () => readOwnAgentVersionSourceInContext(account, signal),
        readSavedSecretValues: refs => readSavedSecretValuesInContext(account, refs,
            createSavedSecretComputerInContext(account, computer.custodianAccountId, signal), signal) });
    if (!own.ok) throw createActionExecuteFailureError(own);
    const startContent = await prepareUiWorkflowStartContent(account, computer,
        readKeptWorkflowStartContentProbesV1(start, needs.startAgentTargets.values()), signal, undefined, keepStartContent);
    const birthSignIns = startContent.startContent || startContent.startContentOmissions
        ? { defaultsByAgentTargetKey: {}, accounts: [], ...signIns, ...startContent } : signIns;
    const withPermission = withWorkflowRunPermissionDefaultsV1(birthSignIns, needs.permissionDefaultAgentTargetKeys, permissionSettings);
    return { signIns: withRunOwnAgentsV1(withPermission, own.ownAgents), accounts, ownAgents: own.versions };
}

/** The person's own Agents a Run uses, which that computer can't read, added to its accounts. */
async function withOwnAgentsInContext(account: LazyActionAccountContext, signIns: WorkflowRunSignInsV1 | undefined,
    agentTargets: Iterable<AgentExecutionTargetV1>, required: boolean, { custodianAccountId }: OtherComputer, signal?: AbortSignal): Promise<WorkflowRunSignInsV1 | undefined> {
    const own = await prepareRunOwnAgentsV1(agentTargets, { required,
        readAgentDefinition: async definitionId => {
            const { catalog } = await readAcpCatalogInContext(account, signal);
            return catalog.status === 'ready' ? catalog.record.definitions.find(definition => definition.id === definitionId) ?? null : null;
        },
        readSavedSecretValues: refs => readSavedSecretValuesInContext(account, refs,
            createSavedSecretComputerInContext(account, custodianAccountId, signal), signal),
    });
    if (!own.ok) throw createActionExecuteFailureError(own);
    return withRunOwnAgentsV1(signIns, own.ownAgents);
}

export async function readWorkflowRunSignInsInContext(account: LazyActionAccountContext,
    needs: ReturnType<typeof readWorkflowRunSignInNeedsV1>, computer: OtherComputer, signal?: AbortSignal,
    access: 'full' | 'restricted' | 'plain-restricted' = 'full', permissionSettings?: Readonly<Record<string, string>>): Promise<WorkflowRunSignInsV1 | undefined> {
    // Pressed Restricted Workflow steps start with sealed sign-ins under their installation's step grant.
    const personalNeeds = { ...needs, poolModelChoices: undefined };
    if (access === 'plain-restricted') {
        const { signIns } = await readSignInsInContext(account, personalNeeds, computer, signal);
        if (signIns) assertRunProviderPlacementV1(signIns);
        const refusal = readPressedWorkflowOwnMachineRefusalV1(signIns);
        if (refusal) throw createActionExecuteFailureError({
            ...refusal, error: t('session.startFailure.cause.connected_account_own_machine_required'),
        });
        return withWorkflowRunPermissionDefaultsV1(signIns, needs.permissionDefaultAgentTargetKeys, permissionSettings);
    }
    if (access === 'restricted') {
        const hostedWorkerUseRefusal = { ok: false as const,
            errorCode: 'hosted_worker_use_not_allowed' as const,
            error: 'Choose your own computer with Full access to use this sign-in.', effectAttempted: false as const };
        let chosen: Awaited<ReturnType<typeof readSignInChoicesInContext>>;
        try {
            chosen = await readSignInChoicesInContext(account, personalNeeds, computer.machineId, signal);
        } catch (error) {
            if (isActionExecuteFailure(error) && error.errorCode === CONNECTED_ACCOUNT_NOT_LENDABLE) {
                throw createActionExecuteFailureError(hostedWorkerUseRefusal);
            }
            throw error;
        }
        if (chosen?.accounts.length) throw createActionExecuteFailureError({ ...hostedWorkerUseRefusal,
            details: { service: chosen.accounts[0].service } });
        const signIns = await lendProvidersInContext(account, needs.providerConnectionIds, computer, signal);
        assertRunProviderPlacementV1(signIns);
        return withWorkflowRunPermissionDefaultsV1(signIns.providers
            ? { defaultsByAgentTargetKey: {}, accounts: [], ...signIns } : undefined,
            needs.permissionDefaultAgentTargetKeys, permissionSettings);
    }
    return await withOwnAgentsInContext(account, (await readSignInsInContext(account, needs, computer, signal)).signIns, needs.startAgentTargets.values(), false, computer, signal);
}

/** The same for one background Run. An account that can't be lent stops the start here, by its reason. */
export async function readBackgroundRunSignInsInContext(account: LazyActionAccountContext,
    input: unknown, computer: OtherComputer, signal?: AbortSignal,
    readPoolMember?: ReturnType<typeof createStartPoolReads>['readPoolMember'],
    preparedDefaults?: Record<string, ConnectedServiceBindingsV2>): Promise<WorkflowRunSignInsV1 | undefined> {
    const { signIns } = await readSignInsInContext(account, readBackgroundRunSignInNeedsV1(input), computer, signal, readPoolMember, preparedDefaults);
    const refusal = readBackgroundRunSignInRefusalV1(input, signIns);
    if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: refusal,
        error: refusal === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED ? t('session.startFailure.cause.connected_account_own_machine_required') : refusal, effectAttempted: false });
    assertRunProviderPlacementV1(signIns);
    return await withOwnAgentsInContext(account, signIns, listBackgroundRunOwnAgentTargetsV1(input), true, computer, signal);
}

export async function readInitialReviewRunSignInsInContext(account: LazyActionAccountContext, input: unknown,
    computer: OtherComputer, signal?: AbortSignal, allowAttached = false,
    readPoolMember?: ReturnType<typeof createStartPoolReads>['readPoolMember'],
    preparedDefaults?: Record<string, ConnectedServiceBindingsV2>): Promise<{ reviewer: ReviewEngineReviewerSelectionV1; signIns: WorkflowRunSignInsV1;
      selection: NonNullable<ReturnType<typeof readInitialReviewEngineRunSelectionV1>>['selection'] } | undefined> {
    const choice = readInitialReviewEngineRunSelectionV1(input, { allowAttached });
    if (!choice) return undefined;
    const signIns = allowAttached
        ? await readBackgroundRunSignInsInContext(account, choice.selection, computer, signal, readPoolMember, preparedDefaults) ?? { defaultsByAgentTargetKey: {}, accounts: [] }
        : await readReviewRunSignIns(account, choice.selection, computer, signal, readPoolMember, preparedDefaults);
    return { reviewer: choice.reviewer, selection: choice.selection, signIns };
}

export async function readReviewRunSignIns(account: LazyActionAccountContext, selection: Readonly<{ runnerAgentTarget?: unknown; teamCredentialModel?: unknown }>,
    computer: OtherComputer, signal?: AbortSignal, readPoolMember?: ReturnType<typeof createStartPoolReads>['readPoolMember'],
    preparedDefaults?: Record<string, ConnectedServiceBindingsV2>): Promise<WorkflowRunSignInsV1> {
    const needs = readBackgroundRunSignInNeedsV1(selection);
    const directAgentProvider = readBackgroundRunAgentTargetV1(selection)
        && needs.providerConnectionIds.size > 0;
    if (!selection.runnerAgentTarget && !directAgentProvider && !selection.teamCredentialModel) {
        await readSignInChoicesInContext(account, needs, computer.machineId, signal, readPoolMember, preparedDefaults);
        throw createActionExecuteFailureError({
            ok: false, errorCode: 'requester_agent_credential_isolation_unavailable',
            error: t('reviewWalkthrough.start.chooseOwnAgentSignIn'), effectAttempted: false,
        });
    }
    return await readBackgroundRunSignInsInContext(account, selection, computer, signal, readPoolMember, preparedDefaults)
        ?? { defaultsByAgentTargetKey: {}, accounts: [] };
}
