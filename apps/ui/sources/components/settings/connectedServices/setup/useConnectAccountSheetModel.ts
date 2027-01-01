import * as React from 'react';
import { useActiveServerAccountScope, useProfile } from '@/sync/store/hooks';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readConnectedServiceCredentialKindRefusal } from '@happier-dev/protocol/connect/connectedServiceCredentialKind';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { isConnectedAccountSignInRetired } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { useConnectedServicesIndex } from '../model/useConnectedServicesIndex';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { buildConnectedServiceSetupCatalog } from './buildConnectedServiceSetupCatalog';
import { useConnectedAccountPurposeSetup } from './useConnectedAccountPurposeSetup';
import { resolveConnectSheetOpening, resolveConnectSheetTarget } from './connectSheetOpening';
import type { ConnectedServiceSetupTarget } from './ConnectedServiceSetupPanel';
import type { ConnectSheetAccountRequest, ConnectSheetAccountResult } from './ConnectedServiceSetupModal';
import type { MachineAdministrationTargetSelectorProps } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import type { ConnectedAccountSetupFacts } from '../account/useConnectedAccountSetupCompletion';
import { resolveConnectedAccountRepair } from '../connectedServiceSettingsErrors';

/** Account inventory, purpose admission and returned selection belong to their existing owners. */
export function useConnectAccountSheetModel(request: ConnectSheetAccountRequest,
    onResult: (result: ConnectSheetAccountResult) => void) {
    const viewer = useActiveServerAccountScope();
    const close = React.useCallback(() => onResult({ kind: 'dismissed' }), [onResult]);
    const selectedTarget = React.useMemo(() => request.account ? { kind: 'account' as const, account: request.account } : null, [request.account]);
    const settle = React.useCallback((account: QualifiedConnectedAccountRef, kind: 'selected' | 'connected', facts?: ConnectedAccountSetupFacts) =>
        onResult({ kind, account, ...facts }), [onResult]);
    const purposeSetup = useConnectedAccountPurposeSetup({ request: request.purposeRequest ?? null,
        selectedTarget, onClose: close,
        ...(request.purposeSettlement === 'resourceDefault' ? { onSettled: settle } : { onSelected: settle }) });
    const [chosenTarget, setTarget] = React.useState<ConnectedServiceSetupTarget>(() => {
        const resume = request.resumeAttemptId ? { resumeAttemptId: request.resumeAttemptId } : {};
        if (request.intent === 'reconnect' && request.account) {
            return {
                kind: 'reconnect',
                serviceKey: buildQualifiedPluginContributionKey(request.account.service),
                accountId: request.account.accountId,
                repair: resolveConnectedAccountRepair(request.failureCode),
                ...(request.modeId ? { modeId: request.modeId } : {}),
                ...resume,
            };
        }
        return request.service
            ? { kind: 'service', serviceKey: buildQualifiedPluginContributionKey(request.service), ...resume }
            : { kind: 'catalog' };
    });
    // A sign-in that no longer exists can't be repeated: its service opens on the ways that still work, as a new account.
    const [retiredAccount, setRetiredAccount] = React.useState<QualifiedConnectedAccountProfileV4 | null>(null);
    const repairing = useProfile(profile => chosenTarget.kind === 'reconnect'
        ? (request.accountInventory ?? profile.connectedAccountsV4).find(account => account.ref.accountId === chosenTarget.accountId
            && buildQualifiedPluginContributionKey(account.ref.service) === chosenTarget.serviceKey) ?? null
        : null, request.accountInventory === undefined ? ['connectedAccountsV4'] : []);
    if (repairing && isConnectedAccountSignInRetired(repairing)) {
        setRetiredAccount(repairing);
        setTarget({ kind: 'service', serviceKey: buildQualifiedPluginContributionKey(repairing.ref.service) });
    }
    const [machineDemand, setMachineDemand] = React.useState<Readonly<{ key: string; required: boolean;
        availability?: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability']; ownMachines?: boolean }> | null>(null);
    // A chosen service is the shown one, so its machine demand is read before the catalog resolves the target.
    const chosenDemand = machineDemand?.key === JSON.stringify([viewer, chosenTarget]) ? machineDemand : null;
    const chosenNeedsMachine = chosenDemand?.required === true;
    // Only a Machine publishes some services; without its answer the sheet has no method to show or to report a demand.
    const projectedRegistry = useProjectedConnectedServicesRegistry();
    const registry = purposeSetup.registry ?? request.registry;
    const chosenUnpublished = chosenTarget.kind !== 'catalog' && !(registry ?? projectedRegistry).entries.some(entry =>
        entry.service && buildQualifiedPluginContributionKey(entry.service) === chosenTarget.serviceKey);
    const { indexModel, targetSelection } = useConnectedServicesIndex({
        agents: chosenNeedsMachine || chosenUnpublished || chosenTarget.kind === 'catalog' ? 'load' : 'cached', registry, accountInventory: request.accountInventory,
        targetSelection: request.targetSelection, initialMachineTarget: request.initialMachineTarget, machineChoices: true,
        ownMachines: chosenDemand?.ownMachines,
        // A flow opened from the full catalog can go back to it after choosing a service.
        serviceKey: chosenTarget.kind !== 'catalog' && (request.service || request.account || request.purposeRequest)
            ? chosenTarget.serviceKey : undefined });
    const catalog = React.useMemo(() => purposeSetup.filterCatalog(buildConnectedServiceSetupCatalog(indexModel)),
        [indexModel, request.purposeRequest, purposeSetup.declaration]);
    // One way to connect opens its form directly; the catalog is for a real choice.
    const target = React.useMemo(() => resolveConnectSheetTarget(chosenTarget, catalog), [chosenTarget, catalog]);
    const demandKey = JSON.stringify([viewer, target]);
    const machineRequired = machineDemand?.key === demandKey ? machineDemand.required : false;
    const machineAvailability = machineDemand?.key === demandKey ? machineDemand.availability : undefined;
    const onMachineRequirementChange = React.useCallback((required: boolean, availability?: MachineAdministrationTargetSelectorProps['resolveCandidateAvailability'], ownMachines?: boolean) => setMachineDemand(current =>
        current?.key === demandKey && current.required === required && current.availability === availability && current.ownMachines === ownMachines
            ? current : { key: demandKey, required, availability, ownMachines }), [demandKey]);
    const selectedService = React.useMemo(() => target.kind === 'catalog' ? null : parseQualifiedPluginContributionKey(target.serviceKey), [target]);
    const services = React.useMemo(() => selectedService ? [selectedService]
        : request.service ? [request.service] : purposeSetup.declaration?.serviceRefs,
        [selectedService, request.service, purposeSetup.declaration]);
    // Every account of the service names the ones offered, so a filtered list does not number them differently.
    const serviceAccounts = useProfile(profile => (request.accountInventory ?? profile.connectedAccountsV4).filter(
        account => !services || services.some(service =>
            service.pluginId === account.ref.service.pluginId && service.localId === account.ref.service.localId)),
        request.accountInventory === undefined ? ['connectedAccountsV4'] : []);
    const savedAccounts = React.useMemo(() => serviceAccounts.filter(account =>
        readConnectedServiceCredentialKindRefusal(account.kind, request.credentialKinds, 'agent') === null),
        [serviceAccounts, request.credentialKinds]);
    const opening = resolveConnectSheetOpening({ ...request, ...(selectedService ? { service: selectedService } : {}),
        ...(retiredAccount && request.intent === 'reconnect' ? { intent: 'add' as const } : {}) },
        { accounts: savedAccounts, services });
    const onSelected = (account: QualifiedConnectedAccountRef) => {
        if (request.purposeRequest) void purposeSetup.select({ kind: 'account', account });
        else onResult({ kind: 'selected', account });
    };
    const onConnected = (account: QualifiedConnectedAccountRef, facts?: ConnectedAccountSetupFacts) => {
        if (request.purposeRequest) purposeSetup.onConnected(account, facts);
        else onResult({ kind: 'connected', account, ...facts });
    };
    return { initialMode: opening.initialMode, offerSaved: opening.offerSaved, preselected: typeof opening.preselected === 'object' ? opening.preselected : null,
        savedAccounts, serviceAccounts, retiredAccount, catalog, target, setTarget, onSelected, onConnected, close, purposeSetup, machineRequired, machineAvailability, targetSelection, onMachineRequirementChange,
        loading: purposeSetup.loading,
        unavailableReason: request.scope !== undefined && !areServerAccountScopesEqual(request.scope, viewer)
            ? 'account_scope_mismatch' as const : purposeSetup.unavailableReason };
}
