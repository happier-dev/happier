import * as React from 'react';
import { Platform } from 'react-native';
import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import {
    listModelPackCatalogEntries,
    resolveCanonicalModelPackId,
    type ModelPackCatalogEntry,
} from '@happier-dev/protocol/modelPacks/catalog';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { parseDownloadProgress } from '@/voice/downloads/downloadProgress';
import type { ModelPackInventoryEntry } from '@/voice/modelPacks/installer.native';
import { getOptionalNativeModelPackInstaller } from '@/voice/modelPacks/installerHost';
import { isModelPackCancellation } from '@/voice/modelPacks/installer/network';
import { readDaemonVoiceModelCatalogActionFailure, readDaemonVoiceModelCatalogErrorCode, readDaemonVoiceModelCatalogFailure } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';
import type { DaemonVoiceModelCatalogState } from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';
import { useModelCatalogActionError } from '@/voice/settings/panels/modelCatalog/useModelCatalogActionError';
import type { VoiceModelPackConfirmationPresentation } from '@/voice/settings/voiceDeviceModelPackOperation';
import { describeModelPackInstallError } from '@/voice/settings/panels/modelPack/modelPackTransferRows';
import { supportsNativeSherpaStreamingStt } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';

import { isDeviceCatalogEntry } from './invokeLocalModelPackSetting';
import { LOCAL_MODELS_SETTINGS } from './localModelsSettings';

export type DeviceLocalModelCatalogController = Readonly<{
    supported: boolean;
    state: DaemonVoiceModelCatalogState;
    refresh: () => Promise<void>;
    install: (packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => Promise<void>;
    remove: (packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => Promise<void>;
    cancel: () => void;
}>;

function toDeviceModelStatus(
    entry: ModelPackCatalogEntry,
    observation: ModelPackInventoryEntry,
): DaemonVoiceInferenceModelStatus {
    const install = observation.install;
    const { percent, bytes, verifiedBytes, files } = parseDownloadProgress(install?.progress);
    const verifying = bytes && verifiedBytes !== null && bytes.loaded === bytes.total && files && files.done < files.total;
    return {
        packId: entry.packId,
        pluginIdentity: null,
        kind: entry.kind,
        task: entry.task,
        model: entry.model,
        version: null,
        executionSupport: ['device'],
        runtimeFamily: entry.runtimeFamily,
        runtimeSupported: entry.kind !== 'stt_sherpa' || supportsNativeSherpaStreamingStt(entry),
        installState: install ? 'installing' : observation.installed ? 'installed' : 'not_installed',
        progress: install ? {
            phase: verifying ? 'verifying' : bytes ? 'downloading' : 'queued',
            progress: verifying ? verifiedBytes / bytes.total : (percent ?? 0) / 100,
            bytesDownloaded: bytes?.loaded ?? null,
            totalBytes: bytes?.total ?? entry.sizeBytes,
            message: null,
        } : null,
        lastError: null,
        updatedAtMs: 0,
    };
}

export function useDeviceLocalModelCatalogState(params: Readonly<{ enabled: boolean }>): DeviceLocalModelCatalogController {
    const actions = useMountedActionExecution(useAccountSettingsScope());
    const supported = Platform.OS !== 'web';
    const enabled = supported && params.enabled;
    const [statuses, setStatuses] = React.useState<readonly DaemonVoiceInferenceModelStatus[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [errorCode, setErrorCode] = React.useState<DaemonVoiceModelCatalogState['errorCode']>(null);
    const [actionPackId, setActionPackId] = React.useState<string | null>(null);
    const { actionError, beginAction } = useModelCatalogActionError(statuses, errorCode === null);
    const mutation = React.useRef<AbortController | null>(null);
    const observation = React.useRef<AbortController | null>(null);

    React.useEffect(() => () => {
        mutation.current?.abort();
        mutation.current = null;
    }, []);

    const refresh = React.useCallback(async () => {
        if (!enabled) return;
        observation.current?.abort();
        const controller = new AbortController();
        observation.current = controller;
        setLoading(true);
        const fail = (error: unknown) => setErrorCode(readDaemonVoiceModelCatalogErrorCode(error));
        try {
            const installer = getOptionalNativeModelPackInstaller();
            if (!installer) return;
            const entries = new Map(listModelPackCatalogEntries().filter(isDeviceCatalogEntry).map(entry => [entry.packId, entry]));
            await installer.observeModelPackInventory({
                packIds: [...entries.keys()],
                signal: controller.signal,
                onSnapshot: rows => {
                    setStatuses(rows.map(row => toDeviceModelStatus(entries.get(row.packId)!, row)));
                    setErrorCode(null);
                },
                onChange: row => {
                    const entry = entries.get(row.packId);
                    if (!entry) return;
                    const next = toDeviceModelStatus(entry, row);
                    setStatuses(previous => previous.map(current => current.packId === row.packId ? next : current));
                },
                onError: fail,
            });
        } catch (error) {
            if (!controller.signal.aborted) fail(error);
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }, [enabled]);

    React.useEffect(() => {
        if (!enabled) return;
        void refresh();
        return () => {
            observation.current?.abort();
            observation.current = null;
        };
    }, [enabled, refresh]);

    const mutate = React.useCallback(async (operation: 'install' | 'remove', rawPackId: string,
        confirmation?: VoiceModelPackConfirmationPresentation) => {
        if (!enabled) return;
        const packId = resolveCanonicalModelPackId(rawPackId);
        mutation.current?.abort();
        const controller = new AbortController();
        mutation.current = controller;
        const isCurrent = () => mutation.current === controller && !controller.signal.aborted;
        setActionPackId(packId);
        const recordFailure = beginAction(packId, operation);
        try {
            const failure: { error?: unknown } = {};
            const outcome = await actions.execute('settings.invoke', {
                anchor: LOCAL_MODELS_SETTINGS.settings[operation === 'install' ? 'installModel' : 'removeModel'].anchor,
                input: { kind: 'model_pack', packId },
            }, { signal: controller.signal, executorOptions: { voiceModelPackPresentation: {
                isCurrent, confirmation, onError: error => { failure.error = error; },
            } } });
            if ('error' in failure) throw failure.error;
            const refusal = readDaemonVoiceModelCatalogActionFailure(outcome);
            if (isCurrent() && refusal) recordFailure(refusal);
        } catch (error) {
            if (mutation.current === controller && !isModelPackCancellation(error, controller.signal)) {
                recordFailure({ ...readDaemonVoiceModelCatalogFailure(error),
                    message: describeModelPackInstallError(error) });
            }
        } finally {
            if (mutation.current === controller) {
                mutation.current = null;
                setActionPackId(null);
            }
        }
    }, [actions.execute, beginAction, enabled]);

    const cancel = React.useCallback(() => mutation.current?.abort(), []);
    const install = React.useCallback((packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => mutate('install', packId, confirmation), [mutate]);
    const remove = React.useCallback((packId: string, confirmation?: VoiceModelPackConfirmationPresentation) => mutate('remove', packId, confirmation), [mutate]);
    const state = React.useMemo<DaemonVoiceModelCatalogState>(() => ({
        statuses, errorCode, loading, actionPackId, actionError,
    }), [actionError, actionPackId, errorCode, loading, statuses]);

    return { supported, state, refresh, install, remove, cancel };
}
