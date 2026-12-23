import { afterEach, beforeEach, expect, it } from 'vitest';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } from '@/text';
import { describeSecretsSent } from './deploymentSecretRecipients';

const ada = { accountId: 'ada', displayName: 'Ada' };
const ben = { accountId: 'ben', displayName: 'Ben' };
const names = { one: 'build-01', two: 'build-02', three: 'studio' };
const previous = getPreferredLanguage();
beforeEach(async () => { await preloadTranslations('de'); });
afterEach(() => setPreferredLanguageFromSettings(previous));

it.each([
  ['one computer', [{ machineId: 'one', owner: ada }], 'Secrets were sent to build-01 (Ada).', 'Secrets wurden an build-01 (Ada) gesendet.'],
  ['a computer without a readable name', [{ machineId: 'x', owner: ada }], 'Secrets were sent to a computer of Ada.', 'Secrets wurden an einen Rechner von Ada gesendet.'],
  ['a hidden computer', [{ machineId: 'x', owner: null }], 'Secrets were sent to a computer you can’t see.', 'Secrets wurden an einen Rechner gesendet, den du nicht sehen kannst.'],
  ['several, each person named once', [{ machineId: 'one', owner: ada }, { machineId: 'three', owner: ben }, { machineId: 'mine', owner: 'you' }, { machineId: 'two', owner: ada },
    { machineId: 'x', owner: null }, { machineId: 'y', owner: null }],
  'Secrets were sent to build-01, build-02 (Ada), studio (Ben), and 2 computers you can’t see.',
  'Secrets wurden an build-01, build-02 (Ada), studio (Ben) und 2 Rechner gesendet, die du nicht sehen kannst.'],
] as const)('names %s that received secrets', (_case, recipients, en, de) => {
  setPreferredLanguageFromSettings('en');
  expect(describeSecretsSent(recipients, names)).toBe(en);
  setPreferredLanguageFromSettings('de');
  expect(describeSecretsSent(recipients, names)).toBe(de);
});

it('says nothing when every computer is the person’s own', () => {
  expect(describeSecretsSent([{ machineId: 'one', owner: 'you' }], names)).toBeNull();
});
