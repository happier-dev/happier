import type { SettingOperationResult } from '@/components/settings/catalog/settingDeclarations';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { DaemonVoiceInferenceClient, DaemonVoiceInferenceModelMachineScope } from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import type { ModelCatalogRow } from './buildModelCatalogRows';
import { captureDaemonVoiceModelCatalogObservation } from './daemonVoiceModelCatalogObservation';
import { resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import type { VoiceModelPackConfirmationPresentation } from '@/voice/settings/voiceDeviceModelPackOperation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

const formatSize = (bytes: number) => formatAppDataBytes(bytes, { kind: 'storage' });

function removalFacts(presentation: VoiceModelPackConfirmationPresentation | undefined) {
    if (!presentation) return undefined;
    return [
        { label: t('localModels.destination'), value: presentation.destination },
        { label: t('localModels.modelFiles'), value: presentation.removalBytes === null
            ? t('localModels.sizeUnknown') : formatSize(presentation.removalBytes) },
    ];
}

function licenseFacts(presentation: VoiceModelPackConfirmationPresentation | undefined) {
    if (!presentation) return undefined;
    return [
        { label: t('localModels.destination'), value: presentation.destination },
        { label: t('settingsVoice.local.models.download'), value: presentation.downloadBytes === null
            ? t('settingsVoice.local.models.downloadSizeUnknown') : formatSize(presentation.downloadBytes) },
    ];
}

/** UI and Actions share eligibility, consent and exact-machine mutation admission. */
export async function invokeDaemonModelPackOperation(input: Readonly<{
    operation: 'install' | 'remove';
    row: ModelCatalogRow;
    client: Pick<DaemonVoiceInferenceClient, 'installModel' | 'acceptModelPackLicense' | 'removeModel'>;
    observation?: ReturnType<typeof captureDaemonVoiceModelCatalogObservation>;
    scope?: DaemonVoiceInferenceModelMachineScope;
    signal?: AbortSignal;
    installSignal?: AbortSignal;
    isCurrent(): boolean | Promise<boolean>;
    confirmation?: VoiceModelPackConfirmationPresentation;
}>): Promise<SettingOperationResult> {
    const current = async () => {
        const admitted = await input.isCurrent();
        return admitted && !input.signal?.aborted;
    };
    const { row, client, scope } = input;
    const observation = input.observation ?? captureDaemonVoiceModelCatalogObservation(scope?.machineId ?? resolveVoiceExecutionMachineId());
    if (!await current()) return { status: 'cancelled' };
    if (input.operation === 'remove') {
        if (!row.removal) return { status: 'unavailable', reason: 'model_not_installed' };
        const confirmed = await Modal.confirm(
            row.removal === 'common.discard' ? t('settingsVoice.local.modelPackDownload.discardConfirmTitle')
                : input.confirmation ? t('localModels.removeConfirmTitle', { name: input.confirmation.displayName })
                    : t('settingsVoice.local.models.removeConfirmTitle'),
            input.confirmation ? t('localModels.removeConfirmBody')
                : t('settingsVoice.local.models.removeConfirmBody', { name: row.displayName }),
            { confirmText: t(row.removal), destructive: true,
                facts: removalFacts(input.confirmation),
                ...(input.confirmation ? { signal: input.signal } : {}) });
        if (!confirmed || !await current()) return { status: 'cancelled' };
        await client.removeModel(row.packId, scope, input.signal);
        if (!observation.hasLiveInventory()) observation.invalidate();
    } else {
        if (!row.canInstall) return { status: 'unavailable', reason: row.state === 'downloading' ? 'model_install_in_progress' : 'model_install_unavailable' };
        const review = row.licenseReview;
        if (review && !review.accepted) {
            const accepted = await Modal.confirm(review.licenseTitle, review.licenseText, {
                confirmText: t('common.continue'), facts: licenseFacts(input.confirmation),
                ...(input.confirmation ? { signal: input.signal } : {}),
            });
            if (!accepted || !await current()) return { status: 'cancelled' };
            const license = { qualifiedPackId: `${review.pluginId}/${review.packId}`, pluginId: review.pluginId,
                packId: review.packId, pluginVersion: review.pluginVersion, packVersion: review.packVersion,
                licenseId: review.licenseId, licenseSourceUrl: review.licenseSourceUrl,
                licenseTextDigest: review.licenseTextDigest, artifactBinding: review.artifactBinding };
            await client.acceptModelPackLicense(license, scope, input.signal);
        }
        if (!await current()) return { status: 'cancelled' };
        // The view owns consent up to here. The admitted download follows its caller's
        // Cancel and Account lifetime independently of the view.
        const install = { packId: row.packId, signal: input.installSignal ?? input.signal };
        const model = await observation.trackInstall(row.packId, () => scope
            ? client.installModel(install, scope)
            : client.installModel(install));
        if (!observation.observeModels([model])) observation.invalidate();
    }
    return await current() ? { status: 'completed', value: { packId: row.packId } } : { status: 'cancelled' };
}
