import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ScmCredentialFreeRepositorySelectorV1 } from '@happier-dev/protocol/scm/repositoryClone';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { SessionProjectFilesSourceV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { ProjectsListOutputV1Schema } from '@happier-dev/protocol/projects/projectListProjectionV1';
import { MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1, ManagedGitHubAppCloneSourcesOutputV1Schema,
    type GitHubAppCloneSelectionV1 } from '@happier-dev/protocol/identity/githubApps';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmCredentialFreeRepositorySelectorV1Schema } from '@happier-dev/protocol/scm/repositoryClone';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryResultV1Schema,
    GITHUB_SCM_HOSTING_PROVIDER_ID } from '@happier-dev/plugins-scm-github/repository-directory';
import { SelectionList, resolvePopoverSelectionListHeightBehavior, type SelectionListSectionDescriptor, type SelectionListStep } from '@/components/ui/selectionList';
import { SelectionListSectionFailure } from '@/components/ui/selectionList/selectionListSectionFailure';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useActiveServerAccountScope, useLaunchSelectionMachines, useProfile } from '@/sync/store/hooks';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import { presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { useProjectSources } from '@/components/projects/sources/useProjectSources';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { isManagedWorkspaceRefV2, type MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useProjectSourceAddress, useProjectSourceAddressRefusalText } from '@/components/projects/sources/useProjectSourceAddress';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { cloudCodePickerSections } from './cloudCodePickerModel';

export type CloudCodeRepositoryChoice = Readonly<{
    id: string;
    label: string;
    subtitle?: string;
    source: ScmCredentialFreeRepositorySelectorV1;
    branch: string | null;
    gitAccount?: QualifiedConnectedAccountRef;
    gitHubApp?: GitHubAppCloneSelectionV1;
}>;
export type CloudCodeFolderChoice = Readonly<{ id: string; label: string; subtitle?: string; source: SessionProjectFilesSourceV1;
    workspaceRef: Pick<MachineWorkspaceRefV1, 'id' | 'serverId' | 'machineId' | 'rootPath'> }>;

/** Host-owned repository data and effects; New Session and Workflow use the same Code picker. */
export type CloudCodePickerProps = Readonly<{
    /** The selected Home's exact Account; without it no personal repository is queried. */
    scope?: ServerAccountScope | null;
    projects: readonly CloudCodeRepositoryChoice[];
    folders?: readonly CloudCodeFolderChoice[];
    githubAccounts?: readonly Readonly<{ accountLabel: string; repositories: readonly CloudCodeRepositoryChoice[]; loading?: boolean; failure?: boolean; onRetry?: () => void }>[];
    selected: Readonly<{ source: ScmCredentialFreeRepositorySelectorV1; branch: string;
        gitAccount?: QualifiedConnectedAccountRef; gitHubApp?: GitHubAppCloneSelectionV1 }> | null;
    selectedFolder?: SessionProjectFilesSourceV1 | null;
    noFolderSelected?: boolean;
    onSelectRepository: (choice: CloudCodeRepositoryChoice) => void;
    onSelectFolder?: (choice: CloudCodeFolderChoice) => void;
    onChangeBranch: (branch: string) => void;
    onSelectNoFolder?: () => void;
}>;

const styles = StyleSheet.create((theme) => ({
    branch: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default },
    branchInput: { color: theme.colors.input.text, backgroundColor: theme.colors.input.background,
        borderColor: theme.colors.border.default, borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s8 },
}));

type PickerRenderProps = CloudCodePickerProps & Readonly<{ maxHeight: number; onRequestClose: () => void }>;

function directoryFailure(code: string | undefined) {
    const cause = code ?? 'repository_directory_unavailable';
    return new SelectionListSectionFailure({ hint: t('errors.errorWithCode', { message: t('common.error'), code: cause }), causeKey: cause });
}

function CloudCodeAddressEntry(props: Readonly<{ scope: ServerAccountScope; onResolved: (choice: CloudCodeRepositoryChoice) => void }>) {
    const [address, setAddress] = React.useState('');
    const onResolved = React.useCallback((source: ScmCredentialFreeRepositorySelectorV1) => props.onResolved({
        id: `address:${source.repository.nameWithOwner}`, label: source.repository.nameWithOwner,
        source, branch: source.repository.defaultBranch ?? null,
    }), [props]);
    const resolution = useProjectSourceAddress(props.scope, onResolved);
    const refusal = useProjectSourceAddressRefusalText(props.scope.serverId, resolution);
    return <View style={styles.branch}><TextInput accessibilityLabel={t('projects.sources.address')}
        value={address} onChangeText={value => { setAddress(value); resolution.resolveAsTyped(value); resolution.withdrawRefusal(); }}
        onSubmitEditing={() => { void resolution.resolve(address); }}
        placeholder={t('projects.sources.address')} style={styles.branchInput} returnKeyType="go" />
        {refusal ? <Text>{refusal}</Text> : null}</View>;
}

