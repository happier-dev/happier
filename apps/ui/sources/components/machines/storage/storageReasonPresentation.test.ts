import { afterEach, describe, expect, it } from 'vitest';
import { StorageEvidenceCodeV1Schema } from '@happier-dev/protocol/storage/storageV1';

import { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';
import { machineDetailPageTranslations } from '@/text/translations/machineDetailPageTranslations';

import { describeStorageLosses, storageEvidenceLabel, storageReasonLabel } from './storageReasonPresentation';

afterEach(() => setPreferredLanguageFromSettings('en'));

describe('storage evidence presentation', () => {
    it('keeps unfamiliar evidence neutral and conceals native recognizer and manifest identifiers', () => {
        expect(storageEvidenceLabel('future_private_evidence')).toBe(t('machineStorage.evidence.unknown'));
        expect(storageEvidenceLabel('')).toBe(t('machineStorage.evidence.unknown'));
        expect(storageEvidenceLabel('recognizer:')).toBe(t('machineStorage.evidence.unknown'));
        expect(storageEvidenceLabel('manifest:')).toBe(t('machineStorage.evidence.unknown'));
        expect(storageEvidenceLabel('recognizer:private-detector')).toBe(t('machineStorage.evidence.recognizer'));
        expect(storageEvidenceLabel('manifest:private-project.json')).toBe(t('machineStorage.evidence.manifest'));
        expect(storageEvidenceLabel('managed_cache_root')).not.toBe(storageEvidenceLabel('unknown'));
    });

    it.each(['en', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const)('uses canonical evidence copy in %s', async language => {
        const evidence = [...StorageEvidenceCodeV1Schema.options, 'recognizer:private-detector', 'manifest:private-project.json'];
        await preloadTranslationsForSettings(language);
        setPreferredLanguageFromSettings(language);
        for (const code of evidence) {
            const label = storageEvidenceLabel(code);
            const key = code.startsWith('recognizer:') ? 'recognizer'
                : code.startsWith('manifest:') ? 'manifest'
                : StorageEvidenceCodeV1Schema.parse(code);
            expect(label).toBe(machineDetailPageTranslations[language].machineStorage.evidence[key]);
            expect(label.length).toBeGreaterThan(0);
            expect(label).not.toMatch(/machineStorage\.|private-detector|private-project\.json/u);
            expect(label).not.toBe(code);
        }
    });
});

describe('storage reasons', () => {
    it.each(['changed_files', 'unpushed_commits'] as const)('says how many %s keep an item, and names them bare when the machine gave no number', code => {
        expect(storageReasonLabel({ code, detail: { count: 3 } })).toBe(t(`machineStorage.reasonsCounted.${code}`, { count: 3 }));
        expect(storageReasonLabel({ code, detail: { count: 3 } })).toContain('3');
        expect(storageReasonLabel({ code })).toBe(t(`machineStorage.reasons.${code}`));
    });

    it('names the open pull request that keeps a worktree by its number, and says only that one is open without it', () => {
        const numbered = storageReasonLabel({ code: 'open_pr', detail: { number: 331 } });
        expect(numbered).toBe(t('machineStorage.reasonsNumbered.open_pr', { number: 331 }));
        expect(numbered).toContain('#331');
        expect(storageReasonLabel({ code: 'open_pr' })).toBe(t('machineStorage.reasons.open_pr'));
    });
});

describe('storage losses', () => {
    it('names the files that changed after the review without filling the page', () => {
        const label = (count: number) => storageReasonLabel({ code: 'changed_since_review',
            detail: { paths: Array.from({ length: count }, (_, index) => `file-${index}.txt`).join('\n') } }).split('\n');
        expect(label(1)).toEqual([t('machineStorage.reasons.changed_since_review'), 'file-0.txt']);
        expect(label(200)).toHaveLength(12);
    });

    it('names the file, not a folder, when the item in use is one file', () => {
        expect(describeStorageLosses([{ code: 'in_use' }])).toContain('folder');
        const file = describeStorageLosses([{ code: 'in_use' }], { file: true });
        expect(file).not.toContain('folder');
        expect(file).toContain('file');
    });

    it('says a loss once when several reasons say the same thing', () => {
        const once = describeStorageLosses([{ code: 'in_use' }]);
        expect(describeStorageLosses([{ code: 'in_use' }, { code: 'in_use' }])).toBe(once);
    });
});
