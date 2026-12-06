import * as React from 'react';
import type { UsagePlanInsights } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { UsagePageDependencyNoticeContext } from '../usageBodyKit';
import { UsagePlanDisclosure, usePlanText } from './UsagePlanParts';

export function UsagePooledValueDetails({ value, testID }: Readonly<{
  value: UsagePlanInsights['pooledUnusedValue'];
  testID: string;
}>) {
  const register = React.useContext(UsagePageDependencyNoticeContext);
  const cardId = React.useContext(WidgetFrameInstanceIdContext);
  const text = usePlanText();
  const reason = value?.reason;
  React.useLayoutEffect(() => reason && cardId ? register?.(reason, cardId) : undefined, [register, cardId, reason]);
  if (!reason || (register && cardId)) return null;
  return (
    <UsagePlanDisclosure title={t('common.details')} testID={testID}>
      <Text style={text.detail}>{t('usage.board.plans.pooledValueMissingWitness')}</Text>
    </UsagePlanDisclosure>
  );
}
