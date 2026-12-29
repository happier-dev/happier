import { getAgentCore } from '@happier-dev/agents';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { ScmGitIdentitySchema } from '@happier-dev/protocol/scm/gitIdentity';
import { prepareRestrictedWorkflowStartContentV1, type prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { createSavedSecretComputerInContext, readSavedSecretValuesInContext, readSelectedSavedSecretRevisionsInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readMcpServerCatalogInContext } from '@/sync/api/account/apiMcpServerCatalog';
import { readStartProjectContentOnDevice, readStartProjectOnDevice } from '@/sync/api/projects/projectRequestDevice';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createUiStartPromptPorts } from './readUiStartPrompts';
import { readUiStartProjectKey, readUiStartSkillRules } from './readUiStartSkillRules';

export function createUiStartToolServerReader(account: LazyActionAccountContext, machineId: string, canStart: boolean, signal?: AbortSignal) {
    let catalog: ReturnType<typeof readMcpServerCatalogInContext> | undefined;
    return (agentTarget: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput']['agentTarget']) => {
        const agentId = agentTarget ? resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) : null;
        return { machineId, agentId, canStart,
            agentAcceptsUserMcp: agentId !== null && agentReceivesUserMcpServersV1(getAgentCore(agentId)?.tools.delivery),
            readCatalog: async () => {
                const snapshot = await (catalog ??= readMcpServerCatalogInContext(account, signal));
                return snapshot.status === 'ready' ? { ...snapshot.catalog, strictMode: false } : null;
            } };
    };
}

export function readUiStartGitIdentity(raw: unknown) {
    const identity = readRecord(raw).scmGitIdentity;
    return identity == null ? null : ScmGitIdentitySchema.parse(identity);
}

export function createUiRunStartContentPorts(account: LazyActionAccountContext,
    { machineId, custodianAccountId }: Readonly<{ machineId: string; custodianAccountId: string }>, signal?: AbortSignal,
    readGitIdentity = async () => readUiStartGitIdentity((await account.readRawSettingsSnapshot()).raw)) {
    const computer = createSavedSecretComputerInContext(account, custodianAccountId, signal);
    return {
        ...createUiStartPromptPorts(account, signal),
        readSkillRules: () => readUiStartSkillRules(account, machineId, signal),
        readProjectKey: (directory: string) => readUiStartProjectKey(account, machineId, directory, signal),
        readStartProject: (directory: string) => readStartProjectOnDevice(account, { machineId, computer }, directory, signal),
        readProjectContent: (directory: string) => readStartProjectContentOnDevice(account, machineId, directory, signal),
        readGitIdentity,
        toolServers: createUiStartToolServerReader(account, machineId, true, signal),
        readSavedSecretRevisions: (ids: readonly string[]) => readSelectedSavedSecretRevisionsInContext(account, ids, signal),
        readSavedSecretValues: (refs: readonly string[]) => readSavedSecretValuesInContext(account, refs, computer, signal),
        readSkillArtifact: (skillId: string, own?: true) => account.workflowArtifacts.read(skillId, {
            signal, prepareRecipientKeys: false, ...(own ? { ownLibraryItemIds: new Set([skillId]) } : {}),
        }),
    };
}

export function prepareUiWorkflowStartContent(account: LazyActionAccountContext,
    computer: Parameters<typeof createUiRunStartContentPorts>[1], starts: Parameters<typeof prepareRestrictedWorkflowStartContentV1>[0],
    signal?: AbortSignal, readGitIdentity?: Parameters<typeof createUiRunStartContentPorts>[3], keepStartContent = false) {
    return prepareRestrictedWorkflowStartContentV1(starts, computer.machineId,
        createUiRunStartContentPorts(account, computer, signal, readGitIdentity), keepStartContent);
}
