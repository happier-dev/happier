import { describe, expect, it } from 'vitest';

import type { ModelCatalogRow } from './buildModelCatalogRows';
import { formatModelCatalogRowDetail, formatModelCatalogRowFacts } from './formatModelCatalogRowDetail';

function row(overrides: Partial<ModelCatalogRow>): ModelCatalogRow {
    return {
        packId: 'pack',
        kind: 'stt_sherpa',
        displayName: 'Pack',
        model: 'pack',
        state: 'not_installed',
        progress: null,
        loadedArtifactBytes: null,
        languages: null,
        downloadBytes: null,
        inUse: null,
        lastError: null,
        isDefault: false,
        canInstall: true,
        removal: null,
        canSetDefault: false,
        licenseReview: null,
        sourcePluginId: null,
        ...overrides,
    };
}

describe('formatModelCatalogRowDetail', () => {
    it('renders download progress as a percentage', () => {
        const detail = formatModelCatalogRowDetail(row({ state: 'downloading', progress: 0.42 }));
        expect(detail).toContain('42%');
    });

    it('appends declared loaded artifact bytes only for loaded states', () => {
        const loadedArtifactBytes = 5 * 1024 * 1024;
        const ready = formatModelCatalogRowDetail(row({
            state: 'ready',
            loadedArtifactBytes,
        }));
        expect(ready).toContain('5.24\u00A0MB model files');
        // Installed (cold) reports no loaded-artifact line even if a value leaks through.
        const installed = formatModelCatalogRowDetail(row({
            state: 'installed',
            loadedArtifactBytes,
        }));
        expect(installed).not.toContain('model files');
    });

    it('appends the last error message for error rows', () => {
        const detail = formatModelCatalogRowDetail(row({ state: 'error', lastError: 'boom' }));
        expect(detail).toContain('boom');
    });

    it.each(['voice_inference_internal_error', 'inference_install_failed', 'model_pack_sha256_mismatch'])(
        'says what failed in words instead of %s', code => {
            const download = formatModelCatalogRowDetail(row({ state: 'error', lastError: code, canInstall: true, removal: 'common.discard' }));
            expect(download).not.toContain(code);
            expect(download).toContain('Couldn’t download this model. Try again.');
            // A failed Remove or Discard leaves the row without Retry: it never claims that a download failed.
            const removal = formatModelCatalogRowDetail(row({ state: 'error', lastError: code, canInstall: false, removal: 'common.discard' }));
            expect(removal).not.toContain(code);
            expect(removal).toBe('Couldn’t remove this model. Try again.');
        });
});

describe('formatModelCatalogRowFacts', () => {
    it('leaves out languages the catalog does not list, and still says an unknown download size', () => {
        const facts = formatModelCatalogRowFacts(row({ languages: null, downloadBytes: null }));
        expect(facts).toBe('Download size unknown');
    });

    it('names one or two languages and counts longer lists, with the archive size as a download', () => {
        expect(formatModelCatalogRowFacts(row({ languages: ['en'], downloadBytes: 487_170_055 })))
            .toBe('English · 487\u00A0MB download');
        expect(formatModelCatalogRowFacts(row({ languages: ['bg', 'hr', 'cs', 'da', 'nl'], downloadBytes: null })))
            .toBe('5 languages · Download size unknown');
    });

    it('says what an installed model covers and its size, never a download', () => {
        for (const state of ['installed', 'ready', 'warming', 'evicted'] as const) {
            expect(formatModelCatalogRowFacts(row({ state, languages: ['en'], downloadBytes: null }))).toBe('English');
        }
        expect(formatModelCatalogRowFacts(row({ state: 'installed', languages: null, downloadBytes: 82_000_000 })))
            .toBe('82\u00A0MB');
        expect(formatModelCatalogRowFacts(row({ state: 'ready', languages: ['en'], downloadBytes: 1, loadedArtifactBytes: 82_000_000 })))
            .toBe('English · 82\u00A0MB');
        expect(formatModelCatalogRowFacts(row({ state: 'error', languages: ['en'], downloadBytes: null })))
            .toBe('English · Download size unknown');
    });
});

describe('formatModelCatalogRowDetail in-use', () => {
    it('says In use only when the daemon reported a live lease on an installed pack', () => {
        expect(formatModelCatalogRowDetail(row({ state: 'ready', inUse: true }))).toBe('In use');
        expect(formatModelCatalogRowDetail(row({ state: 'ready', inUse: null }))).toBe('Ready');
        expect(formatModelCatalogRowDetail(row({ state: 'not_installed', inUse: true }))).toBe('Not installed');
    });
});
