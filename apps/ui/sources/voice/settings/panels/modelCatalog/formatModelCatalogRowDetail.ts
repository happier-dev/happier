import { DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR } from '@happier-dev/protocol/daemon/voiceInference';

import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { getLanguageDisplayNameForCode } from '@/constants/Languages';
import { t } from '@/text';

import type { ModelCatalogRow, ModelCatalogRowState } from './buildModelCatalogRows';

/** Human-readable label for a row's derived lifecycle state. */
export function modelCatalogStateLabel(state: ModelCatalogRowState): string {
    switch (state) {
        case 'not_installed':
            return t('settingsVoice.local.models.state.notInstalled');
        case 'downloading':
            return t('settingsVoice.local.models.state.downloading');
        case 'installed':
            return t('settingsVoice.local.models.state.installed');
        case 'warming':
            return t('settingsVoice.local.models.state.warming');
        case 'ready':
            return t('settingsVoice.local.models.state.ready');
        case 'evicted':
            return t('settingsVoice.local.models.state.evicted');
        case 'error':
            return t('settingsVoice.local.models.state.error');
        case 'stopped':
            return t('settingsVoice.local.models.state.stopped');
        case 'unknown':
            return t('settingsVoice.local.models.state.unknown');
        case 'unsupported':
            return t('settingsVoice.local.daemonInference.states.runtimeUnavailable');
        default:
            return t('settingsVoice.local.models.state.notInstalled');
    }
}

const MACHINE_ERROR_CODE = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;

/** A machine's own error sentence, or null where it only reported an internal code. */
export function readableModelError(message: string | null | undefined): string | null {
    return message && !MACHINE_ERROR_CODE.test(message) ? message : null;
}

/** What went wrong with a row's last download or removal, in words a person can act on. */
export function describeModelCatalogRowError(row: ModelCatalogRow): string | null {
    if (row.state !== 'error') return null;
    if (row.lastError === DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR) {
        return t('settingsVoice.local.modelPackDownload.incompleteDetail');
    }
    // Only a failed removal leaves an error row without a download to retry.
    return readableModelError(row.lastError)
        ?? t(row.canInstall ? 'localModels.downloadFailed' : 'localModels.removeFailed');
}

/**
 * Build the per-row detail string: the lifecycle state, plus download progress
 * while downloading, declared artifact bytes when the daemon reports them, and the last
 * error message on failure. Pure (modulo `t`), so it is unit-testable.
 */
export function formatModelCatalogRowDetail(row: ModelCatalogRow): string {
    const value = formatModelCatalogRowValue(row);
    const parts: string[] = value ? [value] : [];
    if (row.state === 'downloading' && typeof row.progress === 'number') {
        parts.push(`${Math.round(row.progress * 100)}%`);
    }
    const error = describeModelCatalogRowError(row);
    if (error) parts.push(error);
    if (
        typeof row.loadedArtifactBytes === 'number'
        && (row.state === 'ready' || row.state === 'warming' || row.state === 'evicted')
    ) {
        parts.push(t('settingsVoice.local.models.modelFiles', { size: formatAppDataBytes(row.loadedArtifactBytes, { kind: 'storage' }) }));
    }
    return parts.join(' • ');
}

const LOADED_STATES: ReadonlySet<ModelCatalogRowState> = new Set(['installed', 'warming', 'ready', 'evicted']);

/**
 * The row's short value: its lifecycle word, or "In use" while the daemon reported a live inference
 * lease on the installed pack. An unknown lease (`null`) never reads as idle or busy. A failed
 * removal has no word: the error state's word is about a download.
 */
export function formatModelCatalogRowValue(row: ModelCatalogRow): string | null {
    if (row.inUse === true && LOADED_STATES.has(row.state)) return t('settingsVoice.local.models.inUse');
    if (row.state === 'error' && !row.canInstall) return null;
    return modelCatalogStateLabel(row.state);
}

export function formatModelCatalogLanguages(languages: readonly string[] | null | undefined): string | null {
    if (!languages?.length) return null;
    return languages.length <= 2
        ? languages.map((code) => getLanguageDisplayNameForCode(code)).join(', ')
        : t('settingsVoice.local.models.languageCount', { count: languages.length });
}

/**
 * What the model covers and its size: the languages the catalog lists (left out when it lists none),
 * then the download until the model is on the machine, or the model's size once it is. Loaded
 * artifact bytes, when reported, are the installed size.
 */
export function formatModelCatalogRowFacts(row: ModelCatalogRow): string {
    const languages = formatModelCatalogLanguages(row.languages);
    if (LOADED_STATES.has(row.state)) {
        const bytes = row.loadedArtifactBytes ?? row.downloadBytes;
        const size = typeof bytes === 'number' ? formatAppDataBytes(bytes, { kind: 'storage' }) : null;
        return [languages, size].filter(Boolean).join(' · ');
    }
    const size = typeof row.downloadBytes === 'number'
        ? t('settingsVoice.local.models.downloadSize', { size: formatAppDataBytes(row.downloadBytes, { kind: 'storage' }) })
        : t('settingsVoice.local.models.downloadSizeUnknown');
    return [languages, size].filter(Boolean).join(' · ');
}
