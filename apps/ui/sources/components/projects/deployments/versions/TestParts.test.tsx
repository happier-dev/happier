import { expect, it } from 'vitest';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { t } from '@/text';
import { partRowWords } from './TestParts';
import { pickedVisitorWords } from './testVisitorItems';
import { takingPartWords, visitorsWords } from './versionWords';

it('uses the existing typed-in wording for a direct referrer row', () => {
  expect(partRowWords('referrer', ANALYTICS_DIRECT_SOURCE_KEY)).toBe(t('visitorVersions.typedIn'));
});

it('says in words who typed the address in or saved it, and keeps the name of a real source', () => {
  const direct = { source: ANALYTICS_DIRECT_SOURCE_KEY };
  expect(visitorsWords(direct)).toBe(t('visitorVersions.peopleTypedIn'));
  expect(pickedVisitorWords(direct)).toBe(t('visitorVersions.comesTypedIn'));
  expect(takingPartWords({ visitors: direct })).toBe(t('visitorVersions.takePartGroup', { group: t('visitorVersions.peopleTypedIn') }));
  expect(visitorsWords({ source: 'news.example' })).toContain('news.example');
  expect(pickedVisitorWords({ source: 'news.example' })).toContain('news.example');
});
