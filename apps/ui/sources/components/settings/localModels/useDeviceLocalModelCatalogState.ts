import * as React from 'react';
import { Platform } from 'react-native';
import {
    DaemonVoiceInferenceModelStatusSchema,
    type DaemonVoiceInferenceModelStatus,
} from '@happier-dev/protocol/daemon/voiceInference';
import {
    getModelPackCatalogEntry,
    isPublishedModelPackCatalogEntry,
    listModelPackCatalogEntries,
    resolveCanonicalModelPackId,
    type ModelPackCatalogEntry,
} from '@happier-dev/protocol/modelPacks/catalog';

import { Modal } from '@/modal';
import { t } from '@/text';
import type * as NativeModelPackInstaller from '@/voice/modelPacks/installer.native';
import { getOptionalNativeModelPackInstaller } from '@/voice/modelPacks/installerHost';
import { isModelPackCancellation } from '@/voice/modelPacks/installer/network';
import { resolveModelPackManifestUrl } from '@/voice/modelPacks/manifests';
import type { DaemonVoiceModelCatalogState } from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';

export type DeviceLocalModelCatalogController = Readonly<{
    supported: boolean;
    state: DaemonVoiceModelCatalogState;
    refresh: () => Promise<void>;
    install: (packId: string) => Promise<void>;
    remove: (packId: string) => Promise<void>;
    cancel: () => void;
}>;

function isDeviceCatalogEntry(entry: ModelPackCatalogEntry): boolean {
    return (entry.kind === 'stt_sherpa' || entry.kind === 'tts_sherpa') && isPublishedModelPackCatalogEntry(entry);
}

function toDeviceModelStatus(
    entry: ModelPackCatalogEntry,
    summary: Awaited<ReturnType<typeof NativeModelPackInstaller.getModelPackInstallSummary>>,
    downloading?: Readonly<{ bytesDownloaded: number; bytesTotal: number | null }> | null,
): DaemonVoiceInferenceModelStatus {
    return DaemonVoiceInferenceModelStatusSchema.parse({
        packId: entry.packId,
        pluginIdentity: null,
        kind: entry.kind,
        task: entry.task,
        model: entry.model,
        version: summary.manifest?.version ?? null,
        executionSupport: ['device'],
        runtimeFamily: entry.runtimeFamily,
        runtimeSupported: true,
        installState: downloading ? 'downloading' : summary.installed ? 'installed' : 'not_installed',
        progress: downloading
            ? {
                phase: 'downloading',
                bytesDownloaded: downloading.bytesDownloaded,
                bytesTotal: downloading.bytesTotal ?? entry.sizeBytes ?? undefined,
            }
            : null,
        lastError: null,
        updatedAtMs: 0,
    });
}

/**
 * Native Expo FS local-model catalog owner for "This device".
 * Zero reads when disabled; one batched summary read on open; reuses the canonical
 * `installer.native` owner for install, progress, cancellation, and removal.
 */
