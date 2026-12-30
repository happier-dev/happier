import * as React from 'react';
import type { UsageAccountingMetric } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';

import type { UsageRouteAllowance } from '../usageRouteParams';

/**
 * Whether a Usage card's caption (the quiet line its frame shows by the title: "30 days", "Tokens by agent · Last 30 days",
 * lab `d2views`) has words before its facts arrive, so the frame holds that line from the first paint. Every card names at
 * least its period; Sources alone never names anything. Words only some facts carry (a basis, "so far") land with the facts.
 */
export function isUsageWidgetCaptionNamed(id: UsageBuiltinWidgetIdV1): boolean {
  return id !== 'usage_sources';
}

/**
 * The facts the Usage page already says once: the filter bar's Tokens | Cost lens and, when the view holds a card that
 * leads with money, that card's basis chip. Mounted by the Usage page (`UsagePageCaptionHost`); Home, boards and a share
 * mount none.
 */
export type UsagePageCaptionFacts = Readonly<{ layoutId: string | null; allowance?: UsageRouteAllowance | null;
  metric: UsageAccountingMetric | null; basisSaid: boolean }>;
export const UsagePageCaptionFactsContext = React.createContext<UsagePageCaptionFacts | null>(null);
