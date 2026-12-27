import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { UsageWidgetBodyBatch } from './usageWidgetBatch';

/**
 * The Usage page's registration context, provided by `UsageWidgetBatchProvider`. Widget hosts can
 * register demand and detect the surrounding page independently of the current read.
 */
export const UsageWidgetBodyBatchContext =
  React.createContext<UsageWidgetBodyBatch | null>(null);

/**
 * Whether the batch is the Usage page's, whose header says the period's page-wide facts once (coverage, nothing
 * recorded). Home and a public profile batch their reads too; there each body says its own.
 */
export const UsageWidgetPageHeaderContext = React.createContext(false);

export const UsageWidgetPageAuthorityContext = React.createContext<ServerAccountScopeLifetime | null | undefined>(undefined);

export function useUsageWidgetPageHasCoverageDetail(): boolean {
  // Coverage belongs to the page from its first frame, including the time
  // before its inventory responds. Loading does not transfer it to a body.
  return React.useContext(UsageWidgetPageHeaderContext);
}
