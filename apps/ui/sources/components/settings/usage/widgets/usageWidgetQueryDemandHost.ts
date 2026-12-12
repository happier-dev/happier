import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';
import type { useUsageWidgetDemand } from './usageWidgetBatch';

export type UsageQueryWidgetId = Exclude<UsageBuiltinWidgetIdV1, 'usage_sources'>;
export type UsageWidgetDemand = ReturnType<typeof useUsageWidgetDemand>;
export type UsageWidgetQueryDemandHostProps = Readonly<{
    id: UsageQueryWidgetId;
    input: Readonly<Record<string, JsonValue>>;
    children: (demand: UsageWidgetDemand, presentationReady: boolean) => React.ReactNode;
}>;

/** The Usage page supplies admission without importing its Resource into generic widget hosts. */
export const UsageWidgetQueryDemandHostContext = React.createContext<React.ComponentType<UsageWidgetQueryDemandHostProps> | null>(null);
