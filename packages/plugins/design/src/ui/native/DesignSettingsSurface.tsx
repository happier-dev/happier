/**
 * Settings → Design: the person's default breakpoint widths and whether new work always includes them. Reads the
 * Account preference through `settings/read` and saves it through `settings/update`; the Action owns validation of
 * what it stores, and this page only refuses input it can already see is not a list of widths.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  ErrorState,
  Item,
  ItemGroup,
  LoadingState,
  Stack,
  Text,
  TextField,
  Toggle,
  defineUiSurface,
} from '@happier-dev/plugin-ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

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
  const [saving, setSaving] = useState(false);
  const [status, setStatus] =
    useState<Readonly<{ tone: 'success' | 'danger'; text: string }>>();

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

  const save = async () => {
    if (saving) return;
    const breakpoints = parseDesignBreakpointList(widths);
    if (breakpoints === undefined) {
      setStatus({
        tone: 'danger',
        text: 'Enter different positive whole-number widths.',
      });
      return;
    }
    setSaving(true);
    setStatus(undefined);
    try {
      await hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, {
        breakpoints,
        alwaysIncludePersonalBreakpoints: include,
      });
      setStatus({ tone: 'success', text: 'Design preferences saved.' });
    } catch (error) {
      setStatus({
        tone: 'danger',
        text: errorText(error, 'Design preferences could not be saved.'),
      });
    } finally {
      setSaving(false);
    }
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
  return (
    <Stack gap="large">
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
              label="Default breakpoint widths"
              value={widths}
              placeholder="1440, 390"
              keyboardType="numeric"
              autoCapitalize="none"
              autoCorrect={false}
              onChange={setWidths}
              testID="design.settings.breakpoints"
            />
          }
        />
        <Item
          title="Always include my default breakpoints"
          subtitle="Add your widths to a Project's own breakpoints."
          accessory={
            <Toggle
              label="Always include my default breakpoints"
              value={include}
              onChange={setInclude}
              testID="design.settings.include"
            />
          }
        />
      </ItemGroup>
      <Stack gap="small">
        <Button
          title="Save"
          variant="primary"
          busy={saving}
          disabled={saving}
          onPress={() => void save()}
          testID="design.settings.save"
        />
        {status ? (
          <Text
            variant="meta"
            tone={status.tone}
            value={status.text}
            testID="design.settings.status"
          />
        ) : null}
      </Stack>
    </Stack>
  );
}

export const renderSurface = defineUiSurface(function DesignSettingsSurface({
  hostApi,
}) {
  return <DesignSettingsPage hostApi={hostApi} />;
});

export default renderSurface;
