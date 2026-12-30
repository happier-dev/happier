import { isMachineProvisionerCredentialPurposeRequiredV1, type MachineProvisionerCheckResultV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { resolvePluginActionConnectedAccountUseRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isQualifiedConnectedAccountProfileActiveV4, isQualifiedConnectedAccountProfileUsableV4, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { projectConnectedAccountHostAccessScopes } from '@happier-dev/cli-common/connectedAccounts/hostAccessScopes';

type ManagedProvisionerAccountConnection = 'ready' | 'connected' | 'missing' | 'unknown';

/** Display-only inventory: selecting and admitting a credential stays in configuration. */
export function describeManagedProvisionerAccountConnection(input: Readonly<{
    manifest: PluginPortableReleaseManifestV1;
    descriptor: MachineProvisionerContributionV1;
    accounts: readonly QualifiedConnectedAccountProfileV4[] | undefined;
    now: number;
}>): ManagedProvisionerAccountConnection | undefined {
    const requests = resolvePluginActionConnectedAccountUseRequestsV2(input.manifest, input.descriptor.actions.acquire);
    const purposes = projectConnectedAccountHostAccessScopes(input.manifest.id, requests ?? [])
        .filter(purpose => isMachineProvisionerCredentialPurposeRequiredV1(input.descriptor, purpose.purpose, undefined));
    if (!purposes.length) return undefined;
    const accounts = input.accounts;
    if (!accounts) return 'unknown';
    const matchesPurpose = (purpose: typeof purposes[number], account: QualifiedConnectedAccountProfileV4) =>
        purpose.serviceRefs.some(service => buildQualifiedPluginContributionKey(service) === buildQualifiedPluginContributionKey(account.ref.service));
    if (!purposes.every(purpose => accounts.some(account => matchesPurpose(purpose, account)
        && isQualifiedConnectedAccountProfileActiveV4(account, input.now)))) return 'missing';
    return purposes.every(purpose => accounts.some(account => {
        if (!matchesPurpose(purpose, account)) return false;
        const authentication = account.ref.service.pluginId === input.manifest.id
            ? input.manifest.contributes.connectedAccountDescriptors.find(service => service.id === account.ref.service.localId)?.authentication
            : undefined;
        return authentication && isQualifiedConnectedAccountProfileUsableV4({ profile: account, authentication, now: input.now });
    })) ? 'ready' : 'connected';
}

export type ManagedProvisionerReadiness = Readonly<{
    kind: 'unverified' | 'ready' | 'needsAccount' | 'needsInstall' | 'needsSetup' | 'unavailable';
    prerequisites: readonly ManagedConfigurationFactsV1['prerequisites'][number][];
    status?: MachineProvisionerCheckResultV1['status'];
    code?: string;
    failure?: string;
    repair?: Readonly<{
        action: NonNullable<ManagedConfigurationFactsV1['prerequisites'][number]['repairAction']>;
        kind: 'connect' | 'install' | 'setup';
        setupSources?: ManagedConfigurationFactsV1['prerequisites'][number]['setupSources'];
    }>;
    homeUnreachable: boolean;
    canConfigure: boolean;
    tone: 'ready' | 'attention' | 'none';
}>;

/** Presentation of the native answer, shared by discovery and the exact selected configuration. */
export function describeManagedProvisionerReadiness(input: Readonly<{
    check?: MachineProvisionerCheckResultV1;
    failure?: string | null;
    /** Selected options replace Check prerequisites, including an explicit empty snapshot. */
    prerequisites?: ManagedProvisionerReadiness['prerequisites'];
    optionStatus?: ManagedConfigurationFactsV1['optionStatus'];
    accountConnection?: ManagedProvisionerAccountConnection;
}>): ManagedProvisionerReadiness {
    const { check, failure } = input;
    const prerequisites = input.prerequisites ?? check?.prerequisites ?? [];
    const missing = prerequisites.some(prerequisite => prerequisite.status !== 'available');
    const unknown = prerequisites.some(prerequisite => prerequisite.status === 'unknown');
    const noAccount = check?.code === 'credential_unavailable' || failure === 'credential_unavailable';
    const homeUnreachable = check?.available === true && check.code === 'home_not_guest_reachable';
    const unreadable = Boolean(failure) && !noAccount;
    const kind: ManagedProvisionerReadiness['kind'] = noAccount ? input.accountConnection === 'ready' ? 'ready'
        : input.accountConnection === 'connected' ? 'needsSetup'
        : input.accountConnection === 'unknown' ? 'unverified' : 'needsAccount'
        : unreadable ? 'unavailable'
        : !check || unknown ? 'unverified'
        : missing ? 'needsInstall'
        : homeUnreachable ? 'needsSetup'
        : input.optionStatus === 'unavailable' ? 'unavailable'
        : input.optionStatus === 'loading' ? 'unverified'
        : check.available ? 'ready' : 'needsSetup';
    const repair = prerequisites.find(prerequisite => prerequisite.status !== 'available' && prerequisite.repairAction);
    return { kind, prerequisites, status: check?.status, code: check?.code,
        ...(failure ? { failure } : {}),
        ...(repair?.repairAction ? { repair: { action: repair.repairAction,
            kind: noAccount ? 'connect' : missing ? 'install' : 'setup',
            ...(repair.setupSources ? { setupSources: repair.setupSources } : {}) } } : {}),
        homeUnreachable,
        canConfigure: !unreadable && !(check?.available === false && missing),
        tone: kind === 'ready' ? 'ready' : kind === 'needsAccount' || kind === 'needsInstall' || !check ? 'none' : 'attention' };
}
