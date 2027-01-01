import { expect, it } from 'vitest';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { t } from '@/text';
import { partRowWords } from './TestParts';

it('uses the existing typed-in wording for a direct referrer row', () => {
  expect(partRowWords('referrer', ANALYTICS_DIRECT_SOURCE_KEY)).toBe(t('visitorVersions.typedIn'));
});
