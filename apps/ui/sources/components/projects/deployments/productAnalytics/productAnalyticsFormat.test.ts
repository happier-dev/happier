import { expect, it } from 'vitest';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { t } from '@/text';
import { productBreakdownKeyLabel } from './productAnalyticsFormat';

it('presents the direct source marker as Direct', () => {
  expect(productBreakdownKeyLabel(ANALYTICS_DIRECT_SOURCE_KEY)).toBe(t('deploymentTelemetry.product.cards.direct'));
  expect(productBreakdownKeyLabel('example.test')).toBe('example.test');
});
