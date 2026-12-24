import { afterEach, describe, expect, it } from 'vitest';
import catalog from '../../../website/marketplace/catalog.source.json';
import { preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';
import { NAMES_IN_EVERY_LANGUAGE } from '../../tools/i18n/sharedWithEnglish';
import { localizeStoreCuration } from './storeCatalogText';

type Pages = Parameters<typeof localizeStoreCuration>[0];
const { items, categories, jobs, featured } = catalog.discovery;
// The sentences the published catalogue carries; its references play no part in the words.
const page = (reason = featured[0]!.reason) => [{ sourceId: 'curated', discovery: {
    items, categories, jobs, featured: { item: featured[0]!.item, reason } } }] as unknown as Pages;

/** Every editorial sentence the Store can show, by where it stands. */
function sentences(pages: Pages): Record<string, string | undefined> {
    const { discovery } = pages[0]!;
    return Object.fromEntries([
        ['featured', discovery.featured?.reason],
        ...discovery.items.map(item => [`item ${item.id}`, item.description]),
        ...discovery.categories.flatMap(entry => [[`category ${entry.id}`, entry.title], [`category ${entry.id} text`, entry.description]]),
        ...discovery.jobs.flatMap(job => [[`job ${job.id}`, job.title], [`job ${job.id} text`, job.description],
            ...job.groups.map(group => [`job ${job.id} group ${group.title}`.replace(group.title, String(job.groups.indexOf(group))), group.title])]),
    ]);
}

describe('localizeStoreCuration', () => {
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('shows every sentence of the published catalogue in the App language', async () => {
        const english = sentences(page());
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        const german = sentences(localizeStoreCuration(page()));
        const untranslated = Object.keys(english).filter(key => english[key] && english[key] === german[key]
            && !NAMES_IN_EVERY_LANGUAGE.includes(english[key]!));
        expect(untranslated).toEqual([]);
    });

    it('keeps a sentence the App does not know as the catalogue wrote it', async () => {
        await preloadTranslationsForSettings('de'); setPreferredLanguageFromSettings('de');
        expect(localizeStoreCuration(page('A sentence from a newer catalogue.'))[0]!.discovery.featured?.reason)
            .toBe('A sentence from a newer catalogue.');
    });
});
