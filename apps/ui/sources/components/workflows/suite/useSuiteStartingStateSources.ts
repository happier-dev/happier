import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import type { MachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { isProjectServiceDeclarationTargetIdV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { resolveWorkspaceSubpathV1 } from '@happier-dev/protocol/workspaces';
import type { ProjectDefinitionDetectionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { browserProfileName } from '@/components/browser/profile/BrowserProfileStatus';
import { readSavedBrowserProfiles } from '@/components/browser/profile/readSavedBrowserProfiles';
import { buildPreviewBranchReadInput, previewBranchTargets, readDeploymentBranchPage } from '@/components/projects/deployments/previewDatabaseBranches';
import { readProjectEffectiveDefinition } from '@/components/projects/projectSetup/projectEffectiveDefinition';
import { createProjectManifestActionClient } from '@/components/projects/projectSetup/projectManifestActionClient';
import { describeProjectCommandSource, findProjectInvocation } from '@/components/projects/projectSetup/projectScriptPresentation';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { buildLocalServiceLauncherStartRequest } from '@/components/sessions/localServices/launcherStartAction';
import { writeNewSessionAuthoringDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { includeSkillInNewSessionDraft } from '@/components/sessions/new/newSessionDraftSkill';
import { applyNewSessionDraftSeedV1 } from '@/components/sessions/new/newSessionDraftSeed';
import { navigateToNewSessionSeedPage } from '@/components/sessions/new/newSessionSeedNavigation';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import { selectLocalServiceLaunchTargets } from '@/sync/domains/local/services/launch';
import { fetchLocalServiceLauncherSnapshotViaMachineRpc } from '@/sync/domains/local/services/launch/machineRpc';
import { getLocalServiceLauncherState, readLocalServiceLauncherStore, subscribeLocalServiceLauncherStore } from '@/sync/domains/local/services/launch/sharedStore';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { readPluginAccountAvailability, usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { storage } from '@/sync/domains/state/storage';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { SUITE_BRANCH_PLUGIN_ID } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { workspaceReadFile, workspaceStatFile, workspaceWriteFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { decodeWorkspaceFileText } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { HappyError } from '@/utils/errors/errors';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { requestOpenResource } from '@/utils/url/openResource';

import type { SuiteDatabaseChoice, SuitePlace, SuiteRead, SuiteScriptChoice, SuiteStartingStateSources } from './suiteStartingStateSources';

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
    // Other platforms make branches for previews too; a suite's steps only know this one.
    const found = details.flatMap(detail => !detail.ok ? [] : previewBranchTargets(declared.declarations, detail.value)
        .filter(({ targetLink: { source } }) => source.kind === 'plugin' && source.contribution.pluginId === SUITE_BRANCH_PLUGIN_ID)
        .map(target => ({ target, readable: detail.value.content !== null })));
    const targets = found.flatMap(({ target, readable }) => readable ? [target] : []);
    if (targets.length === 0) {
        // "No database yet" is only true when every Environment could be read.
        const unread = details.find(detail => !detail.ok);
        if (unread && !unread.ok) throw unavailable(unread.failure.code);
        if (found.length > 0) throw unavailable('deployment_access_denied');
    }
    // An Environment names its links only by id; the name a person gave the database is on the link's own document.
    const links = targets.map(target => target.targetLink).filter(hasDeploymentArtifactContentV1);
    const opened = links.length === 0 ? null : await transport.readTargetLinks(lifetime.scope, links, { signal });
    if (opened && !opened.ok) throw unavailable(opened.failure.code);
    const names = new Map(opened?.value.map(row => [row.targetLink.id, row.title]));
    return targets.map(({ targetLink, title }) => ({ environmentId: targetLink.environmentId, targetLinkId: targetLink.id, name: names.get(targetLink.id) || title, platform: title }));
}

async function readDatabaseParents(lifetime: ServerAccountScopeLifetime,
    choice: Parameters<SuiteStartingStateSources['readDatabaseParents']>[0], signal: AbortSignal): ReturnType<SuiteStartingStateSources['readDatabaseParents']> {
    const { createDeploymentReadTransport } = await import('@/components/projects/deployments/deploymentReadTransport');
    const { createDeploymentActions, deploymentControllerActionTarget } = await import('@/components/projects/deployments/deploymentActions');
    const transport = createDeploymentReadTransport(lifetime);
    const [detail, declared] = await Promise.all([
        transport.readEnvironment(lifetime.scope, choice.environmentId, { signal }),
        readPluginAccountAvailability(lifetime.scope).ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' }),
    ]);
    if (!detail.ok) throw unavailable(detail.failure.code);
    if (declared.kind !== 'available') throw unavailable(declared.code);
    const target = previewBranchTargets(declared.declarations, detail.value).find(row => row.targetLink.id === choice.targetLinkId);
    if (!target) throw unavailable('deployment_unavailable');
    if (!hasDeploymentArtifactContentV1(target.targetLink)) throw unavailable('credential_unavailable');
    const opened = await transport.readTargetLinks(lifetime.scope, [target.targetLink], { signal });
    if (!opened.ok) throw unavailable(opened.failure.code);
    const [link] = opened.value;
    const input = link && buildPreviewBranchReadInput(detail.value, link);
    if (!input) throw unavailable('credential_unavailable');
    const result = await createDeploymentActions(lifetime).invokePlatformAction(target.actionId,
        { ...input, ...(choice.cursor ? { cursor: choice.cursor } : {}) },
        { signal, externalActionTarget: deploymentControllerActionTarget(detail.value.environment.controllerMachineId) });
    const page = readDeploymentBranchPage(result);
    if (!page) throw unavailable('provider_response_invalid');
    return { linkedParentId: input.providerIdentity.providerEnvironment, ...page };
}

type StartingStateSources = SuiteStartingStateSources & Readonly<{
    readProjectScripts: SuiteRead<Readonly<{
        named: readonly SuiteScriptChoice[];
        detected: ProjectDefinitionDetectionV1['entries'];
    }>>;
}>;

/** The live reads of a suite's pickers; `databases` keeps the plugins that can branch one at hand. Null while nobody chose the computer and folder the suite runs in. */
export function useSuiteStartingStateSources(place: SuitePlace | null, accountLifetime: ServerAccountScopeLifetime | null | undefined, databases: boolean): StartingStateSources | null {
    const serverId = place?.serverId ?? null;
    const machineId = place?.machineId ?? null;
    const directory = place?.directory.trim() || null;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    usePluginAccountAvailabilityDemand(binding?.scope ?? null, databases);
    const { executeValue } = useMountedActionExecution(serverId);
    const machineName = useMachineDisplayNamesById([machineId ?? undefined], { serverId: serverId ?? undefined })[machineId ?? ''] ?? null;
    return React.useMemo((): StartingStateSources | null => {
        if (serverId === null || machineId === null || directory === null || !binding) return null;
        const filesystemScope = { machineId, rootPath: directory, serverId };
        const readProjectText = async (path: string, signal: AbortSignal) => {
            const file = await workspaceReadFile(filesystemScope, path, { wholeFile: true, signal });
            if (!file.success) {
                const code = file.errorCode ?? file.error;
                const machine = storage.getState().machines[machineId];
                // These refusals name no computer; its presence says whether it is off.
                if ((code === 'target_unavailable' || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) && machine && isMachineOnline(machine) === false) {
                    throw new HappyError(t('common.requestFailed'), true, { code: 'target_unavailable', details: { machineDisplayName: machineName,
                        diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } satisfies MachineAvailabilityDiagnosticV1 } });
                }
                throw unavailable(code);
            }
            const decoded = await decodeWorkspaceFileText(file.content);
            if (decoded.kind !== 'text') throw unavailable(decoded.kind);
            return decoded;
        };
        const readWorkspaceRef = () => {
            const rows = readCurrentProjectAccountRows(storage.getState());
            if (!rows || !areServerAccountScopesEqual(rows.scope, binding.scope)) return undefined;
            const id = resolveWorkflowProjectWorkspaceRefId({ machineId, directory, serverId: binding.scope.serverId, workspaceRefs: rows.workspaceRefs });
            return rows.workspaceRefs.find(ref => ref.id === id);
        };
        const inspectProject = async (signal: AbortSignal) => {
            const workspaceId = readWorkspaceRef()?.id;
            if (workspaceId === undefined) return null;
            const inspection = await createProjectManifestActionClient({ workspace: { serverId: binding.scope.serverId, workspaceId, machineId, rootPath: directory },
                expectedAccountId: binding.scope.accountId, signal }).inspect({ kind: 'scripts' });
            const definition = readProjectEffectiveDefinition(inspection);
            if (definition.kind !== 'available') throw unavailable(definition.code);
            return { inspection, manifest: definition.value.effectiveManifest };
        };
        const readProjectScripts: StartingStateSources['readProjectScripts'] = async signal => {
            const project = await inspectProject(signal);
            if (!project) return { named: [], detected: [] };
            const { inspection, manifest } = project;
            const named = Object.entries(manifest?.scripts ?? {}).map(([name, script]) => {
                const described = describeProjectCommandSource(script.source, findProjectInvocation(inspection, script.source));
                return { name, command: described.command, source: described.badge };
            });
            // The Scripts inspection already projects the detected scripts shown on the Project page.
            return { named, detected: inspection.detection.entries };
        };
        const readServiceTargets = async () => {
            const key = { machineId, serverId, scope: 'workspace', workspaceRoot: directory, accountId: binding.scope.accountId, credentialKey: binding.credentialKey } as const;
            // The shared launcher feed answers while somebody follows it.
            const release = subscribeLocalServiceLauncherStore(key, () => {});
            try {
                await readLocalServiceLauncherStore(key);
                const state = getLocalServiceLauncherState(key);
                if (state.refreshError !== null) throw unavailable(state.refreshError);
                return selectLocalServiceLaunchTargets(state);
            } finally { release(); }
        };
        const readCheckoutRoot: SuiteStartingStateSources['readCheckoutRoot'] = async signal => {
            const { machineScmStatusSnapshot } = await import('@/sync/ops/scm/machineScm');
            const status = await machineScmStatusSnapshot(machineId, { cwd: directory, detail: 'facts' },
                { serverId, accountId: binding.scope.accountId, signal });
            if (!status.success && status.errorCode === SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY) return null;
            if (!status.success) throw unavailable(status.errorCode ?? SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED);
            const repo = 'snapshot' in status ? status.snapshot?.repo : undefined;
            if (repo?.isRepo === false) return null;
            const root = repo?.rootPath;
            if (!root) throw unavailable(SCM_OPERATION_ERROR_CODES.REPOSITORY_REFRESH_FAILED);
            return root;
        };
        return {
            get context() {
                const workspaceId = readWorkspaceRef()?.id;
                return workspaceId === undefined ? {} : { workspace: { kind: 'literal' as const, value: { serverId: binding.scope.serverId, workspaceId, machineId, rootPath: directory } } };
            },
            machineId, machineName,
            get directory() { return formatPathRelativeToHome(directory, storage.getState().machines[machineId]?.metadata?.homeDir ?? undefined); },
            accountLifetime,
            readProjectVariables: async signal => {
                const requirements = (await inspectProject(signal))?.manifest?.environmentVariables ?? [];
                return {
                    secrets: requirements.filter(requirement => requirement.kind === 'secret').map(requirement => requirement.name),
                    config: requirements.filter(requirement => requirement.kind === 'config').map(requirement => requirement.name),
                };
            },
            readSavedSecrets: async signal => {
                const { readSavedSecretCatalogLabelsInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
                const account = await captureLazyActionAccountContext(serverId, signal, undefined, binding.scope);
                try {
                    const catalog = await readSavedSecretCatalogLabelsInContext(account, signal);
                    if (!catalog.ok) throw unavailable(homeDomainFailureCode(catalog.failure));
                    return catalog.resources.flatMap(entry => 'ref' in entry && entry.capabilities.use && entry.materialStatus === 'ready'
                        ? [{ name: entry.name ?? t('secrets.catalog.unavailableName'), secret: { ref: entry.ref, ...(entry.source === 'shared_resource' && entry.revision !== null ? { revision: entry.revision } : {}) } }]
                        : []);
                } finally { account.dispose(); }
            },
            readProjectScripts,
            readScripts: async signal => (await readProjectScripts(signal)).named,
            readServices: async () => (await readServiceTargets()).filter(target => target.actions.includes('start')).map(target => ({
                id: target.id, name: target.title, command: target.commandPreview ?? null,
                input: Object.fromEntries(Object.entries(buildLocalServiceLauncherStartRequest({ target, machineId }))
                    .map(([name, value]) => [name, { kind: 'literal', value }])) as WorkflowActionLeafV1['input'],
            })),
            // One that runs already can't be started, but it is there to take what the app sends.
            readProjectServices: async () => (await readServiceTargets()).filter(target => isProjectServiceDeclarationTargetIdV1(target.id))
                .map(target => ({ id: target.id, name: target.title, command: target.commandPreview ?? null })),
            readDatabaseServices: async signal => {
                const [targets, project] = await Promise.all([readServiceTargets(), inspectProject(signal)]);
                return targets.flatMap(target => {
                    const service = target.declaration?.selection;
                    if (!service) return [];
                    const source = service.kind === 'native' ? service.source : project?.manifest?.services?.[service.name]?.source;
                    return source?.kind === 'native' && source.tool === 'compose' ? [{ id: target.id, name: target.title, command: target.commandPreview ?? null, service }] : [];
                });
            },
            readServiceReadyUrl: async targetId => {
                const target = (await readServiceTargets()).find(candidate => candidate.id === targetId);
                return target?.readiness === 'ready' ? target.endpointUrl ?? null : null;
            },
            readSignIns: async () => (await readSavedBrowserProfiles(executeValue, machineId)).filter(profile => profile.storageMode === 'user')
                .map(profile => ({ profileId: profile.profileId, name: browserProfileName(profile) })),
            importSignIns: async ({ profile, ...page }) => {
                const { importSuiteSignIns } = await import('@/components/browser/profile/importSuiteSignIns');
                return importSuiteSignIns({ ...page, scope: binding.scope, machineId, profile: { profileId: profile.profileId, profileName: profile.name } });
            },
            readRunDatabaseVariables: async signal => {
                const result = await fetchLocalServiceLauncherSnapshotViaMachineRpc({
                    machineId, serverId, accountId: binding.scope.accountId,
                    scope: 'workspace', workspaceRoot: directory, projection: 'run_database_sources', signal,
                });
                if (!result.ok) throw unavailable(result.reasonCode ?? result.reason);
                return Object.fromEntries(result.snapshot.targets.flatMap(target => target.runDatabaseVariables === undefined
                    ? [] : [[target.id, target.runDatabaseVariables] as const]));
            },
            readDatabases: signal => readAccountDatabases(binding, readWorkspaceRef()?.source?.sourceId, signal),
            readFile: readProjectText,
            writeRecordingFile: (path, text, expectedHash) =>
                workspaceWriteFile(filesystemScope, path, text, expectedHash, { accountId: binding.scope.accountId }),
            chooseFile: async () => {
                const root = resolveAbsolutePath(directory, storage.getState().machines[machineId]?.metadata?.homeDir ?? undefined);
                const path = await openMachinePathBrowserModal({ machineId, serverId, rootDirectoryPath: root, selectionMode: 'file', title: t('workflowSuites.start.answersFile') });
                return path === null ? null : resolvePathRelativeToRoot({ path, root, preservePathSpelling: true });
            },
            readCheckoutRoot,
            readRecordingHash: async (path, signal) => {
                const file = await workspaceStatFile(filesystemScope, path, { includeContentHash: true, signal });
                if (!file.success) throw unavailable(file.errorCode ?? file.error);
                if (!file.exists) return 'absent';
                if (!file.contentHash) throw unavailable('file_hash_unavailable');
                return file.contentHash;
            },
            readRecordingCommit: async (path, signal) => {
                const absolute = resolveWorkspaceSubpathV1(directory, path);
                if (!absolute.ok) throw unavailable(absolute.reason);
                const root = await readCheckoutRoot(signal);
                if (root === null) return null;
                const repositoryPath = resolvePathRelativeToRoot({ path: absolute.path, root, preservePathSpelling: true });
                if (!repositoryPath || repositoryPath === '.') throw unavailable('outside_root');
                const { fetchWorkspaceFileAtRevision } = await import('@/scm/files/fetchWorkspaceFileAtRevision');
                const [file, committed] = await Promise.all([
                    readProjectText(path, signal),
                    fetchWorkspaceFileAtRevision({ scope: filesystemScope, path: repositoryPath, selector: { side: 'before', area: 'included' }, signal }),
                ]);
                if (!committed.success && committed.errorCode === SCM_OPERATION_ERROR_CODES.NOT_FOUND) return false;
                if (!committed.success) throw unavailable(committed.errorCode);
                return file.hash === committed.sha256;
            },
            openRecordingCommit: async path => {
                const workspaceId = readWorkspaceRef()?.id;
                return workspaceId !== undefined && await requestOpenResource({ kind: 'workspace_source_control', machineId, workspaceId, folderPath: path }, { accountScope: binding.scope });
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
            readDatabaseParents: (choice, signal) => readDatabaseParents(binding, choice, signal),
        };
    }, [accountLifetime, binding, directory, executeValue, machineId, machineName, serverId]);
}
