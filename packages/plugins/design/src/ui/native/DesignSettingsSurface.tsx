/**
 * Settings → Design: the person's default breakpoint widths and whether new work always includes them. Reads the
 * Account preference through `settings/read` and saves each change through `settings/update` as it is made (the widths
 * field when it is left, the switch when flipped); the Action owns validation of what it stores, and this page only
 * refuses input it can already see is not a list of widths.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ErrorState,
  Item,
  ItemGroup,
  LoadingState,
  PageHeader,
  TextField,
  Toggle,
  defineUiSurface,
} from '@happier-dev/plugin-ui';
import type { PluginUiHostApi, RenderSurface } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import { errorText } from './designNativeActions.js';

type Read =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready' }>
  | Readonly<{ kind: 'failed'; message: string }>;

/** A comma list of distinct positive whole widths; empty clears the preference. `undefined` means not a list. */
export function parseDesignBreakpointList(
  text: string,
): number[] | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const widths = value.split(',').map((part) => Number(part.trim()));
  if (
    widths.some((width) => !Number.isSafeInteger(width) || width < 1) ||
    new Set(widths).size !== widths.length
  )
    return undefined;
  return widths;
}

export function DesignSettingsPage({
  hostApi,
}: Readonly<{ hostApi: PluginUiHostApi }>) {
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [widths, setWidths] = useState('');
  const [include, setInclude] = useState(false);
  const [widthsError, setWidthsError] = useState<string>();
  const [includeError, setIncludeError] = useState<string>();

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setRead({ kind: 'loading' });
      try {
        const result = await hostApi.executeAction(
          DESIGN_ACTION_IDS.settings,
          {},
          signal ? { signal } : {},
        );
        const preferences = DesignPreferencesSchema.parse(
          (result as { preferences?: unknown } | null)?.preferences,
        );
        if (signal?.aborted) return;
        setWidths(preferences.breakpoints?.join(', ') ?? '');
        setInclude(preferences.alwaysIncludePersonalBreakpoints === true);
        setRead({ kind: 'ready' });
      } catch (error) {
        if (!signal?.aborted)
          setRead({
            kind: 'failed',
            message: errorText(error, 'Design preferences are unavailable.'),
          });
      }
    },
    [hostApi],
  );
  useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, [load]);

  // Each preference saves when it changes, like Happier's own settings: the field when it is left, the switch when flipped.
  const saveWidths = (draft: string) => {
    const breakpoints = parseDesignBreakpointList(draft);
    if (breakpoints === undefined) {
      setWidthsError('Enter different positive whole-number widths.');
      return;
    }
    setWidthsError(undefined);
    const shown = breakpoints?.join(', ') ?? '';
    setWidths(shown);
    hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, { breakpoints }).catch((error: unknown) =>
      setWidthsError(errorText(error, 'Design preferences could not be saved.')));
    return shown;
  };
  const saveInclude = (next: boolean) => {
    setInclude(next);
    setIncludeError(undefined);
    hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, { alwaysIncludePersonalBreakpoints: next }).catch((error: unknown) => {
      setInclude(!next);
      setIncludeError(errorText(error, 'Design preferences could not be saved.'));
    });
  };

  if (read.kind === 'loading')
    return <LoadingState title="Loading design preferences" layout="line" />;
  if (read.kind === 'failed')
    return (
      <ErrorState
        title="Design preferences are unavailable"
        description={read.message}
        onRetry={() => load()}
      />
    );
  // A rendered Settings page draws its own header, as every Settings page opens: the back arrow stands in its gutter
  // beside the title, and the section below takes the page rhythm (R6 L-R6-2).
  return (
    <>
    <PageHeader
      title="Design"
      description="How new design work starts."
      testID="design.settings.header"
    />
    <ItemGroup
      title="Breakpoints"
      description="New design work starts with these frame widths unless its Project sets its own."
    >
      <Item
        title="Default breakpoint widths"
        subtitle="Widths in pixels, separated by commas."
        accessoryBelow
        accessory={
          <TextField
            presentation="field"
            label="Default breakpoint widths"
            value={widths}
            placeholder="1440, 390"
            keyboardType="numeric"
            autoCapitalize="none"
            autoCorrect={false}
            onChange={() => setWidthsError(undefined)}
            onCommit={saveWidths}
            {...(widthsError ? { error: widthsError } : {})}
            testID="design.settings.breakpoints"
          />
        }
      />
      <Item
        title="Always include my default breakpoints"
        subtitle={includeError ?? "Add your widths to a Project's own breakpoints."}
        {...(includeError ? { tone: 'danger' as const } : {})}
        accessory={
          <Toggle
            label="Always include my default breakpoints"
            value={include}
            onChange={saveInclude}
            testID="design.settings.include"
          />
        }
      />
    </ItemGroup>
    </>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(function DesignSettingsSurface({
  hostApi,
}) {
  return <DesignSettingsPage hostApi={hostApi} />;
});

export default renderSurface;
