import * as React from 'react';
import { Divider, Icon, Item, ItemGroup, Stack, Step, usePluginHostApi, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionResultV1Schema } from '../actions/resolveResourceProtocol.js';
import { isHostCancellation } from '../hostCancellation.js';
import type { TriageListRowV1 } from '../projection/listWindow.js';
import { reobserveTriagePostMutationRow } from '../ui/detail/postMutationReobservation.js';
import { TriageSourceMark } from '../ui/list/sourceMark.js';
import { presentTriageMountedUiActionFailure } from '../ui/mountedActions.js';
import { openTriageLinkedEntry } from '../ui/navigation/openLinkedEntry.js';
import { projectTriageEntryDisplay } from '../ui/window/entryDisplay.js';
import type { InternalTaskDetailLinkV1 } from './detailData.js';

type LinkedEntry = Readonly<{ entryRef: TriageEntryRefV1; row: TriageListRowV1 | null }>;

function hostOf(url: string): string | undefined {
  try { return new URL(url).host || undefined; } catch { return undefined; }
}

/**
 * What a Task links to. A row stands at once with what the Task itself holds; an issue or pull request of a connected
 * source then says its title and state, read once per opening. A link nobody here can read stays as it stood.
 */
export function InternalTaskLinks({ links, signal }: Readonly<{ links: readonly InternalTaskDetailLinkV1[]; signal: AbortSignal }>): React.ReactElement | null {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const urlsKey = JSON.stringify([...new Set(links.map(link => link.url))]);
  const readScope = React.useMemo(() => ({ host, urlsKey }), [host, urlsKey]);
  const [read, setRead] = React.useState<Readonly<{ scope: typeof readScope; entries: ReadonlyMap<string, LinkedEntry> }> | null>(null);

  const resolve = async (url: string, lifetime: AbortSignal) => TriageResolveResourceActionResultV1Schema.parse(await host.executeAction(
    TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, kind: 'conversationAmongLinks', links: [{ url }] }, { signal: lifetime },
  ));
  const readLink = React.useEffectEvent(async (url: string, lifetime: AbortSignal) => {
    const settle = (entry: LinkedEntry) => {
      if (!lifetime.aborted) setRead(last => ({ scope: readScope, entries: new Map(last?.scope === readScope ? last.entries : []).set(url, entry) }));
    };
    const resolved = await resolve(url, lifetime);
    if (lifetime.aborted || resolved.kind !== 'resolved') return;
    const { entryRef, sourceInstance } = resolved;
    settle({ entryRef, row: null });
    const row = await reobserveTriagePostMutationRow(host, { entryRef }, [], sourceInstance.sourceInstanceId, {
      signal: lifetime, summaryOnly: true,
    });
    if (row !== null) settle({ entryRef, row });
  });
  React.useEffect(() => {
    const controller = new AbortController();
    // No connection, no access or no answer: the row keeps what the Task holds, and pressing it still opens the address.
    for (const url of JSON.parse(urlsKey) as string[]) void readLink(url, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [readScope, urlsKey]);

  const open = async (url: string, known: TriageEntryRefV1 | undefined) => {
    try {
      let entryRef = known;
      if (entryRef === undefined) {
        const resolved = await resolve(url, signal);
        if (signal.aborted) return;
        if (resolved.kind === 'unavailable') { await host.openExternalLink(url, { signal }); return; }
        entryRef = resolved.entryRef;
      }
      const outcome = await openTriageLinkedEntry(host, entryRef, signal);
      if (outcome.kind === 'refused') {
        await presentTriageMountedUiActionFailure(host, outcome.reason === 'unavailable' ? outcome.error : outcome, text);
      }
    } catch (error) {
      if (!isHostCancellation(error, signal)) await presentTriageMountedUiActionFailure(host, error, text);
    }
  };

  if (links.length === 0) return null;
  const entries = read?.scope === readScope ? read.entries : null;
  const heading = text('plugins.triage.tasks.links', 'Links');
  return (
    // A chapter of the Task like the ones around it: a hairline, its heading, its rows.
    <Stack gap="medium">
      <Divider />
      <Step title={heading} testID="triage-task-links">
        {/* A row pads itself; hung out by that much, its mark starts on the page's text edge. */}
        <ItemGroup accessibilityLabel={heading} style={{ marginHorizontal: -theme.spacing.medium }}>
          {links.map(link => {
            const entry = entries?.get(link.url);
            const display = entry?.row?.content == null ? null : projectTriageEntryDisplay(entry.row, text);
            const place = entry?.row?.content?.outcome.locator.displayPath;
            const title = display?.title ?? link.title ?? link.url;
            // Both lines stand from the start, so nothing below moves when the title and state arrive.
            const subtitle = display === null ? hostOf(link.url) : [place, display.lifecycleLabel].filter(part => part?.trim()).join(' · ');
            return (
              <Item
                key={link.url}
                icon={entry === undefined ? <Icon name="link" size="small" tone="secondary" /> : <TriageSourceMark source={entry.entryRef.source} />}
                title={title}
                titleNumberOfLines={1}
                {...(subtitle === undefined || subtitle === '' ? {} : { subtitle, subtitleNumberOfLines: 1 })}
                accessibilityLabel={title}
                onPress={() => open(link.url, entry?.entryRef)}
              />
            );
          })}
        </ItemGroup>
      </Step>
    </Stack>
  );
}
