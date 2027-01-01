import type { ReactElement } from 'react';

import { HappierSpinner } from '../presentation/feedback/Spinner.js';
import { HAPPIER_TONE_COLOR_TOKEN } from '../presentation/semantics.js';
import { usePluginTheme } from './PluginUiProvider.js';
import type { TextTone } from './Text.js';

export type SpinnerSize = 'small' | 'large' | number;

export type SpinnerProps = Readonly<{
  size?: SpinnerSize;
  /** Semantic colour role, resolved from the host theme. Defaults to secondary. */
  tone?: TextTone;
  /**
   * What is being waited for. A spinner with no label announces only
   * "progressbar", which tells a screen-reader user nothing about which part of
   * the surface is busy.
   */
  accessibilityLabel?: string;
  /** `work`: somebody works on the thing it stands beside. Always the turning arc, whatever style the person chose for loading. */
  variant?: 'work';
  testID?: string;
}>;

/**
 * Happier's activity spinner for plugin surfaces.
 *
 * A thin adapter: the platform behaviour, stepped web timing and reduced-motion
 * handling all live in the shared presentation owner Happier core renders too
 * (UI-T27). This adapter only projects the semantic tone onto a theme colour.
 */
export function Spinner({ size, tone, accessibilityLabel, variant, testID }: SpinnerProps): ReactElement {
  const theme = usePluginTheme();

  return (
    <HappierSpinner
      size={size}
      color={theme.colors[HAPPIER_TONE_COLOR_TOKEN[tone ?? 'secondary']]}
      accessibilityLabel={accessibilityLabel}
      {...(variant === 'work' ? { variant: 'classicRing' as const } : {})}
      testID={testID}
    />
  );
}
