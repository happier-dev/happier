import type { ReactNode } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type DeploymentInsightsPresentation = Readonly<{
  placement: 'page' | 'column';
  subPath: string;
  columnVisible: boolean;
  open(subPath: string): void;
}>;

/** The native presenter shares the Environment's Telemetry view and setup owner. */
export function useHostDeploymentInsights(): ((input: DeploymentInsightsPresentation) => ReactNode) | null {
  return useOptionalPluginUiPresentationHost()?.renderDeploymentInsights ?? null;
}
