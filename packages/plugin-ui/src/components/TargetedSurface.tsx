import { useEffect, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ContributionSurfaceHandle } from '@happier-dev/plugin-sdk/contributions';
import type { PluginUiTargetedContributionSurfaceV1 } from '@happier-dev/plugin-sdk/ui';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { usePluginHostApi } from '../hostApi/context.js';
import { useOptionalHappierUiTheme, useOptionalHappierUiTypography } from '../environment/context.js';
import { useHappierTextPresentation } from '../presentation/text/Text.js';
import { scaleTextStyleMetrics } from '../presentation/text/textStyleScale.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';

/**
 * The target-local, contributor-owned embedded surface author primitive.
 *
 * This component deliberately has no mount state or host logic of its own. It
 * lends the exact typed handle and launch input to the existing private
 * presentation-host bridge, whose UI consumer rematches the current parent
 * snapshot and delegates to the one physical PluginSurfaceHost owner.
 */
type TargetedSurfaceInput<
  TSurface extends PluginUiTargetedContributionSurfaceV1,
> = TSurface extends ContributionSurfaceHandle<infer TInput, infer _TPointId>
  ? TInput
  : JsonValue;

export type TargetedSurfaceProps<
  TInput extends JsonValue = JsonValue,
  TPointId extends string = string,
  TSurface extends PluginUiTargetedContributionSurfaceV1 = ContributionSurfaceHandle<TInput, TPointId>,
> = Readonly<{
  /** A static typed handle or the exact current surface projected by SurfaceContext. */
  surface: TSurface;
  input: TargetedSurfaceInput<TSurface>;
  /** A caller-local key; the host namespaces it with the admitted identities. */
  instanceKey?: string;
  /** Rendered only when this mounted parent cannot present an embedded child. */
  fallback?: ReactNode;
  /**
   * The placement this child is mounted into. `line`: a slot that holds one reading line (a task's Notes). The slot
   * itself reserves that line from its first paint, before the host has drawn anything, and the host's loading and
   * failure states for the child keep that one line instead of a page-shaped placeholder.
   */
  size?: 'line';
}>;

export function TargetedSurface<
  TInput extends JsonValue = JsonValue,
  TPointId extends string = string,
  TSurface extends PluginUiTargetedContributionSurfaceV1 = ContributionSurfaceHandle<TInput, TPointId>,
>({ surface, input, instanceKey, fallback, size }: TargetedSurfaceProps<TInput, TPointId, TSurface>): ReactElement | null {
  const hostApi = usePluginHostApi();
  const presentationHost = useOptionalPluginUiPresentationHost();
  const renderTargetedSurface = presentationHost?.renderTargetedSurface;
  const readingLinePx = useReadingLineHeight();
  const targetedSurfaceUnavailableReason = presentationHost?.targetedSurfaceUnavailableReason;
  useEffect(() => {
    if (renderTargetedSurface || targetedSurfaceUnavailableReason !== 'unsupported_nested_targeted_surface') return;
    hostApi.diagnostic({
      code: 'unsupported_nested_targeted_surface',
      severity: 'warning',
    });
  }, [hostApi, renderTargetedSurface, targetedSurfaceUnavailableReason]);
  if (!renderTargetedSurface) return <>{fallback}</>;

  const child = renderTargetedSurface(Object.freeze({
    surface,
    input,
    ...(instanceKey === undefined ? {} : { instanceKey }),
    ...(fallback === undefined ? {} : { fallback }),
    ...(size === undefined ? {} : { size }),
  }));
  // A line placement holds its reading line in the same pass as the chapter around it (delta check 39): the host's
  // first commit may draw nothing yet, and the slot must not grow under the rows below when it does.
  return size === 'line' ? <View style={{ minHeight: readingLinePx }}>{child}</View> : <>{child}</>;
}

/** The reading role's line height as the Text owner draws it here, with the environment's text scale. */
function useReadingLineHeight(): number | undefined {
  const theme = useOptionalHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  const { metricScale } = useHappierTextPresentation({});
  return scaleTextStyleMetrics(resolveHappierTypeRoleStyle('reading', theme, typography), metricScale).lineHeight;
}