export function useDeviceLocalModelCatalogState(params: Readonly<{ enabled: boolean }>): DeviceLocalModelCatalogController {
    const supported = Platform.OS !== 'web';
    const enabled = supported && params.enabled;
    const [statuses, setStatuses] = React.useState<readonly DaemonVoiceInferenceModelStatus[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [errorCode, setErrorCode] = React.useState<DaemonVoiceModelCatalogState['errorCode']>(null);
    const [actionPackId, setActionPackId] = React.useState<string | null>(null);
    const [actionError, setActionError] = React.useState<DaemonVoiceModelCatalogState['actionError']>(null);
    const abortRef = React.useRef<AbortController | null>(null);
    const mountedRef = React.useRef(true);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            abortRef.current?.abort();
            abortRef.current = null;
        };
    }, []);

    const refresh = React.useCallback(async () => {
        if (!supported || !mountedRef.current) return;
        setLoading(true);
        try {
            const installer = getOptionalNativeModelPackInstaller();
            if (!installer) return;
            const entries = listModelPackCatalogEntries().filter(isDeviceCatalogEntry);
            const nextStatuses = await Promise.all(entries.map(async (entry) => {
                const [summary, running] = await Promise.all([
                    installer.getModelPackInstallSummary({ packId: entry.packId }),
                    installer.findRunningModelPackInstall({ packId: entry.packId, kind: entry.kind }).catch(() => null),
                ]);
                return toDeviceModelStatus(
                    entry,
                    summary,
                    running ? { bytesDownloaded: summary.partialBytes, bytesTotal: entry.sizeBytes } : null,
                );
            }));
            if (!mountedRef.current) return;
            setStatuses(nextStatuses);
            setErrorCode(null);
        } catch {
            if (!mountedRef.current) return;
            setErrorCode('rpc_error');
        } finally {
            if (mountedRef.current) setLoading(false);
        }
    }, [supported]);

    React.useEffect(() => {
        if (!enabled) return;
        void refresh();
    }, [enabled, refresh]);

    const cancel = React.useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
    }, []);

    const install = React.useCallback(async (rawPackId: string) => {
        if (!supported) return;
        const packId = resolveCanonicalModelPackId(rawPackId);
        const entry = getModelPackCatalogEntry(packId);
        if (!entry || !isDeviceCatalogEntry(entry)) return;
        const manifestUrl = resolveModelPackManifestUrl({ packId });
        if (!manifestUrl) {
            setActionError({ packId, operation: 'install', errorCode: 'rpc_error' });
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setActionPackId(packId);
        setActionError(null);
        try {
            const installer = getOptionalNativeModelPackInstaller();
            if (!installer) return;
            await installer.ensureModelPackInstalled({
                packId,
                manifestUrl,
                mode: 'download_if_missing',
                kind: entry.kind,
                timeoutMs: null,
                signal: controller.signal,
                onProgress: (progress) => {
                    if (!mountedRef.current) return;
                    const bytesDownloaded = typeof progress.bytesDownloaded === 'number' ? progress.bytesDownloaded : 0;
                    const bytesTotal = typeof progress.bytesTotal === 'number' ? progress.bytesTotal : entry.sizeBytes;
                    setStatuses((prev) => prev.map((item) => item.packId !== packId ? item : {
                        ...item,
                        installState: 'downloading',
                        progress: {
                            phase: 'downloading',
                            bytesDownloaded,
                            ...(bytesTotal !== null ? { bytesTotal } : {}),
                        },
                    }));
                },
            });
            if (mountedRef.current) await refresh();
        } catch (error) {
            if (!mountedRef.current) return;
            if (!isModelPackCancellation(error) && !controller.signal.aborted) {
                setActionError({ packId, operation: 'install', errorCode: 'rpc_error' });
            }
            await refresh();
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            if (mountedRef.current) setActionPackId(null);
        }
    }, [refresh, supported]);

    const remove = React.useCallback(async (rawPackId: string) => {
        if (!supported) return;
        const packId = resolveCanonicalModelPackId(rawPackId);
        const entry = getModelPackCatalogEntry(packId);
        if (!entry) return;
        const confirmed = await Modal.confirm(
            t('localModels.removeConfirmTitle', { name: entry.displayName }),
            t('localModels.removeConfirmBody'),
            { confirmText: t('common.remove'), destructive: true },
        );
        if (!confirmed || !mountedRef.current) return;
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setActionPackId(packId);
        setActionError(null);
        try {
            const installer = getOptionalNativeModelPackInstaller();
            if (!installer) return;
            await installer.removeModelPack({ packId, signal: controller.signal });
            if (mountedRef.current) await refresh();
        } catch (error) {
            if (!mountedRef.current) return;
            if (!isModelPackCancellation(error) && !controller.signal.aborted) {
                setActionError({ packId, operation: 'remove', errorCode: 'rpc_error' });
            }
            await refresh();
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            if (mountedRef.current) setActionPackId(null);
        }
    }, [refresh, supported]);

    const state = React.useMemo<DaemonVoiceModelCatalogState>(() => ({
        statuses,
        errorCode,
        loading,
        actionPackId,
        actionError,
    }), [actionError, actionPackId, errorCode, loading, statuses]);

    return {
        supported,
        state,
        refresh,
        install,
        remove,
        cancel,
    };
}
