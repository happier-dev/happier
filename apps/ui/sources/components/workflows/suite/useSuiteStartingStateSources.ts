import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { browserProfileName } from '@/components/browser/profile/BrowserProfileStatus';
import { readSavedBrowserProfiles } from '@/components/browser/profile/readSavedBrowserProfiles';
import { previewBranchTargets } from '@/components/projects/deployments/previewDatabaseBranches';
import { readProjectEffectiveDefinition } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { createProjectManifestActionClient } from '@/components/projects/projectSetup/projectManifestActionClient';
import { describeProjectCommandSource, findProjectInvocation } from '@/components/projects/projectSetup/projectScriptPresentation';
import { buildLocalServiceLauncherStartRequest } from '@/components/sessions/localServices/launcherStartAction';
import { writeNewSessionAuthoringDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { includeSkillInNewSessionDraft } from '@/components/sessions/new/newSessionDraftSkill';
import { applyNewSessionDraftSeedV1 } from '@/components/sessions/new/newSessionDraftSeed';
import { navigateToNewSessionSeedPage } from '@/components/sessions/new/newSessionSeedNavigation';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch';
import { getLocalServiceLauncherState, readLocalServiceLauncherStore, subscribeLocalServiceLauncherStore } from '@/sync/domains/local/services/launch/sharedStore';
import { readPluginAccountAvailability, usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage } from '@/sync/domains/state/storage';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { workspaceReadFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { decodeWorkspaceFileText } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import type { SuiteDatabaseChoice, SuitePlace, SuiteStartingStateSources } from './suiteStartingStateSources';

const TEST_DATA_SKILL = pluginSkillIdV1({ pluginId: 'happier.qa', localId: 'qa-test-data' });
const unavailable = (code: string) => new HappyError(t('common.requestFailed'), true, { code });

async function readAccountDatabases(lifetime: ServerAccountScopeLifetime, projectSourceId: string | undefined, signal: AbortSignal): Promise<readonly SuiteDatabaseChoice[]> {
    const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
    const transport = createDeploymentReadTransport(lifetime);
    const declared = await readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' });
    if (declared.kind !== 'available') throw unavailable(declared.code);
    const environmentIds: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await transport.readEnvironmentNames(lifetime.scope, { cursor }, { signal });
        if (!page.ok) throw unavailable(page.failure.code);
        environmentIds.push(...page.value.items.flatMap(item => projectSourceId !== undefined && item.projectSourceId !== projectSourceId ? [] : [item.id]));
        cursor = page.value.nextCursor ?? undefined;
    } while (cursor !== undefined);
    const details = await Promise.all(environmentIds.map(id => transport.readEnvironment(lifetime.scope, id, { signal })));
    const targets = details.flatMap(detail => !detail.ok || detail.value.content === null ? [] : previewBranchTargets(declared.declarations, detail.value));
    // An Environment names its links only by id; the name a person gave the database is on the link's own document.
    const links = targets.map(target => target.targetLink).filter(hasDeploymentArtifactContentV1);
    const opened = links.length === 0 ? null : await transport.readTargetLinks(lifetime.scope, links, { signal });
    if (opened && !opened.ok) throw unavailable(opened.failure.code);
    const names = new Map(opened?.value.map(row => [row.targetLink.id, row.title]));
    return targets.map(({ targetLink, title }) => ({ environmentId: targetLink.environmentId, targetLinkId: targetLink.id, name: names.get(targetLink.id) || title, platform: title }));
}

/** The live reads of a suite's pickers; `databases` keeps the plugins that can branch one at hand. Null while nobody chose the computer and folder the suite runs in. */
export function useSuiteStartingStateSources(place: SuitePlace | null, accountLifetime: ServerAccountScopeLifetime | null | undefined, databases: boolean): SuiteStartingStateSources | null {
    const serverId = place?.serverId ?? null;
    const machineId = place?.machineId ?? null;
    const directory = place?.directory.trim() || null;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    usePluginAccountAvailabilityDemand(binding?.scope ?? null, databases);
    const { executeValue } = useMountedActionExecution(serverId);
    const machineName = useMachineDisplayNamesById([machineId ?? undefined], { serverId: serverId ?? undefined })[machineId ?? ''] ?? null;
    return React.useMemo((): SuiteStartingStateSources | null => {
        if (serverId === null || machineId === null || directory === null || !binding) return null;
        const readWorkspaceRef = () => {
            const rows = readCurrentProjectAccountRows(storage.getState());
            if (!rows || !areServerAccountScopesEqual(rows.scope, binding.scope)) return undefined;
            const id = resolveWorkflowProjectWorkspaceRefId({ machineId, directory, serverId: binding.scope.serverId, workspaceRefs: rows.workspaceRefs });
            return rows.workspaceRefs.find(ref => ref.id === id);
        };
        return {
            get context() {
                const workspaceId = readWorkspaceRef()?.id;
                return workspaceId === undefined ? {} : { workspace: { kind: 'literal' as const, value: { serverId: binding.scope.serverId, workspaceId, machineId, rootPath: directory } } };
            },
            machineName,
            get directory() { return formatPathRelativeToHome(directory, storage.getState().machines[machineId]?.metadata?.homeDir ?? undefined); },
            accountLifetime,
            readScripts: async signal => {
                const workspaceId = readWorkspaceRef()?.id;
                // A folder that is no project of the Home declares no scripts.
                if (workspaceId === undefined) return [];
                const inspection = await createProjectManifestActionClient({ workspace: { serverId: binding.scope.serverId, workspaceId, machineId, rootPath: directory },
                    expectedAccountId: binding.scope.accountId, signal }).inspect({ kind: 'scripts' });
                const definition = readProjectEffectiveDefinition(inspection);
                if (definition.kind !== 'available') throw unavailable(definition.code);
                return Object.entries(definition.value.effectiveManifest?.scripts ?? {}).map(([name, script]) => {
                    const described = describeProjectCommandSource(script.source, findProjectInvocation(inspection, script.source));
                    return { name, command: described.command, source: described.badge };
                });
            },
            readServices: async () => {
                const key = { machineId, serverId, scope: 'workspace', workspaceRoot: directory, accountId: binding.scope.accountId, credentialKey: binding.credentialKey } as const;
                // The shared launcher feed answers while somebody follows it.
                const release = subscribeLocalServiceLauncherStore(key, () => {});
                try {
                    await readLocalServiceLauncherStore(key);
                    const state = getLocalServiceLauncherState(key);
                    if (state.refreshError !== null) throw unavailable(state.refreshError);
                    return selectLocalServiceLaunchTargets(state).filter(target => target.actions.includes('start')).map(target => ({
                        id: target.id, name: target.title, command: target.commandPreview ?? null,
                        input: Object.fromEntries(Object.entries(buildLocalServiceLauncherStartRequest({ target, machineId }))
                            .map(([name, value]) => [name, { kind: 'literal', value }])) as WorkflowActionLeafV1['input'],
                    }));
                } finally { release(); }
            },
            readSignIns: async () => (await readSavedBrowserProfiles(executeValue, machineId)).filter(profile => profile.storageMode === 'user')
                .map(profile => ({ profileId: profile.profileId, name: browserProfileName(profile) })),
            readDatabases: signal => readAccountDatabases(binding, readWorkspaceRef()?.source?.sourceId, signal),
            readFile: async (path, signal) => {
                const file = await workspaceReadFile({ machineId, rootPath: directory, serverId }, path, { wholeFile: true, signal });
                if (!file.success) throw unavailable(file.errorCode ?? file.error);
                const decoded = await decodeWorkspaceFileText(file.content);
                if (decoded.kind !== 'text') throw unavailable(decoded.kind);
                return decoded.text;
            },
            writeTestData: async request => {
                await sync.prepareAuthoringMemory(binding);
                if (!binding.isCurrent()) return false;
                let navigation: Promise<boolean> | undefined;
                await openSessionAuthoringSeed({
                    scope: binding.scope, accountLifetime: binding, isCurrent: binding.isCurrent,
                    seed: { placement: { kind: 'exactTarget', serverId, machineId, directory } },
                    navigateToNewSession: input => {
                        const included = includeSkillInNewSessionDraft({ scope: binding.scope, draftId: input.draftId, skillId: TEST_DATA_SKILL });
                        writeNewSessionAuthoringDraftToRepository({ scope: binding.scope, draftId: input.draftId,
                            draft: applyNewSessionDraftSeedV1({ seed: { prompt: { text: request, mode: 'replace' } }, existingDraft: included, updatedAt: included.updatedAt }) });
                        navigation = navigateToNewSessionSeedPage(input, binding.scope, binding.isCurrent);
                    },
                });
                return navigation !== undefined && await navigation;
            },
        };
    }, [accountLifetime, binding, directory, executeValue, machineId, machineName, serverId]);
}