function ScopedCloudCodeSelectionContent(props: PickerRenderProps & Readonly<{ activeScope: ServerAccountScope; profileMatchesTarget: boolean }>) {
    const { state } = useProjectSources(props.activeScope);
    const workspaceRefs = useProjectAccountWorkspaceRefs(Boolean(props.onSelectFolder && props.profileMatchesTarget));
    const machines = useLaunchSelectionMachines(true, Boolean(props.onSelectFolder));
    const projects = React.useMemo(() => state.rows.flatMap(row => row.repository ? [{
        id: row.id, label: row.name, subtitle: row.repository.repository.nameWithOwner,
        source: row.repository, branch: row.defaultRef ?? row.repository.repository.defaultBranch ?? null,
    }] : []), [state.rows]);
    const folders = React.useMemo((): CloudCodeFolderChoice[] => (props.profileMatchesTarget ? workspaceRefs ?? [] : []).flatMap(ref =>
        isManagedWorkspaceRefV2(ref) || ref.serverId !== props.activeScope.serverId || ref.repositoryIdentity
            ? [] : [{ id: ref.id, label: ref.label ?? ref.rootPath,
                subtitle: `${getMachineDisplayName(machines.find(machine => machine.id === ref.machineId), machines) ?? ref.machineId} · ${ref.rootPath}`,
                workspaceRef: ref,
                source: { target: { serverId: ref.serverId, machineId: ref.machineId }, directory: ref.rootPath } }]),
    [machines, props.activeScope.serverId, props.profileMatchesTarget, workspaceRefs]);
    return <CloudCodeSelectionBody {...props} projects={[...projects, ...props.projects]}
        folders={[...folders, ...(props.folders ?? [])]} activeScope={props.activeScope} />;
}

export function CloudCodeSelectionContent(props: PickerRenderProps) {
    const activeScope = useActiveServerAccountScope();
    const scope = props.scope === undefined ? activeScope : props.scope;
    const profileMatchesTarget = Boolean(scope && activeScope && areServerAccountScopesEqual(scope, activeScope));
    return scope ? <ScopedCloudCodeSelectionContent {...props} activeScope={scope} profileMatchesTarget={profileMatchesTarget} />
        : <CloudCodeSelectionBody {...props} activeScope={null} profileMatchesTarget={false} />;
}

