import * as React from 'react';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { usePeripheralFeedDemand } from '@/sync/domains/state/storage';
import { DaemonPetDiscoverResponseV1Schema, DaemonPetForgetLocalPackageResponseV1Schema, DaemonPetImportLocalPackageResponseV1Schema, PET_DAEMON_RPC_METHODS, type DaemonPetDiscoverRequestV1, type DaemonPetForgetLocalPackageRequestV1, type DaemonPetImportLocalPackageRequestV1 } from '@happier-dev/protocol/pets/daemonRpc';

import type { SegmentedChoiceOption } from '@/components/ui/lists/SegmentedChoiceItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import {
    BUILT_IN_PET_IDS,
    resolveBuiltInPetPackage,
} from '@/components/pets/builtIns/builtInPetRegistry';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { presentPetSelectionFailure } from '@/components/pets/source/presentPetSelectionFailure';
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
import { makeLocalPetCatalogKey, normalizeLocalPetSourceMetadata } from '@/sync/domains/pets/normalizeLocalPetSources';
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
    metadataToLocalPetRow,
} from './petsSettingsScreen/helpers';
import { usePetSourceActionRows } from './petsSettingsScreen/usePetSourceActionRows';
import {
    consumePendingCodexPetRefresh,
    subscribeCodexPetRefresh,
} from './petSettingsCommandEvents';
import type {
    CodexDetectionState,
    DetectedPet,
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
    const executePetSelection = usePetSelectionAction();
    const selectPet = React.useCallback<typeof executePetSelection>(async (input, operation) => {
        const result = await executePetSelection(input, operation);
        if (!operation?.signal?.aborted) presentPetSelectionFailure(result);
        return result;
    }, [executePetSelection]);
    const companionEnabled = useFeatureEnabled('pets.companion');
    const syncEnabled = useFeatureEnabled('pets.sync');
    const accountImportTarget = syncEnabled && administrationTargetSelection.selectedTargetServerMatchesActiveAccount
        ? executionTarget : null;
    const importPet = usePetImport(accountImportTarget?.serverId ?? null);
    usePeripheralFeedDemand('accountPets', syncEnabled);
    const [codexDetectionState, setCodexDetectionState] = React.useState<CodexDetectionState>('idle');
    const [codexDetectionTargetKey, setCodexDetectionTargetKey] = React.useState<string | null>(null);
    const [discoveredPets, setDiscoveredPets] = React.useState<DetectedPet[]>([]);
    const [discoveredPetsTargetKey, setDiscoveredPetsTargetKey] = React.useState<string | null>(null);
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
    const detectedPetRows = discoveredPetsTargetKey === executionTargetKey ? discoveredPets : [];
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

    const localPetRows = React.useMemo((): LocalDevicePetRow[] => (
        Object.entries(localPetSourcesBySourceKey).map(metadataToLocalPetRow).filter((row) => row !== null)
    ), [localPetSourcesBySourceKey]);

    const builtInPetRows = React.useMemo(
        () => BUILT_IN_PET_IDS.map((petId) => resolveBuiltInPetPackage(petId)),
        [],
    );

    const accountPets = React.useMemo(() => Object.values(accountPetsById), [accountPetsById]);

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
                const daemonTarget = { serverId: target.serverId, machineId: target.machine.id };
                const visiblePets = parsed.pets.filter((pet) => (
                    !isManagedLocalPet(pet)
                    || !forgottenLocalPetSourceKeysRef.current.has(makeLocalPetCatalogKey({ daemonTarget, sourceKey: pet.sourceKey }))
                ));
                const detectedPets = visiblePets.filter(isDetectedPet);
                setDiscoveredPets(detectedPets);
                setDiscoveredPetsTargetKey(targetKey);
                storage.getState().upsertLocalPetSources(normalizeLocalPetSourceMetadata(visiblePets, daemonTarget));
                setCodexDetectionTargetKey(targetKey);
                setCodexDetectionState(parsed.partial ? 'partial' : detectedPets.length > 0 ? 'success' : 'empty');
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
            const daemonTarget = { serverId: target.serverId, machineId: target.machine.id };
            forgottenLocalPetSourceKeysRef.current.delete(makeLocalPetCatalogKey({ daemonTarget, sourceKey: importedPet.sourceKey }));
            const [sourceKey] = storage.getState().upsertLocalPetSources(normalizeLocalPetSourceMetadata([importedPet], daemonTarget));
            if (!sourceKey) return;
            await selectPet({
                deviceOverride: {
                    kind: 'happierManagedLocal',
                    sourceKey,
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
        const target = accountImportTarget;
        if (!target || !isExecutionTargetCurrent(target)) return;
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
            await selectPet({ petRef: { kind: 'accountPet', accountPetId: pet.accountPetId } }, { signal: request.signal });
        } catch {
            if (request.signal.aborted || !isExecutionTargetCurrent(target)) return;
        } finally {
            finishRequest('accountImport', request);
        }
    }, [accountImportTarget, importPet, selectPet, beginRequest, finishRequest, isExecutionTargetCurrent]);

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
            forgottenLocalPetSourceKeysRef.current.add(makeLocalPetCatalogKey({
                daemonTarget: pet.previewAsset.target,
                sourceKey: pet.previewAsset.sourceKey,
            }));
            storage.getState().removeLocalPetSource(pet.sourceKey);
            // The persisted local-source record owns cleanup routing. Administration
            // selection only authorizes new discovery/import work, never relocation.
            const payload: DaemonPetForgetLocalPackageRequestV1 = { sourceKey: pet.previewAsset.sourceKey };
            const cleanup = await machineRpcWithServerScope<unknown, DaemonPetForgetLocalPackageRequestV1>({
                machineId: pet.previewAsset.target.machineId,
                serverId: pet.previewAsset.target.serverId,
                method: PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE,
                payload,
                signal: request.signal,
            }).then(
                (raw) => {
                    const response = DaemonPetForgetLocalPackageResponseV1Schema.safeParse(raw);
                    return response.success ? response.data : { ok: false as const, errorCode: readRpcErrorCode(raw) };
                },
                (error: unknown) => ({ ok: false as const, errorCode: readRpcErrorCode(error) }),
            );
            if (!cleanup.ok && !request.signal.aborted) {
                Modal.alert(
                    t('settingsPets.removeFromDeviceDaemonErrorTitle'),
                    cleanup.errorCode ? t('settingsPets.removeFromDeviceDaemonErrorSubtitle', { code: cleanup.errorCode }) : undefined,
                );
            }
        } catch {
            // Selection failed before the local removal could take effect.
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
        importAccountPet: accountImportTarget ? importAccountPet : undefined,
        importLocalPet,
        localPetRows,
        petsSelectedPetOverride,
        removeLocalPet,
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
