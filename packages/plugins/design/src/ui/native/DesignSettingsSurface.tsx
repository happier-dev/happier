/**
 * Settings → Design: the person's default breakpoint widths and whether new work always includes them. Reads the
 * Account preference through `settings/read` and saves each change through `settings/update` as it is made (the widths
 * field when it is left, the switch when flipped); the Action owns validation of what it stores, and this page only
 * refuses input it can already see is not a list of widths.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  ErrorState,
  Item,
  ItemGroup,
  LoadingState,
  PageHeader,
  ScrollArea,
  Select,
  Stack,
  TextField,
  Toggle,
  defineUiSurface,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import { SessionListActionResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiHostApi, RenderSurface } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import { errorText } from './designNativeActions.js';

type Read =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready' }>
  | Readonly<{ kind: 'failed'; reason?: string }>;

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
  const text = usePluginTranslation();
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [widths, setWidths] = useState('');
  const [include, setInclude] = useState(false);
  const [widthsError, setWidthsError] = useState<string>();
  const [includeError, setIncludeError] = useState<string>();
  const serverId = useSurfaceContext().accountScope?.serverId;
  const [redesignSessionId, setRedesignSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<readonly { value: string; label: string }[]>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState<string>();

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
        setRedesignSessionId(preferences.redesignSessionId ?? null);
        setRead({ kind: 'ready' });
      } catch (error) {
        // The title already says the read failed; the description adds only a reason a person can read.
        const reason = await errorText(hostApi, error, '', signal);
        if (signal?.aborted) return;
        setRead(reason ? { kind: 'failed', reason } : { kind: 'failed' });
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
      setWidthsError(text('plugins.design.settings.widthsInvalid', 'Enter different positive whole-number widths.'));
      return;
    }
    setWidthsError(undefined);
    const shown = breakpoints?.join(', ') ?? '';
    setWidths(shown);
    hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, { breakpoints }).catch(async (error: unknown) =>
      setWidthsError(await errorText(hostApi, error, text('plugins.design.settings.saveFailed', 'Design preferences could not be saved.'))));
    return shown;
  };
  const saveInclude = (next: boolean) => {
    setInclude(next);
    setIncludeError(undefined);
    hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, { alwaysIncludePersonalBreakpoints: next }).catch(async (error: unknown) => {
      setInclude(!next);
      setIncludeError(await errorText(hostApi, error, text('plugins.design.settings.saveFailed', 'Design preferences could not be saved.')));
    });
  };
  const listSessions = async (cursor?: string) => {
    setSessionBusy(true);
    setSessionError(undefined);
    try {
      const result = SessionListActionResultV1Schema.parse(await hostApi.executeAction('session.list', cursor ? { cursor } : {}));
      if ('view' in result) return;
      const page = result.sessions.flatMap(row => 'serverId' in row && row.serverId === serverId
        ? [{ value: row.id, label: row.title ?? row.id }] : []);
      setSessions(previous => cursor && previous ? [...previous, ...page] : page);
      setNextCursor(result.nextCursor ?? null);
    } catch (error) {
      setSessionError(await errorText(hostApi, error, text('plugins.design.settings.sessionsFailed', 'Sessions could not be listed.')));
    } finally { setSessionBusy(false); }
  };
  const saveRedesignSession = async (id: string | null) => {
    setSessionBusy(true);
    setSessionError(undefined);
    try {
      await hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, { redesignSessionId: id });
      setRedesignSessionId(id);
    } catch (error) {
      setSessionError(await errorText(hostApi, error, text('plugins.design.settings.sessionSaveFailed', 'The redesign Session could not be saved.')));
    } finally { setSessionBusy(false); }
  };

  if (read.kind === 'loading')
    return <LoadingState title={text('plugins.design.settings.loading', 'Loading design preferences')} layout="line" />;
  if (read.kind === 'failed')
    return (
      <ErrorState
        title={text('plugins.design.settings.unavailable', 'Design preferences are unavailable')}
        {...(read.reason ? { description: read.reason } : {})}
        onRetry={() => load()}
      />
    );
  // A rendered Settings page draws its own header, as every Settings page opens: the back arrow stands in its gutter
  // beside the title, and the section below takes the page rhythm (R6 L-R6-2).
  return (
    <ScrollArea>
    <PageHeader
      title="Design"
      description={text('plugins.design.settings.description', 'How new design work starts.')}
      testID="design.settings.header"
    />
    <ItemGroup
      title={text('plugins.design.settings.breakpoints', 'Breakpoints')}
      description={text('plugins.design.settings.breakpointsDescription', 'New design work starts with these frame widths unless its Project sets its own.')}
    >
      <Item
        title={text('plugins.design.settings.widths', 'Default breakpoint widths')}
        subtitle={text('plugins.design.settings.widthsHint', 'Widths in pixels, separated by commas.')}
        accessoryBelow
        accessory={
          <TextField
            presentation="field"
            label={text('plugins.design.settings.widths', 'Default breakpoint widths')}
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
        title={text('plugins.design.settings.include', 'Always include my default breakpoints')}
        subtitle={includeError ?? text('plugins.design.settings.includeHint', "Add your widths to a Project's own breakpoints.")}
        {...(includeError ? { tone: 'danger' as const } : {})}
        accessory={
          <Toggle
            label={text('plugins.design.settings.include', 'Always include my default breakpoints')}
            value={include}
            onChange={saveInclude}
            testID="design.settings.include"
          />
        }
      />
    </ItemGroup>
    <ItemGroup title={text('plugins.design.settings.redesign', 'Redesign')}>
      <Item
        title={text('plugins.design.settings.redesignSession', 'Redesign Session')}
        subtitle={sessionError ?? (redesignSessionId ? text('plugins.design.settings.redesignSaved', 'Redesign opens the saved Session composer.') : text('plugins.design.settings.redesignDraft', 'Redesign opens a new Session draft.'))}
        accessoryBelow
        accessory={
          sessions ? <Stack gap="small">
            <Select
              label={text('plugins.design.settings.redesignSession', 'Redesign Session')}
              presentation="field"
              options={[{ value: null, label: text('plugins.design.settings.newDraft', 'New Session draft') }, ...sessions]}
              value={redesignSessionId}
              disabled={sessionBusy}
              onChange={value => {
                if (typeof value === 'string' || value === null) void saveRedesignSession(value);
              }}
            />
            {nextCursor ? <Button title={text('plugins.design.settings.moreSessions', 'Load more Sessions')} disabled={sessionBusy} onPress={() => void listSessions(nextCursor)} /> : null}
          </Stack> : <Button title={text('plugins.design.settings.chooseSession', 'Choose Session')} disabled={sessionBusy} onPress={() => void listSessions()} />
        }
      />
    </ItemGroup>
    </ScrollArea>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(function DesignSettingsSurface({
  hostApi,
}) {
  return <DesignSettingsPage hostApi={hostApi} />;
});

export default renderSurface;
