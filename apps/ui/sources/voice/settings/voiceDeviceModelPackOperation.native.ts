import type { SettingOperationResult } from '@/components/settings/catalog/settingDeclarations';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { checkModelPackUpdateAvailable, ensureModelPackInstalled, getModelPackInstallSummary, removeModelPack } from '@/voice/modelPacks/installer.native';
import { resolveModelPackManifestUrl } from '@/voice/modelPacks/manifests';
import { formatModelPackBuildLabel } from '@/voice/modelPacks/formatBuildLabel';
import { prepareKokoroTts } from '@/voice/kokoro/runtime/synthesizeKokoroWav';
import { isKokoroRuntimeSupported } from '@/voice/kokoro/runtime/kokoroSupport';
import { getModelPackCatalogEntry, isPublishedModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';
import { confirmDiscardPartialDownload, readPartialDownloadBytes } from '@/voice/settings/panels/modelPack/modelPackTransferRows';
import type { VoiceDeviceModelPackOperationInput } from './voiceDeviceModelPackOperation';

const formatSize = (bytes: number) => formatHappierDataBytes(bytes, { kind: 'storage' });

/** Uses the incumbent installer and runtime invalidation for the caller's lifetime. */
export async function invokeVoiceDeviceModelPackOperation(input: VoiceDeviceModelPackOperationInput): Promise<SettingOperationResult> {
    const signal = input.signal ?? new AbortController().signal;
    const isCurrent = async () => {
        throwIfAborted(signal);
        const current = await input.isCurrent();
        throwIfAborted(signal);
        return current;
    };
    if (!await isCurrent()) return { status: 'cancelled' };
    if (input.operation === 'remove') {
        const summary = await getModelPackInstallSummary({ packId: input.packId });
        if (!await isCurrent()) return { status: 'cancelled' };
        const partialBytes = readPartialDownloadBytes(summary);
        const removalBytes = summary.manifest?.files.reduce((total, file) => total + file.sizeBytes, 0) ?? null;
        const confirmed = partialBytes > 0
            ? await confirmDiscardPartialDownload(partialBytes)
            : input.confirmation
            ? await Modal.confirm(t('localModels.removeConfirmTitle', { name: input.confirmation.displayName }),
                t('localModels.removeConfirmBody'), {
                    confirmText: t('common.remove'), destructive: true,
                    signal: input.signal,
                    facts: [
                        { label: t('localModels.destination'), value: input.confirmation.destination },
                        { label: t('localModels.modelFiles'), value: removalBytes === null
                            ? t('localModels.sizeUnknown') : formatSize(removalBytes) },
                    ],
                })
            : input.role === 'stt_sherpa'
            ? await Modal.confirm(t('settingsVoice.local.localNeuralStt.removeModelFiles.confirmTitle'),
                t('settingsVoice.local.localNeuralStt.removeModelFiles.confirmBody'), { confirmText: t('common.remove'), destructive: true })
            : await Modal.confirm(t('settingsVoice.local.kokoro.removeAssets.confirmTitle'),
                t('settingsVoice.local.kokoro.removeAssets.confirmBody'),
                { confirmText: t('settingsVoice.local.kokoro.removeAssets.confirmButton'), destructive: true });
        throwIfAborted(signal);
        if (!confirmed || !await isCurrent()) return { status: 'cancelled' };
        await removeModelPack({ packId: input.packId, signal });
        return await isCurrent() ? { status: 'completed' } : { status: 'cancelled' };
    }
    if (input.operation === 'prepare' && input.role === 'tts_sherpa') {
        const catalogEntry = getModelPackCatalogEntry(input.packId);
        if (catalogEntry && !isPublishedModelPackCatalogEntry(catalogEntry) || !isKokoroRuntimeSupported()) {
            return { status: 'unavailable', reason: 'model_runtime_unsupported' };
        }
        if (!resolveModelPackManifestUrl({ packId: input.packId })) {
            return { status: 'unavailable', reason: 'model_manifest_unavailable' };
        }
        // The settings UI prepares the installed runtime as well as its files.
        input.onDownloadStarted?.();
        await prepareKokoroTts({ assetSetId: input.packId, timeoutMs: null, signal,
            onProgress: input.onProgress });
        return await isCurrent() ? { status: 'completed', value: { packId: input.packId } } : { status: 'cancelled' };
    }
    const manifestUrl = input.manifestUrl === undefined ? resolveModelPackManifestUrl({ packId: input.packId }) : input.manifestUrl;
    if (!manifestUrl) return { status: 'unavailable', reason: 'model_manifest_unavailable' };
    if (input.operation === 'update') {
        const status = await checkModelPackUpdateAvailable({ packId: input.packId, manifestUrl,
            timeoutMs: null, signal, kind: input.role });
        if (!await isCurrent()) return { status: 'cancelled' };
        if (!status.installed) return { status: 'unavailable', reason: 'model_not_installed' };
        const remoteBuild = formatModelPackBuildLabel(status.remoteManifest);
        input.onUpdateChecked?.({ build: remoteBuild, updateAvailable: status.updateAvailable });
        if (!status.updateAvailable) return { status: 'completed', value: { updateAvailable: false } };
        const confirmed = await Modal.confirm(
            t(input.role === 'stt_sherpa' ? 'settingsVoice.local.kokoro.updates.updateAvailable' : 'settingsVoice.local.kokoro.alerts.updateAvailableTitle'),
            input.role === 'stt_sherpa'
                ? t('settingsVoice.local.localNeuralStt.alerts.updateAvailableBody', { remoteBuild })
                : t('settingsVoice.local.kokoro.alerts.updateAvailableBody', { remoteBuild }),
            { confirmText: t('common.update') });
        throwIfAborted(signal);
        if (!confirmed || !await isCurrent()) return { status: 'cancelled' };
    }
    if (!await isCurrent()) return { status: 'cancelled' };
    input.onDownloadStarted?.();
    const result = await ensureModelPackInstalled({ packId: input.packId, manifestUrl, mode: 'download_if_missing',
        kind: input.role,
        ...(input.operation === 'update' ? { updatePolicy: 'manual_update_if_available' as const } : {}),
        timeoutMs: null, signal,
        onProgress: input.onProgress });
    return await isCurrent() ? { status: 'completed', value: { packId: result.manifest.packId } } : { status: 'cancelled' };
}
