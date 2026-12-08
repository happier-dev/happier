import { describe, expect, it } from 'vitest';

import { ca } from './translations/ca';
import { de } from './translations/de';
import { en } from './translations/en';
import { es } from './translations/es';
import { fr } from './translations/fr';
import { it as itLocale } from './translations/it';
import { pl } from './translations/pl';
import { pt } from './translations/pt';
import { ru } from './translations/ru';

describe('Usage plan reading counts', () => {
    it.each([
        ['ca', ca, 'lectura', 'lectures'],
        ['de', de, 'Messung', 'Messungen'],
        ['en', en, 'reading', 'readings'],
        ['es', es, 'lectura', 'lecturas'],
        ['fr', fr, 'relevé', 'relevés'],
        ['it', itLocale, 'lettura', 'letture'],
        ['pl', pl, 'odczytu', 'odczytów'],
        ['pt', pt, 'leitura', 'leituras'],
        ['ru', ru, 'замеру', 'замерам'],
    ] as const)('uses the correct noun for one and two readings in %s', (_language, locale, singular, plural) => {
        const estimatedFrom = locale.usage.board.plans.estimatedFrom;
        expect(estimatedFrom({ count: 1 }).endsWith(`1 ${singular}`)).toBe(true);
        expect(estimatedFrom({ count: 2 }).endsWith(`2 ${plural}`)).toBe(true);
    });

    it('uses the Russian singular for 21 but the plural for 11', () => {
        const estimatedFrom = ru.usage.board.plans.estimatedFrom;
        expect(estimatedFrom({ count: '21' })).toContain('21 замеру');
        expect(estimatedFrom({ count: '11' })).toContain('11 замерам');
    });
});