function CloudCodeSelectionBody(props: PickerRenderProps & Readonly<{ activeScope: ServerAccountScope | null; profileMatchesTarget: boolean }>) {
    const profileAccounts = useProfile(profile => profile.connectedAccountsV4 ?? [], ['connectedAccountsV4']);
    const { present } = useConnectedAccountIdentityPrivacy();
    const scope = props.activeScope;
    const backgroundAccounts = useScopedConnectedAccounts(scope, Boolean(scope && !props.profileMatchesTarget));
    // Signed-out accounts keep their number, so a name here is the same as in Settings.
    const listedAccounts = props.profileMatchesTarget ? profileAccounts : backgroundAccounts.accounts;
    const connectedAccounts = React.useMemo(() => scope ? listedAccounts.filter(account => account.status === 'connected'
        && account.ref.service.pluginId === GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId
        && account.ref.service.localId === GITHUB_CONNECTED_ACCOUNT_SERVICE.localId) : [],
        [listedAccounts, scope]);
    const labelsByKey = useConnectedMetadataCatalog(scope, selectConnectedMetadataLabels, { enabled: connectedAccounts.length > 0 });
    const [branchNeeded, setBranchNeeded] = React.useState<CloudCodeRepositoryChoice | null>(null);
    const [pendingBranch, setPendingBranch] = React.useState('');
    const [showAddress, setShowAddress] = React.useState(false);
    const [addressChoice, setAddressChoice] = React.useState<CloudCodeRepositoryChoice | null>(null);
    const chooseRepository = (choice: CloudCodeRepositoryChoice) => {
        if (!choice.branch) { setBranchNeeded(choice); setPendingBranch(''); return; }
        setBranchNeeded(null);
        props.onSelectRepository(choice);
    };
    const projectAccountStep = (choice: CloudCodeRepositoryChoice): SelectionListStep | undefined => {
        if (choice.gitAccount || choice.gitHubApp || choice.source.provider.kind !== 'github' || !scope) return undefined;
        const selectedIdentity = normalizeScmHostingRepositoryIdentity({ kind: choice.source.provider.kind,
            deployment: choice.source.provider.baseUrl, repository: choice.source.repository.nameWithOwner });
        const githubIdentity = (nameWithOwner: string) => normalizeScmHostingRepositoryIdentity({
            kind: 'github', deployment: 'https://github.com', repository: nameWithOwner });
        return { id: `project-account:${choice.id}`, title: choice.label, sections: [{
            kind: 'dynamic', id: `project-sources:${choice.id}`,
            resolverKey: JSON.stringify([scope, choice.source, connectedAccounts.map(account => account.ref)]),
            retryLabel: t('common.retry'),
            async resolve(_input, signal) {
                if (!props.profileMatchesTarget && backgroundAccounts.status !== 'ready') {
                    throw directoryFailure(backgroundAccounts.errorCode ?? 'profile_unavailable');
                }
                const context = { surface: 'ui' as const, authority: 'present_user' as const,
                    actionCaller: { kind: 'host' as const }, signal };
                const accountMatches = await Promise.all(connectedAccounts.map(async account => {
                    const matches: Readonly<{ label: string; value: CloudCodeRepositoryChoice }>[] = [];
                    let cursor: string | undefined;
                    do {
                        const result = await scopedHomeActionExecutor(scope)(ACTION_INVOKE_ACTION_ID_V1, {
                            action: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1 },
                            input: { credentialRef: account.ref, query: choice.source.repository.nameWithOwner,
                                ...(cursor ? { cursor } : {}) },
                        }, context);
                        if (signal.aborted) return [];
                        if (!result.ok) throw directoryFailure(result.errorCode);
                        const parsed = GithubRepositoryDirectoryResultV1Schema.safeParse(result.result);
                        if (!parsed.success) throw new Error('github_repository_directory_invalid');
                        if (parsed.data.kind === 'failed') throw directoryFailure(parsed.data.code);
                        if (parsed.data.partial) throw directoryFailure('github_repository_directory_partial');
                        const label = presentQualifiedConnectedAccountTarget({
                            target: { kind: 'account', account: account.ref }, accounts: listedAccounts,
                            groups: [], labelsByKey, serviceTitle: t('settings.github'), presentIdentity: present,
                            serviceNamedBySurface: true,
                        }).primaryLabel;
                        for (const repository of parsed.data.repositories) {
                            if (sameScmHostingRepositoryIdentity(selectedIdentity, githubIdentity(repository.repositoryKey))) {
                                matches.push({ label, value: { ...choice, branch: choice.branch ?? repository.defaultBranch,
                                    gitAccount: account.ref } });
                            }
                        }
                        cursor = parsed.data.nextCursor ?? undefined;
                    } while (cursor);
                    return matches;
                }));
                const installationsResult = await scopedHomeActionExecutor(scope)(MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1,
                    { kind: 'installations' }, context);
                if (signal.aborted) return { options: [] };
                if (!installationsResult.ok) throw directoryFailure(installationsResult.errorCode);
                const installations = ManagedGitHubAppCloneSourcesOutputV1Schema.safeParse(installationsResult.result);
                if (!installations.success || installations.data.kind !== 'installations') throw new Error('github_app_installation_directory_invalid');
                const appMatches = await Promise.all(installations.data.installations.map(async installation => {
                    const matches: Readonly<{ label: string; value: CloudCodeRepositoryChoice }>[] = [];
                    let page: number | undefined;
                    do {
                        const result = await scopedHomeActionExecutor(scope)(MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1,
                            { kind: 'repositories', installationId: installation.id,
                                search: choice.source.repository.nameWithOwner, ...(page ? { page } : {}) }, context);
                        if (signal.aborted) return [];
                        if (!result.ok) throw directoryFailure(result.errorCode);
                        const parsed = ManagedGitHubAppCloneSourcesOutputV1Schema.safeParse(result.result);
                        if (!parsed.success || parsed.data.kind !== 'repositories') throw new Error('github_app_repository_directory_invalid');
                        for (const repository of parsed.data.repositories) {
                            if (sameScmHostingRepositoryIdentity(selectedIdentity, githubIdentity(repository.nameWithOwner))) {
                                matches.push({ label: installation.githubOrganizationLogin,
                                    value: { ...choice, branch: choice.branch ?? repository.defaultBranch,
                                        gitHubApp: { installationId: installation.id, repositoryId: repository.id } } });
                            }
                        }
                        page = parsed.data.nextPage ?? undefined;
                    } while (page);
                    return matches;
                }));
                if (signal.aborted) return { options: [] };
                const matches = [...accountMatches.flat(), ...appMatches.flat()];
                if (matches.length <= 1) {
                    const resolved = matches[0]?.value ?? choice;
                    chooseRepository(resolved);
                    if (resolved.branch) props.onRequestClose();
                    return { options: [] };
                }
                return { options: [
                    ...matches.map((match, index) => ({ id: `project-source:${choice.id}:${index}`,
                        label: match.label, subtitle: match.value.source.repository.nameWithOwner,
                        onSelect: () => chooseRepository(match.value) })),
                    { id: `project-public:${choice.id}`, label: t('projects.sources.useWithoutGitHubAccount'),
                        onSelect: () => chooseRepository(choice) },
                ] };
            },
        }] };
    };
    const appRepositoriesSection = (installation: Readonly<{ id: string; githubOrganizationLogin: string }>,
        page?: number, search?: string): SelectionListSectionDescriptor => ({
        kind: 'dynamic', id: `github-app-repositories:${installation.id}:${page ?? 'first'}`,
        resolverKey: JSON.stringify([scope, installation.id, page, search]),
        title: page ? undefined : installation.githubOrganizationLogin, retryLabel: t('common.retry'),
        async resolve(input, signal) {
            if (!scope) return { options: [] };
            const query = search ?? input;
            const result = await scopedHomeActionExecutor(scope)(MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1,
                { kind: 'repositories', installationId: installation.id,
                    ...(page ? { page } : {}), ...(query.trim() ? { search: query.trim() } : {}) },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
            if (signal.aborted) return { options: [] };
            if (!result.ok) throw directoryFailure(result.errorCode);
            const parsed = ManagedGitHubAppCloneSourcesOutputV1Schema.safeParse(result.result);
            if (!parsed.success || parsed.data.kind !== 'repositories') throw new Error('github_app_repository_directory_invalid');
            const options = parsed.data.repositories.flatMap(repository => {
                const source = ScmCredentialFreeRepositorySelectorV1Schema.safeParse({
                    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: t('settings.github'), baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: repository.nameWithOwner,
                        ...(repository.defaultBranch ? { defaultBranch: repository.defaultBranch } : {}) }, protocol: 'https',
                });
                if (!source.success) return [];
                const choice: CloudCodeRepositoryChoice = { id: `app:${installation.id}:${repository.id}`,
                    label: repository.nameWithOwner, source: source.data, branch: repository.defaultBranch,
                    gitHubApp: { installationId: installation.id, repositoryId: repository.id } };
                return [{ id: choice.id, label: choice.label, onSelect: () => chooseRepository(choice) }];
            });
            return { options: parsed.data.nextPage ? [...options, { id: `app-more:${installation.id}:${parsed.data.nextPage}`,
                label: t('common.more'), openStep: { id: `app-page:${installation.id}:${parsed.data.nextPage}`,
                    title: installation.githubOrganizationLogin, disableInputFilter: true,
                    sections: [appRepositoriesSection(installation, parsed.data.nextPage!, query)] } }] : options,
                ...(options.length ? {} : { emptyHint: query.includes('/')
                    ? t('projects.open.githubAccountNeeded') : t('projects.open.githubPrivateByName') }) };
        },
    });
    const appInstallationsSection: SelectionListSectionDescriptor = {
        kind: 'dynamic', id: 'github-app-installations', resolverKey: JSON.stringify(scope),
        title: t('identityAdministration.githubApps'), retryLabel: t('common.retry'),
        async resolve(_input, signal) {
            if (!scope) return { options: [] };
            const result = await scopedHomeActionExecutor(scope)(MANAGED_GITHUB_APP_CLONE_SOURCES_LIST_ACTION_ID_V1,
                { kind: 'installations' },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
            if (signal.aborted) return { options: [] };
            if (!result.ok) throw directoryFailure(result.errorCode);
            const parsed = ManagedGitHubAppCloneSourcesOutputV1Schema.safeParse(result.result);
            if (!parsed.success || parsed.data.kind !== 'installations') throw new Error('github_app_installation_directory_invalid');
            return { options: parsed.data.installations.map(installation => ({ id: `app-installation:${installation.id}`,
                label: `${installation.githubOrganizationLogin} · ${installation.owner.kind === 'home' ? t('common.home') : t('tools.agentTeamView.team')}`,
                openStep: { id: `app-installation:${installation.id}`, title: installation.githubOrganizationLogin,
                    sections: [appRepositoriesSection(installation)] } })) };
        },
    };
    const backgroundHomeFoldersSection: SelectionListSectionDescriptor = {
        kind: 'dynamic', id: 'background-home-folders', resolverKey: JSON.stringify(scope), retryLabel: t('common.retry'),
        async resolve(_input, signal) {
            if (!scope) return { options: [] };
            const result = await scopedHomeActionExecutor(scope)('projects.list',
                { serverId: scope.serverId, includeUnlisted: true },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
            if (signal.aborted) return { options: [] };
            if (!result.ok) throw directoryFailure(result.errorCode);
            const page = ProjectsListOutputV1Schema.parse(result.result);
            return { options: page.items.flatMap(item => {
                if (!item.machineId || item.forge) return [];
                const workspaceRef = { id: item.projectKey.id, serverId: item.serverId, machineId: item.machineId, rootPath: item.rootPath };
                const choice: CloudCodeFolderChoice = { id: item.projectKey.id, label: item.label ?? item.rootPath,
                    subtitle: `${item.machineId} · ${item.rootPath}`, workspaceRef,
                    source: { target: { serverId: item.serverId, machineId: item.machineId }, directory: item.rootPath } };
                return [{ id: `folder:${choice.id}`, label: choice.label, subtitle: choice.subtitle,
                    onSelect: () => props.onSelectFolder?.(choice) }];
            }) };
        },
    };
    const githubSection = (account: typeof connectedAccounts[number], index: number, cursor?: string, search?: string): SelectionListSectionDescriptor => ({
        kind: 'dynamic', id: `github:${index}:${cursor ?? 'first'}`, resolverKey: JSON.stringify([scope, account.ref, cursor, search]),
        title: cursor ? undefined : `${t('settings.github')} · ${presentQualifiedConnectedAccountTarget({
            target: { kind: 'account', account: account.ref }, accounts: listedAccounts, groups: [], labelsByKey,
            serviceTitle: t('settings.github'), presentIdentity: present, serviceNamedBySurface: true,
        }).primaryLabel}`,
        retryLabel: t('common.retry'),
        async resolve(input, signal) {
            if (!scope) return { options: [] };
            const query = search ?? input;
            const result = await scopedHomeActionExecutor(scope)(ACTION_INVOKE_ACTION_ID_V1, {
                action: { pluginId: GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId, localId: GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1 },
                input: { credentialRef: account.ref, ...(query.trim() ? { query: query.trim() } : {}), ...(cursor ? { cursor } : {}) },
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal });
            if (signal.aborted) return { options: [] };
            if (!result.ok) throw directoryFailure(result.errorCode);
            const parsed = GithubRepositoryDirectoryResultV1Schema.safeParse(result.result);
            if (!parsed.success) throw new Error('github_repository_directory_invalid');
            if (parsed.data.kind === 'failed') throw directoryFailure(parsed.data.code);
            const page = parsed.data;
            const options = page.repositories.flatMap(repository => {
                const source = ScmCredentialFreeRepositorySelectorV1Schema.safeParse({
                    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: t('settings.github'), baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: repository.repositoryKey, ...(repository.defaultBranch ? { defaultBranch: repository.defaultBranch } : {}) },
                    protocol: 'https',
                });
                if (!source.success) return [];
                const choice: CloudCodeRepositoryChoice = { id: `${index}:${repository.repositoryId}`, label: repository.repositoryKey,
                    source: source.data, branch: repository.defaultBranch, gitAccount: account.ref };
                return [{ id: `github:${choice.id}`, label: choice.label, onSelect: () => chooseRepository(choice) }];
            });
            return { options: page.nextCursor ? [...options, { id: `github-more:${index}`, label: t('common.more'),
                openStep: { id: `github-more:${index}:${page.nextCursor}`, title: t('settings.github'), disableInputFilter: true,
                    sections: [githubSection(account, index, page.nextCursor, query)] } }] : options };
        },
    });
    const staticSections = cloudCodePickerSections({ projects: props.projects, folders: props.folders ?? [], githubAccounts: props.githubAccounts ?? [],
        labels: { projects: t('tabs.projects'), github: t('settings.github'), address: t('projects.sources.address'),
            noFolder: t('promptLibrary.surface.noFolder') },
        onSelectRepository: chooseRepository, onPasteAddress: () => setShowAddress(true),
        onSelectFolder: props.onSelectFolder,
        onSelectNoFolder: props.onSelectNoFolder ? () => { props.onSelectNoFolder?.(); props.onRequestClose(); } : undefined,
        projectStep: projectAccountStep,
    });
    const rootStep = React.useMemo((): SelectionListStep => addressChoice && projectAccountStep(addressChoice) || ({
        id: 'cloud-code', title: t('projects.sources.repositoryTitle'), sections: [
            staticSections[0]!,
            ...(scope && !props.profileMatchesTarget && props.onSelectFolder ? [backgroundHomeFoldersSection] : []),
            ...(scope && !props.profileMatchesTarget && backgroundAccounts.status !== 'ready' ? [{
                kind: 'static' as const, id: 'background-github-status', title: t('settings.github'), options: [{
                    id: 'background-github-status',
                    label: backgroundAccounts.status === 'loading' ? t('common.loading')
                        : t('errors.errorWithCode', { message: t('common.error'), code: backgroundAccounts.errorCode ?? 'profile_unavailable' }),
                    ...(backgroundAccounts.status === 'failed' ? { onSelect: backgroundAccounts.retry } : { disabled: true }),
                }],
            }] : []),
            ...(!props.githubAccounts ? connectedAccounts.map((account, index) => githubSection(account, index)) : []),
            ...(scope && !props.githubAccounts ? [appInstallationsSection] : []),
            ...staticSections.slice(1),
        ],
    }), [addressChoice, backgroundAccounts.status, backgroundAccounts.errorCode, backgroundAccounts.retry,
        connectedAccounts, labelsByKey, listedAccounts, present, props, scope, staticSections]);
    const selectedProject = props.selected && !props.selected.gitAccount && !props.selected.gitHubApp
        && props.projects.find(choice => choice.source.repository.nameWithOwner === props.selected?.source.repository.nameWithOwner);
    const github = props.selected && !selectedProject && props.githubAccounts?.flatMap((account, index) => account.repositories.map(choice => ({ choice, index })))
        .find(item => item.choice.source.repository.nameWithOwner === props.selected?.source.repository.nameWithOwner);
    const selectedFolderSource = props.selectedFolder && 'target' in props.selectedFolder ? props.selectedFolder : null;
    const selectedFolder = selectedFolderSource
        ? props.folders?.find(choice => 'target' in choice.source && choice.source.target.serverId === selectedFolderSource.target.serverId
            && choice.source.target.machineId === selectedFolderSource.target.machineId && choice.source.directory === selectedFolderSource.directory)
        : undefined;
    const selectedOptionId = selectedProject ? `project:${selectedProject.id}` : github ? `github:${github.index}:${github.choice.id}`
        : selectedFolder ? `folder:${selectedFolder.id}` : props.noFolderSelected ? 'no-folder' : undefined;
    return <SelectionList rootStep={rootStep} selectedOptionId={selectedOptionId}
        onSelect={() => {}} onRequestClose={props.onRequestClose} testID="cloud-code-picker"
        maxHeight={props.maxHeight} optionPresentation="menu" roster
        heightBehavior={resolvePopoverSelectionListHeightBehavior('heldContentHeight')}
        bodyFooter={<>
            {showAddress ? scope ? <CloudCodeAddressEntry scope={scope} onResolved={choice => {
                const step = projectAccountStep(choice);
                if (step) setAddressChoice(choice);
                else chooseRepository(choice);
            }} />
                : <View style={styles.branch}><Text>{t('projects.sources.addressNoMachine')}</Text></View> : null}
            {props.selected || branchNeeded ? <View style={styles.branch}><TextInput
            accessibilityLabel={t('projects.sources.defaultRef')}
            value={branchNeeded ? pendingBranch : props.selected?.branch ?? ''} onChangeText={(branch) => {
                if (branchNeeded) setPendingBranch(branch);
                else props.onChangeBranch(branch);
            }}
            onSubmitEditing={() => {
                if (branchNeeded && pendingBranch.trim()) { props.onSelectRepository({ ...branchNeeded, branch: pendingBranch.trim() });
                    setBranchNeeded(null); }
            }}
            placeholder={t('projects.sources.defaultRef')} style={styles.branchInput} returnKeyType="done" /></View> : null}
        </>} />;
}
