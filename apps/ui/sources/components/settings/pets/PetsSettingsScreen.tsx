import * as React from 'react';
import { usePeripheralFeedDemand } from '@/sync/domains/state/storage';
import { DaemonPetDiscoverResponseV1Schema, DaemonPetForgetLocalPackageResponseV1Schema, DaemonPetImportLocalPackageResponseV1Schema, PET_DAEMON_RPC_METHODS, type DaemonPetDiscoverRequestV1, type DaemonPetForgetLocalPackageRequestV1, type DaemonPetImportLocalPackageRequestV1, type DiscoveredPetPackageV1, type ImportedLocalPetPackageV1 } from '@happier-dev/protocol/pets/daemonRpc';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';

import type { SegmentedChoiceOption } from '@/components/ui/lists/SegmentedChoiceItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import {
    BUILT_IN_PET_IDS,
    resolveBuiltInPetPackage,
} from '@/components/pets/builtIns/builtInPetRegistry';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { usePetSelectionAction } from '@/components/pets/source/usePetSelectionAction';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { storage, useStorage, useLocalSetting, useSettingsSelector } from '@/sync/domains/state/storage';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import {
    useMachineAdministrationTargetSelection,
    type FreshMachineAdministrationExecutionTargetV1,
} from '@/sync/domains/machines/administration/useTargetSelection';
import { isMachineAdministrationExecutionTargetCurrent } from '@/sync/domains/machines/administration/operationCurrentness';
import { normalizePetCompanionSizeScale } from '@/sync/domains/pets/companionSizeScale';
import { normalizeLocalPetSourceMetadata } from '@/sync/domains/pets/normalizeLocalPetSources';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { useApplyLocalSettings, useApplySettings } from '@/sync/store/settingsWriters';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { usePetImport } from '@/components/pets/source/usePetImport';
import { Modal } from '@/modal';
import { PETS_SETTINGS } from '@/components/settings/pets/petsSettings';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { PetsAccountLibrarySection } from './petsSettingsScreen/PetsAccountLibrarySection';
import { PetsAccountSettingsSection } from './petsSettingsScreen/PetsAccountSettingsSection';
import { PetsDesktopOverlaySettingsSection } from './petsSettingsScreen/PetsDesktopOverlaySettingsSection';
import { PetsLocalLibrarySection } from './petsSettingsScreen/PetsLocalLibrarySection';
import { PetsMoreSection } from './petsSettingsScreen/PetsMoreSection';
import {
    buildImportPayload,
    isDetectedPet,
    isLocalPetImportFailure,
    isManagedLocalPet,
    isRpcMethodNotAvailableError,
    managedPetToLocalPetRow,
    metadataToLocalPetRow,
    upsertByKey,
} from './petsSettingsScreen/helpers';
import { usePetSourceActionRows } from './petsSettingsScreen/usePetSourceActionRows';
import {
    consumePendingCodexPetRefresh,
    subscribeCodexPetRefresh,
} from './petSettingsCommandEvents';
import type {
    CodexDetectionState,
    LocalPetImportDiagnostic,
    LocalDevicePetRow,
    PetEnabledOverride,
    PetImportCandidate,
} from './petsSettingsScreen/types';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';

function machineAdministrationExecutionTargetKey(
    target: FreshMachineAdministrationExecutionTargetV1,
): string {
    return [
        target.target.serverIdentityId,
        target.target.machineId,
        target.serverId,
    ].join('\u0000');
}

