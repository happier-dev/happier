import * as React from 'react';
import type { UsageWidgetBodyBatch } from './usageWidgetBatch';

/**
 * The Usage page's registration context, provided by `UsageWidgetBatchProvider`. Widget hosts can
 * register demand and detect the surrounding page independently of the current read.
 */
export const UsageWidgetBodyBatchContext =
  React.createContext<UsageWidgetBodyBatch | null>(null);

export function useUsageWidgetPageHasCoverageDetail(): boolean {
  const batch = React.useContext(UsageWidgetBodyBatchContext);
  // Coverage belongs to the page from its first frame, including the time
  // before its inventory responds. Loading does not transfer it to a body.
  return batch !== null;
}
