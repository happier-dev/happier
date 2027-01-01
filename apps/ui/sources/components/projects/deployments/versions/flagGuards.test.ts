import { afterEach, expect, it } from 'vitest';

import { createGuardedSteps, createVisitorVersion } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text';

import { guardWords, nameInSentence } from './flagGuards';

const before = getPreferredLanguage();
afterEach(() => setPreferredLanguageFromSettings(before));

const original = createVisitorVersion().choices.find((choice) => choice.original)!;
const guard = createGuardedSteps(createVisitorVersion()).steps!.guards!.find(({ measure }) => measure.direction === 'higher')!;
const checked = (event: string) => [{ ...guard, measure: { ...guard.measure, step: { ...guard.measure.step!, event } } }];
const titles = new Map([['order', 'Orders'], ['pay', 'PayPal payments'], ['sms', 'SMS sent']]);

it('puts names into a sentence the way they are written there', async () => {
    expect(nameInSentence({ ...original, name: 'The old checkout' })).toBe('the old checkout');
    expect(nameInSentence({ ...original, name: 'Summer sale' })).toBe('“Summer sale”');
    expect(nameInSentence({ ...original, name: null, value: { kind: 'number', number: 30 } })).toBe('30');
    expect(['order', 'pay', 'sms', 'Order_Placed'].map((event) => guardWords(checked(event), titles))).toEqual(['orders', 'PayPal payments', 'SMS sent', 'Order_Placed']);
    await preloadTranslationsForSettings('de');
    setPreferredLanguageFromSettings('de');
    expect(guardWords(checked('order'), titles)).toBe('Orders');
    expect(nameInSentence({ ...original, name: 'The old checkout' })).toBe('„The old checkout“');
});
