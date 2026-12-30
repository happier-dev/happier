import { openRunStartChoicesReceiptV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { prepareRestrictedRunStartEnvironmentV1, prepareRestrictedStartContentOmissionsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readWorkflowFullReplayRequestV1, readWorkflowRunMaterializationSourceV1, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { readWorkflowRunLaunchSelectionsV1, readWorkflowRunSignInNeedsV1, readWorkflowStartContentProbesV1 } from '@happier-dev/protocol/workflows/workflowRunLaunchProfilesV1';
import { listRunProviderKeyRefsV1, readRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { readWorkflowRunSavedSourcesV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';

import { readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { readForeignRunLaunchProfile } from '@/sync/api/account/prepareForeignWorkflowLaunch';
import { prepareAccountWorkflowReplaySource, readRunStartChoicesContentRoot } from '@/sync/api/externalActionAccountTransport';
import { readProviderCatalogInContext } from '@/sync/api/account/apiProviderCatalog';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { readUiRequesterRoles } from '@/sync/ops/roles/roleSources';
import { t } from '@/text';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createUiStartToolServerReader } from './readUiStartContentOmissions';
import { createUiStartPromptPorts } from './readUiStartPrompts';
import { readUiStartProjectKey, readUiStartSkillRules } from './readUiStartSkillRules';

type RunStartChoicesRequest = Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides'>;
/** The choice readers check the source themselves. */
type RunChoicesToRead = Readonly<Omit<RunStartChoicesRequest, 'source'> & { source: unknown }>;

/** What the original Run brought: a repeat sends those choices again, not the ones its Workflow would pick today. */
async function readOriginalRunChoices(account: LazyActionAccountContext, request: RunStartChoicesRequest, machineId: string, signal?: AbortSignal): Promise<Readonly<{
    request: RunChoicesToRead;
    signInChoices?: NonNullable<Awaited<ReturnType<typeof prepareAccountWorkflowReplaySource>>>['signInChoices'];
    secretNames?: readonly string[];
}> | undefined> {
    if (request.source.kind !== 'inline' || (!request.source.replay && !request.source.testStep?.seed)) return undefined;
    const contentRoot = await account.resolveAccountMode(signal) === 'e2ee' ? await readRunStartChoicesContentRoot(account, signal) : undefined;
    const original = await prepareAccountWorkflowReplaySource(account, request, machineId, contentRoot, signal);
    const replay = readWorkflowFullReplayRequestV1(request.source);
    if (!replay) return original?.roleOverrides ? { request: { ...request, roleOverrides: original.roleOverrides } } : undefined;
    if (!original) throw new Error('original_run_unavailable');
    const { replacementReview, signInChoices, startChoicesReceipt } = original;
    if (replacementReview) return { request: { source: { kind: 'inline' as const, definition: replacementReview.definition }, inputs: replacementReview.inputs } };
    if (!startChoicesReceipt) return { request, signInChoices, secretNames: [] };
    const { serverId, serverIdentityId, accountId } = account;
    const installationId = resolveServerScopedMachine(storage.getState(), serverId, machineId)?.installationId;
    const sent = contentRoot && serverIdentityId && installationId
        ? openRunStartChoicesReceiptV1(contentRoot, { serverIdentityId, accountId, installationId, runId: replay.runId }, startChoicesReceipt) : null;
    if (!sent) throw new Error('original_run_choices_unavailable');
    // Another round brings them only within its own review.
    const goesAgain = replay.intent !== 'another_round' || sent.some(choice => 'reviewId' in choice);
    return { request, signInChoices, secretNames: goesAgain ? sent.flatMap(choice => 'sources' in choice ? Object.keys(choice.sources) : []) : [] };
}

/**
 * Names what a Restricted Workflow start sends to another person's computer besides its own sign-in, from the readers
 * that prepare the start. It opens no saved key.
 */
export async function readWorkflowRunSignInPurposes(account: LazyActionAccountContext, started: RunStartChoicesRequest,
    { machineId, directory }: Readonly<{ machineId: string; directory?: string | null }>, signal?: AbortSignal): Promise<readonly string[]> {
    const original = await readOriginalRunChoices(account, started, machineId, signal);
    const request: RunChoicesToRead = original?.request ?? started;
    const savedSources = await readWorkflowRunSavedSourcesV1(readWorkflowRunMaterializationSourceV1(started.source),
        artifactId => account.workflowArtifacts.read(artifactId, { signal, prepareRecipientKeys: false }), account.accountId);
    const sources = { request, savedSources };
    const launches = await Promise.all(readWorkflowRunLaunchSelectionsV1(sources).map(async selection => {
        const profile = selection.profileId ? (await readForeignRunLaunchProfile(account, selection.profileId, signal)).profile : undefined;
        // The start itself refuses a Preset or saved secret that can't go.
        if (profile?.ok === false) return { names: [] };
        const prepared = await prepareRestrictedRunStartEnvironmentV1(selection, profile, async () => ({ value: '' }));
        return { names: prepared.ok ? Object.keys(prepared.sources) : [], launchProfile: profile?.launchProfile };
    }));
    const choices = { ...(original?.signInChoices ?? sources), launchProfiles: launches.flatMap(({ launchProfile }) => launchProfile ? [launchProfile] : []) };
    const { roleIds } = readWorkflowRunSignInNeedsV1(choices);
    const roles = roleIds.size > 0 ? await readUiRequesterRoles(account, signal, roleIds) : undefined;
    const needs = readWorkflowRunSignInNeedsV1({ ...choices, roles });
    const prompts = createUiStartPromptPorts(account, signal);
    const readTools = createUiStartToolServerReader(account, machineId, false, signal);
    // The shared preparation counts a list it can't read as left behind. Nothing of it goes along, so it isn't named.
    const unread = new Set<string>();
    const reads = async <Value>(kind: string, read: () => Promise<Value>) => {
        const value = await read().catch(() => null);
        if (value === null) unread.add(kind);
        return value;
    };
    const [snapshot, content] = await Promise.all([
        needs.providerConnectionIds.size > 0 ? readProviderCatalogInContext(account, signal) : null,
        prepareRestrictedStartContentOmissionsV1(readWorkflowStartContentProbesV1({ ...sources,
            agentTargets: needs.startAgentTargets.values(), cwd: directory ?? undefined }), machineId, {
            ...prompts,
            readAccountPrompts: async () => await reads('prompt_library', prompts.readAccountPrompts) ?? [],
            readSkillRules: () => reads('skill', () => readUiStartSkillRules(account, machineId, signal)),
            readProjectKey: folder => readUiStartProjectKey(account, machineId, folder, signal),
            readGitIdentity: async () => null,
            toolServers: target => {
                const tools = readTools(target);
                return { ...tools, readCatalog: () => reads('mcp_server', tools.readCatalog) };
            },
        }),
    ]);
    signal?.throwIfAborted();
    account.assertCurrent();
    const providers = snapshot ? readRunProvidersV1(needs.providerConnectionIds, { snapshot,
        definitions: readAccountProviderDeclarations({ kind: 'account' }), computer: { kind: 'machine', machineId } }) : [];
    const goes = (kind: NonNullable<typeof content>[number]) => content?.includes(kind) === true && !unread.has(kind);
    return [...new Set([
        ...providers.flatMap(provider => 'refusal' in provider.content || listRunProviderKeyRefsV1([provider], { machineId, own: false }).length === 0
            ? [] : provider.content.catalog.connections.map(({ displayName }) => displayName)),
        ...(original?.secretNames ?? []),
        ...launches.flatMap(({ names }) => names),
        ...(goes('skill') ? [t('capabilities.notice.openSkills')] : []),
        ...(goes('mcp_server') ? [t('capabilities.notice.openMcp')] : []),
        ...(goes('prompt_library') ? [t('capabilities.notice.prompts')] : []),
    ])];
}
