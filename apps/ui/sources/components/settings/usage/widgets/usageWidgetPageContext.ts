import * as React from 'react';
import type { UsageWidgetBodyBatch } from './usageWidgetBatch';

/**
 * The Usage page's body batch, provided by `UsageWidgetBatchProvider`. It lives apart from the batch's Resource so a
 * generic widget host (the code-loading room) can tell it stands on the page without importing that Resource.
 */
export const UsageWidgetBodyBatchContext =
  React.createContext<UsageWidgetBodyBatch | null>(null);

export function useUsageWidgetPageHasCoverageDetail(): boolean {
  const batch = React.useContext(UsageWidgetBodyBatchContext);
  // Coverage belongs to the page from its first frame, including the time
  // before its inventory responds. Loading does not transfer it to a body.
  return batch !== null;
}