export function PetsSettingsScreen() {
    const settings = useSettingsSelector((settings) => ({
        petsSelectedPetRef: settings.petsSelectedPetRef,
        petsEnabled: settings.petsEnabled,
        petsDesktopOverlayDefaultEnabled: settings.petsDesktopOverlayDefaultEnabled,
    }), ["petsSelectedPetRef","petsEnabled","petsDesktopOverlayDefaultEnabled"]);
    const petsCompanionSizeScale = useLocalSetting('petsCompanionSizeScale');
    const petsSelectedPetOverride = useLocalSetting('petsSelectedPetOverride');
    const petsEnabledOverride = useLocalSetting('petsEnabledOverride');
    const desktopPetOverlayEnabledOverride = useLocalSetting('desktopPetOverlayEnabledOverride');
    const administrationTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.pets,
    );
    const executionTarget = administrationTargetSelection.resolveExecutionTarget();
    const executionTargetKey = executionTarget
        ? machineAdministrationExecutionTargetKey(executionTarget)
        : null;
    const targetMachineId = executionTarget?.machine.id ?? '';
    const targetServerId = executionTarget?.serverId ?? '';
    const isExecutionTargetCurrent = React.useCallback((
        target: FreshMachineAdministrationExecutionTargetV1,
    ) => {
        return isMachineAdministrationExecutionTargetCurrent({
            expectedTarget: target,
            resolveCurrentTarget: administrationTargetSelection.resolveExecutionTarget,
        });
    }, [administrationTargetSelection.resolveExecutionTarget]);
    const accountPetsById = useStorage((state) => state.accountPetsById);
    const localPetSourcesBySourceKey = useStorage((state) => state.localPetSourcesBySourceKey);
    const applySettings = useApplySettings();
    const applyLocalSettings = useApplyLocalSettings();
    const settingsScope = useStorage((state) => state.settingsScope);
    const resetPositionAction = useMountedActionExecution(settingsScope);
    const importPet = usePetImport(targetServerId);
    const selectPet = usePetSelectionAction();
    const companionEnabled = useFeatureEnabled('pets.companion');
    const syncEnabled = useFeatureEnabled('pets.sync');
    usePeripheralFeedDemand('accountPets', syncEnabled);
    const [codexDetectionState, setCodexDetectionState] = React.useState<CodexDetectionState>('idle');
    const [codexDetectionTargetKey, setCodexDetectionTargetKey] = React.useState<string | null>(null);
    const [discoveredPets, setDiscoveredPets] = React.useState<DiscoveredPetPackageV1[]>([]);
    const [discoveredPetsTargetKey, setDiscoveredPetsTargetKey] = React.useState<string | null>(null);
    const [importedLocalPets, setImportedLocalPets] = React.useState<ImportedLocalPetPackageV1[]>([]);
    const [importedLocalPetsTargetKey, setImportedLocalPetsTargetKey] = React.useState<string | null>(null);
    const [importedAccountPets, setImportedAccountPets] = React.useState<AccountPetLibraryEntryV1[]>([]);
    const [localImportDiagnostic, setLocalImportDiagnostic] = React.useState<LocalPetImportDiagnostic | null>(null);
    const [localImportDiagnosticTargetKey, setLocalImportDiagnosticTargetKey] = React.useState<string | null>(null);
    const forgottenLocalPetSourceKeysRef = React.useRef(new Set<string>());
    const requestsRef = React.useRef(new Map<string, AbortController>());
    const beginRequest = React.useCallback((key: string) => {
        requestsRef.current.get(key)?.abort();
        const controller = new AbortController();
        requestsRef.current.set(key, controller);
        return controller;
    }, []);
    const finishRequest = React.useCallback((key: string, controller: AbortController) => {
        if (requestsRef.current.get(key) === controller) requestsRef.current.delete(key);
    }, []);
    React.useEffect(() => {
        setCodexDetectionState('idle');
        return () => {
            for (const controller of requestsRef.current.values()) controller.abort();
            requestsRef.current.clear();
        };
    }, [executionTargetKey]);
    const showDesktopOverlaySettings = settingRendersOnHost(PETS_SETTINGS.settings.desktopOverlayEnabled);
    const companionSizeScale = normalizePetCompanionSizeScale(petsCompanionSizeScale);
    const scopedDiscoveredPets = discoveredPetsTargetKey === executionTargetKey ? discoveredPets : [];
    const scopedImportedLocalPets = importedLocalPetsTargetKey === executionTargetKey ? importedLocalPets : [];
    const scopedCodexDetectionState = codexDetectionTargetKey === executionTargetKey
        ? codexDetectionState
        : 'idle';
    const scopedLocalImportDiagnostic = localImportDiagnosticTargetKey === executionTargetKey
        ? localImportDiagnostic
        : null;

    const overrideOptions: SegmentedChoiceOption<PetEnabledOverride>[] = [
        { id: 'inherit', label: t('settingsPets.overrideInherit') },
        { id: 'enabled', label: t('settingsPets.overrideEnabled') },
        { id: 'disabled', label: t('settingsPets.overrideDisabled') },
    ];

    const localPetRows = React.useMemo((): LocalDevicePetRow[] => {
        const rows = new Map<string, LocalDevicePetRow>();
        for (const source of Object.values(localPetSourcesBySourceKey)) {
            const row = metadataToLocalPetRow(source);
            if (row) rows.set(row.sourceKey, row);
        }
        const daemonTarget = targetMachineId && targetServerId
            ? { machineId: targetMachineId, serverId: targetServerId }
            : null;
        if (!daemonTarget) {
            return Array.from(rows.values());
        }
        for (const pet of scopedDiscoveredPets) {
            if (isManagedLocalPet(pet)) {
                rows.set(pet.sourceKey, managedPetToLocalPetRow(pet, daemonTarget));
            }
        }
        for (const pet of scopedImportedLocalPets) {
            if (isManagedLocalPet(pet)) {
                rows.set(pet.sourceKey, managedPetToLocalPetRow(pet, daemonTarget));
            }
        }
        return Array.from(rows.values());
    }, [localPetSourcesBySourceKey, scopedDiscoveredPets, scopedImportedLocalPets, targetMachineId, targetServerId]);

    const detectedPetRows = React.useMemo(
        () => scopedDiscoveredPets.filter(isDetectedPet),
        [scopedDiscoveredPets],
    );
    const builtInPetRows = React.useMemo(
        () => BUILT_IN_PET_IDS.map((petId) => resolveBuiltInPetPackage(petId)),
        [],
    );

    const accountPets = React.useMemo(() => {
        const byId = new Map<string, AccountPetLibraryEntryV1>();
        for (const pet of Object.values(accountPetsById)) byId.set(pet.accountPetId, pet);
        for (const pet of importedAccountPets) byId.set(pet.accountPetId, pet);
        return Array.from(byId.values());
    }, [accountPetsById, importedAccountPets]);

    const discoverPets = React.useCallback(async () => {
        const target = administrationTargetSelection.resolveExecutionTarget();
        if (!target) {
            setCodexDetectionTargetKey(null);
            setCodexDetectionState('noTarget');
            return;
        }
        const targetKey = machineAdministrationExecutionTargetKey(target);
        const request = beginRequest('discovery');
        setCodexDetectionTargetKey(targetKey);
        setCodexDetectionState('loading');
        try {
            const payload: DaemonPetDiscoverRequestV1 = {
                includeDetectedCodexHomes: true,
                includeUserCodexHome: true,
                includeConnectedServiceCodexHomes: true,
                includeManagedLocal: true,
            };
            const raw = await machineRpcWithServerScope<unknown, DaemonPetDiscoverRequestV1>({
                machineId: target.machine.id,
                serverId: target.serverId,
                method: PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES,
                payload,
                signal: request.signal,
            });
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
            if (isRpcMethodNotAvailableError(raw)) {
                setDiscoveredPets([]);
                setDiscoveredPetsTargetKey(targetKey);
                setCodexDetectionTargetKey(targetKey);
                setCodexDetectionState('daemonMismatch');
                return;
            }
            const parsed = DaemonPetDiscoverResponseV1Schema.parse(raw);
            if (parsed.ok) {
                const visiblePets = parsed.pets.filter((pet) => (
                    !isManagedLocalPet(pet)
                    || !forgottenLocalPetSourceKeysRef.current.has(pet.sourceKey)
                ));
                setDiscoveredPets(visiblePets);
                setDiscoveredPetsTargetKey(targetKey);
                storage.getState().upsertLocalPetSources(normalizeLocalPetSourceMetadata(visiblePets, {
                    serverId: target.serverId,
                    machineId: target.machine.id,
                }));
                setCodexDetectionTargetKey(targetKey);
                setCodexDetectionState(visiblePets.some(isDetectedPet) ? 'success' : 'empty');
            } else {
                setDiscoveredPets([]);
                setDiscoveredPetsTargetKey(targetKey);
                setCodexDetectionTargetKey(targetKey);
                setCodexDetectionState('error');
            }
        } catch (error) {
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
            setDiscoveredPets([]);
            setDiscoveredPetsTargetKey(targetKey);
            setCodexDetectionTargetKey(targetKey);
            setCodexDetectionState(isRpcMethodNotAvailableError(error) ? 'daemonMismatch' : 'error');
        } finally {
            finishRequest('discovery', request);
        }
    }, [administrationTargetSelection.resolveExecutionTarget, beginRequest, finishRequest, isExecutionTargetCurrent]);

    React.useEffect(() => {
        const refreshIfRequested = () => {
            if (!consumePendingCodexPetRefresh()) return;
            void discoverPets();
        };
        refreshIfRequested();
        return subscribeCodexPetRefresh(refreshIfRequested);
    }, [discoverPets]);

    const importLocalPet = React.useCallback(async (candidate: PetImportCandidate) => {
        const target = administrationTargetSelection.resolveExecutionTarget();
        if (!target) return;
        const targetKey = machineAdministrationExecutionTargetKey(target);
        const payload = buildImportPayload(candidate);
        if (!payload) return;
        const request = beginRequest('localImport');
        setLocalImportDiagnosticTargetKey(targetKey);
        setLocalImportDiagnostic(null);
        try {
            const raw = await machineRpcWithServerScope<unknown, DaemonPetImportLocalPackageRequestV1>({
                machineId: target.machine.id,
                serverId: target.serverId,
                method: PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE,
                payload,
                signal: request.signal,
            });
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
            const parsed = DaemonPetImportLocalPackageResponseV1Schema.parse(raw);
            if (isLocalPetImportFailure(parsed)) {
                setLocalImportDiagnosticTargetKey(targetKey);
                setLocalImportDiagnostic({
                    code: typeof parsed.errorCode === 'string' ? parsed.errorCode : 'daemon_import_failed',
                });
                return;
            }
            const importedPet = parsed.importedPet;
            forgottenLocalPetSourceKeysRef.current.delete(importedPet.sourceKey);
            setImportedLocalPets((pets) => upsertByKey(pets, importedPet, (pet) => pet.sourceKey));
            setImportedLocalPetsTargetKey(targetKey);
            storage.getState().upsertLocalPetSources(normalizeLocalPetSourceMetadata([importedPet], {
                serverId: target.serverId,
                machineId: target.machine.id,
            }));
            await selectPet({
                deviceOverride: {
                    kind: 'happierManagedLocal',
                    sourceKey: importedPet.sourceKey,
                },
            }, { signal: request.signal });
        } catch {
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
            setLocalImportDiagnosticTargetKey(targetKey);
            setLocalImportDiagnostic({ code: 'daemon_import_failed' });
        } finally {
            finishRequest('localImport', request);
        }
    }, [administrationTargetSelection.resolveExecutionTarget, selectPet, beginRequest, finishRequest, isExecutionTargetCurrent]);

    const importAccountPet = React.useCallback(async (candidate: PetImportCandidate) => {
        if (!syncEnabled) return;
        const target = administrationTargetSelection.resolveExecutionTarget();
        if (!target) return;
        const importPayload = buildImportPayload(candidate);
        if (!importPayload) return;
        const request = beginRequest('accountImport');
        try {
            // The import owner reads the outcome and puts an added pet in the library.
            const outcome = await importPet(
                { source: { kind: 'machine', machineId: target.machine.id, ...importPayload } }, { signal: request.signal });
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
            if (outcome.kind !== 'added') {
                // The same refusal words as a shared Bot's "Add <pet>": one Action, one set of outcomes.
                const name = candidate.displayName;
                Modal.alert(t('settingsPets.importToAccountTitle'), outcome.kind === 'library_full' ? t('petShare.offerLibraryFull')
                    : outcome.kind === 'pet_sync_off' ? t('petShare.offerSyncOff')
                        // A Machine package has no catalog to reach: an unanswered import is a plain "couldn't add".
                        : t('petShare.offerCouldNotAdd', { name }));
                return;
            }
            const { pet } = outcome;
            setImportedAccountPets((pets) => upsertByKey(pets, pet, (entry) => entry.accountPetId));
            await selectPet({ petRef: { kind: 'accountPet', accountPetId: pet.accountPetId } }, { signal: request.signal });
        } catch {
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
        } finally {
            finishRequest('accountImport', request);
        }
    }, [administrationTargetSelection.resolveExecutionTarget, importPet, selectPet, beginRequest, finishRequest, isExecutionTargetCurrent, syncEnabled]);

    const removeLocalPet = React.useCallback(async (pet: LocalDevicePetRow) => {
        const requestKey = `remove:${pet.sourceKey}`;
        if (requestsRef.current.has(requestKey)) return;
        const request = beginRequest(requestKey);

        try {
            if (
                petsSelectedPetOverride.kind === 'happierManagedLocal'
                && petsSelectedPetOverride.sourceKey === pet.sourceKey
            ) {
                const selected = await selectPet({ deviceOverride: { kind: 'inherit' } }, { signal: request.signal });
                if (!selected.ok) return;
            }
            // Device removal is local intent; the daemon cleanup below is best effort.
            forgottenLocalPetSourceKeysRef.current.add(pet.sourceKey);
            storage.getState().removeLocalPetSource(pet.sourceKey);
            setImportedLocalPets((pets) => pets.filter((candidate) => candidate.sourceKey !== pet.sourceKey));
            setDiscoveredPets((pets) => pets.filter((candidate) => candidate.sourceKey !== pet.sourceKey));
            // The persisted local-source record owns cleanup routing. Administration
            // selection only authorizes new discovery/import work, never relocation.
            const payload: DaemonPetForgetLocalPackageRequestV1 = { sourceKey: pet.sourceKey };
            const raw = await machineRpcWithServerScope<unknown, DaemonPetForgetLocalPackageRequestV1>({
                machineId: pet.previewAsset.target.machineId,
                serverId: pet.previewAsset.target.serverId,
                method: PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE,
                payload,
                signal: request.signal,
            });
            DaemonPetForgetLocalPackageResponseV1Schema.safeParse(raw);
        } catch {
            // Removal from the device list is local user intent; daemon cleanup is best effort.
        } finally {
            finishRequest(requestKey, request);
        }
    }, [selectPet, beginRequest, finishRequest, petsSelectedPetOverride]);

    const handleSelectBuiltInPet = React.useCallback((petId: string) => {
        fireAndForget(selectPet({ petRef: { kind: 'builtIn', petId } }), { tag: 'PetsSettingsScreen.selectBuiltInPet' });
    }, [selectPet]);

    const handleSelectAccountPet = React.useCallback((accountPetId: string) => {
        fireAndForget(selectPet({
            petRef: {
                kind: 'accountPet',
                accountPetId,
            },
        }), { tag: 'PetsSettingsScreen.selectAccountPet' });
    }, [selectPet]);

    const handleResetDesktopOverlayPosition = React.useCallback(() => {
        const operation = resetPositionAction.execute('settings.invoke', { anchor: PETS_SETTINGS.settings.desktopOverlayResetPosition.anchor });
        fireAndForget(operation, {
            tag: 'PetsSettingsScreen.resetDesktopPetOverlayPosition',
        });
        return operation;
    }, [resetPositionAction.execute]);

    const selectedBuiltInPetId =
        petsSelectedPetOverride.kind === 'inherit'
        && settings.petsSelectedPetRef.kind === 'builtIn'
            ? settings.petsSelectedPetRef.petId
            : null;

    const { detectedPetTileRows, localSelectorRows } = usePetSourceActionRows({
        selectPet,
        detectedPetRows,
        importAccountPet,
        importLocalPet,
        localPetRows,
        petsSelectedPetOverride,
        removeLocalPet,
        syncEnabled,
        targetMachineId,
        targetServerId,
    });

    if (!companionEnabled) {
        return (
            <ItemList style={{ paddingTop: 0 }}>
                <SettingsPageHeader description={t('settings.petsSubtitle')} />
                <ItemGroup>
                    <Item
                        testID="settings-pets-disabled"
                        title={t('settingsPets.disabledTitle')}
                        subtitle={t('settingsPets.disabledSubtitle')}
                        mode="info"
                    />
                </ItemGroup>
            </ItemList>
        );
    }

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader
                description={t('settings.petsSubtitle')}
                actions={(
                    <MachineAdministrationTargetSelector
                        selection={administrationTargetSelection}
                        testIDPrefix="pets-settings-target"
                        presentation="chip"
                    />
                )}
            />
            <PetsAccountSettingsSection
                companionSizeScale={companionSizeScale}
                onCompanionSizeScaleChange={(value) => applyLocalSettings({ petsCompanionSizeScale: value })}
                onPetsEnabledChange={(value) => applySettings({ petsEnabled: value })}
                onPetsEnabledOverrideChange={(override) => applyLocalSettings({ petsEnabledOverride: override })}
                overrideOptions={overrideOptions}
                petsEnabled={settings.petsEnabled}
                petsEnabledOverride={petsEnabledOverride}
            />

            <PetsLocalLibrarySection
                builtInPetRows={builtInPetRows}
                codexDetectionState={scopedCodexDetectionState}
                companionSizeScale={companionSizeScale}
                detectedPetRowsCount={detectedPetRows.length}
                detectedPetTileRows={detectedPetTileRows}
                localPetRows={localSelectorRows}
                onDiscoverPets={discoverPets}
                onSelectBuiltInPet={handleSelectBuiltInPet}
                importDiagnostic={scopedLocalImportDiagnostic}
                selectedBuiltInPetId={selectedBuiltInPetId}
            />

            {syncEnabled ? (
                <PetsAccountLibrarySection
                    accountPets={accountPets}
                    companionSizeScale={companionSizeScale}
                    onSelectAccountPet={handleSelectAccountPet}
                    selectedAccountPetId={
                        settings.petsSelectedPetRef.kind === 'accountPet'
                            ? settings.petsSelectedPetRef.accountPetId
                            : null
                    }
                />
            ) : null}

            <PetsMoreSection />

            {showDesktopOverlaySettings ? (
                <PetsDesktopOverlaySettingsSection
                    desktopOverlayDefaultEnabled={settings.petsDesktopOverlayDefaultEnabled}
                    desktopPetOverlayEnabledOverride={desktopPetOverlayEnabledOverride}
                    onDefaultEnabledChange={(value) => applySettings({ petsDesktopOverlayDefaultEnabled: value })}
                    onDesktopOverlayOverrideChange={(override) => applyLocalSettings({ desktopPetOverlayEnabledOverride: override })}
                    onResetPosition={handleResetDesktopOverlayPosition}
                    overrideOptions={overrideOptions}
                />
            ) : null}
        </ItemList>
    );
}

export default React.memo(PetsSettingsScreen);
