import * as React from 'react';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import type { QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { measureMountedCollections, renderScreen } from '@/dev/testkit';
import { presentConnectedAccountIdentity } from '@/sync/domains/connectedServices/maskAccountEmail';
import type { ConnectedServiceRegistryEntry } from '@/sync/domains/connectedServices/connectedServiceRegistry';

import { buildConnectedServicesIndexModel } from '../model/buildConnectedServicesIndexModel';
import { ConnectedServicesIndexView } from './ConnectedServicesIndexView';
import { ConnectedServicesUsageFreshness } from './ConnectedServicesSummaryLine';

const CODEX = { pluginId: 'happier.agent.codex', localId: 'openai-codex' } as const;

function entry(
  title: string,
  projectionStatus?: 'loading',
): ConnectedServiceRegistryEntry {
  return {
    serviceId: CODEX.localId,
    service: CODEX,
    connectCommand: 'x',
    supportsOauth: true,
    executable: true,
    projectedTitle: title,
    ...(projectionStatus ? { projectionStatus } : {}),
  } as ConnectedServiceRegistryEntry;
}

const CODEX_AGENT = [{ agentId: 'codex', title: 'Codex', services: [CODEX], defaults: [] }] as const;

function model(projectionStatus?: 'loading', accountIds: readonly string[] = ['work'],
  agentUses: ReadonlyArray<Readonly<{ agentId: string; title: string; services: readonly (typeof CODEX)[]; defaults: readonly never[] }>> = CODEX_AGENT,
  qualifiedGroups: readonly QualifiedConnectedAccountGroupV4[] = [],
  accountStatuses: Readonly<Partial<Record<string, QualifiedConnectedAccountProfileV4['status']>>> = {}) {
  return buildConnectedServicesIndexModel({
    transport: 'advertised-v4',
    entries: [entry('ChatGPT', projectionStatus)],
    qualifiedAccounts: accountIds.map((accountId) => ({
        ref: { service: CODEX, accountId },
        status: accountStatuses[accountId] ?? 'connected',
        authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned',
        credentialRevision: 'r',
        configurationReady: true,
        configurationRevision: null,
        scopes: [],
        providerIdentity: { email: accountId === 'work' ? 'codex@company.com' : `${accountId}@company.com` },
      } as unknown as QualifiedConnectedAccountProfileV4)),
    qualifiedGroups,
    legacyServices: [],
    defaultAccountByServiceKey: {},
    resolveLabel: (candidate) => String(candidate?.projectedTitle ?? ''),
    resolveFallbackEntry: () => null,
    presentDiagnostics: () => ({ primary: null, supportDetails: null }),
    loadingLabel: 'Loading…',
    agentUses: agentUses.map((use) => ({ ...use, services: [...use.services], defaults: [] })),
  });
}

const NO_FACTS = {
  usage: { kind: 'none' },
  planLabel: null,
  subscription: null,
  recoveryCredits: null,
  fetchedAt: null,
  staleSince: null,
  refreshing: false,
  refresh: null,
} as const;

async function render(projectionStatus?: 'loading', options?: Readonly<{
  model?: ReturnType<typeof model>;
  presentation: 'list' | 'grid';
  summary?: Readonly<{ needsYouCount: number; asOf: number | null; staleAt?: number | null }>;
  facts?: typeof NO_FACTS | Readonly<Record<string, unknown>>;
  now?: number;
  compact?: boolean;
  renderAddAccount?: (section: 'agents' | 'tools') => React.ReactNode;
  renderStar?: (testID: string) => React.ReactNode;
  tracker?: PluginUiScrollActivityTracker;
}>) {
  const view = (
    <ConnectedServicesIndexView
      model={options?.model ?? model(projectionStatus)}
      labelsByKey={{}}
      present={(input) =>
        presentConnectedAccountIdentity({
          ...input,
          hidden: false,
          label: input.label ?? null,
          email: input.email ?? null,
          accountId: input.accountId ?? null,
        })
      }
      now={options?.now ?? 0}
      presentation={options?.presentation ?? 'grid'}
      onPresentationChange={vi.fn()}
      compact={options?.compact ?? false}
      summary={{ needsYouCount: options?.summary?.needsYouCount ?? 0 }}
      connectMore={null}
      fixProminence="primary"
      settled={null}
      renderAccount={({ render: draw }) => draw((options?.facts ?? NO_FACTS) as typeof NO_FACTS)}
      renderPool={() => <></>}
      renderStar={(_target, testID) => options?.renderStar?.(testID) ?? null}
      onAddAccount={vi.fn()}
      onSignInAgain={vi.fn()}
      onOpenAccount={vi.fn()}
      onOpenPool={vi.fn()}
      {...(options?.renderAddAccount ? { renderAddAccount: options.renderAddAccount } : {})}
    />
  );
  // The cards are the Collection's grid, laid out at the width it measures, as the page does on its first layout.
  const screen = await renderScreen(
    <ConnectedServicesUsageFreshness asOf={options?.summary?.asOf ?? null}
      staleAt={options?.summary?.staleAt ?? null} now={options?.now ?? 0}>
      <PluginUiScrollActivityProvider tracker={options?.tracker ?? null}>{view}</PluginUiScrollActivityProvider>
    </ConnectedServicesUsageFreshness>,
  );
  await measureMountedCollections(screen);
  return screen;
}

describe('ConnectedServicesIndexView grid', () => {
  it.each(['list', 'grid'] as const)('keeps an unknown held status neutral in %s while explicit sign-out remains actionable', async (presentation) => {
    const held = buildConnectedServicesIndexModel({
      transport: 'legacy', entries: [{ ...entry('ChatGPT'), legacyServiceId: CODEX.localId }],
      qualifiedAccounts: [], qualifiedGroups: [],
      legacyServices: [{ serviceId: CODEX.localId, profiles: [
        { profileId: 'unknown', status: 'future-peer-state' },
        { profileId: 'signed-out', status: 'needs_reauth' },
      ] }],
      defaultAccountByServiceKey: {}, resolveLabel: () => 'ChatGPT', resolveFallbackEntry: () => null,
      presentDiagnostics: () => ({ primary: null, supportDetails: null }), loadingLabel: 'Loading…',
    });
    const screen = await render(undefined, { model: held, presentation });
    expect(screen.findHostByTestId(`connected-services-account:${CODEX.pluginId}/${CODEX.localId}:unknown:sign-in-again`)).toBeNull();
    expect(screen.findHostByTestId(`connected-services-account:${CODEX.pluginId}/${CODEX.localId}:signed-out:sign-in-again`)).not.toBeNull();
    await screen.unmount();
  });
  it('keeps a service group\'s "Used by" line while its description is still read, never "Loading…" (owner 11-01)', async () => {
    const settled = await render();
    expect(settled.getTextContent()).toContain('Codex');
    const reading = await render('loading');
    expect(reading.getTextContent()).not.toContain('Loading…');
    expect(reading.getTextContent()).toContain('Codex');
  });
  it.each(['list', 'grid'] as const)('says stale usage once for the page in %s, and a row only when it differs from the page', async (presentation) => {
    const HOUR = 60 * 60 * 1000;
    const now = 3 * HOUR;
    const staleRow = { ...NO_FACTS, fetchedAt: HOUR, staleSince: HOUR };
    const rowStale = `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:work:stale`;
    const covered = await render(undefined, { presentation, now, facts: staleRow,
      summary: { needsYouCount: 0, asOf: HOUR, staleAt: HOUR + 60_000 } });
    expect(covered.findHostByTestId('connected-services-summary-stale')).not.toBeNull();
    expect(covered.findHostByTestId(rowStale)).toBeNull();
    await covered.unmount();
    // The page's reads are current: the one old row keeps its own line.
    const differs = await render(undefined, { presentation, now, facts: staleRow,
      summary: { needsYouCount: 0, asOf: HOUR, staleAt: null } });
    expect(differs.findHostByTestId('connected-services-summary-stale')).toBeNull();
    expect(differs.findHostByTestId(rowStale)).not.toBeNull();
    await differs.unmount();
  });
  it('offers search on the phone Overview once the accounts no longer fit at a glance, saying when nothing matches', async () => {
    const ids = ['ana', 'ben', 'cleo', 'dev', 'eli', 'fay', 'gus'];
    const row = (id: string) => `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:${id}`;
    const screen = await render(undefined, { model: model(undefined, ids), presentation: 'list', compact: true });
    const field = () => screen.findByTestId('connected-services-index:search');
    expect(field()).not.toBeNull();
    await act(async () => { (field()!.props.onChangeText as (text: string) => void)('cleo'); });
    expect(screen.findHostByTestId(row('cleo'))).not.toBeNull();
    expect(screen.findHostByTestId(row('ana'))).toBeNull();
    await act(async () => { (field()!.props.onChangeText as (text: string) => void)('nobody'); });
    expect(screen.findHostByTestId('connected-services-index:no-match')).not.toBeNull();
    await screen.pressByTestIdAsync('connected-services-index:no-match-clear');
    expect(screen.findHostByTestId(row('ana'))).not.toBeNull();
    await screen.unmount();
    // A short list reads at a glance: no field.
    const short = await render(undefined, { model: model(undefined, ids.slice(0, 3)), presentation: 'list', compact: true });
    expect(short.findByTestId('connected-services-index:search')).toBeNull();
    await short.unmount();
  });
  it('keeps a section\'s add action on the phone Overview, as Gateways and Secrets do', async () => {
    const screen = await render(undefined, {
      presentation: 'list',
      compact: true,
      renderAddAccount: (section) => <React.Fragment key={section}>{`add:${section}`}</React.Fragment>,
    });
    expect(screen.getTextContent()).toContain('add:agents');
    await screen.unmount();
  });
  it('groups a phone\'s cards by kind, two per row, with the purpose line in place of the count (R7 p4-creds)', async () => {
    const kinds = model(undefined, ['work', 'key', 'expired']);
    const keyed = { ...kinds, sheets: kinds.sheets.map((sheet) => ({ ...sheet, canAdd: true, accounts: sheet.accounts.map((account) =>
      account.kind !== 'qualified' ? account
        : account.accountId === 'key' ? { ...account, profile: { ...account.profile, accessMode: 'apiKey' } }
          : account.accountId === 'expired' ? { ...account, status: 'needs_reauth' } : account) })) };
    const screen = await render(undefined, { model: keyed as typeof kinds, presentation: 'grid', compact: true,
      summary: { needsYouCount: 1, asOf: null } });
    const ids = (group: string) => {
      const node = screen.findHostByTestId(`connected-services-index:${group}`);
      return ['work', 'key', 'expired'].filter((id) => node?.findAll((child) => child.props?.testID === `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:${id}`).length);
    };
    expect(ids('needs-you')).toEqual(['expired']);
    expect(ids('agent-accounts')).toEqual(['work']);
    expect(ids('api-keys')).toEqual(['key']);
    // The page's "+" adds; no group or service carries its own Add.
    expect(screen.findHostByTestId(`connected-services-service:${CODEX.pluginId}/${CODEX.localId}:add-account`)).toBeNull();
    expect(screen.getTextContent()).toContain('Sign-ins and keys your agents use.');
    expect(screen.findHostByTestId('connected-services-summary')).toBeNull();
    // Each card names the agents that use it by their marks (D1: the card's right slot).
    expect(screen.findHostByTestId(`connected-services-account:${CODEX.pluginId}/${CODEX.localId}:work:agent:codex`)).not.toBeNull();
    await screen.unmount();
  });

  it('draws an account card as the one Collection card: its agents\' marks top right (four, then +N), its usage as the one band (D1)', async () => {
    const agents = ['codex', 'claude', 'gemini', 'opencode', 'cursor', 'kilo'].map((agentId) => ({ agentId, title: agentId, services: [CODEX], defaults: [] }));
    const refresh = vi.fn();
    const testID = `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:work`;
    const screen = await render(undefined, { model: model(undefined, ['work'], agents), presentation: 'grid',
      renderStar: (starID) => <Text testID={starID}>star</Text>,
      facts: { ...NO_FACTS, planLabel: 'Pro', refresh,
        usage: { kind: 'meters', meters: [{ meterId: 'five-hour', label: '5h', remainingPct: 60, resetsAt: null, status: 'ok' }] } } });
    const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
    // Drawn by the Collection card owner (no foot band, divider or agent strip), not a Home widget frame.
    expect(screen.findAllByType(WidgetFrame).filter((frame) => frame.props.testID === testID)).toHaveLength(0);
    const chrome = screen.findHostByTestId(`${testID}:chrome`);
    expect(chrome).not.toBeNull();
    const inCard = (id: string) => chrome!.findAll((node) => node.props?.testID === id).length > 0;
    for (const agentId of ['codex', 'claude', 'gemini', 'opencode']) expect(inCard(`${testID}:agent:${agentId}`)).toBe(true);
    for (const agentId of ['cursor', 'kilo']) expect(inCard(`${testID}:agent:${agentId}`)).toBe(false);
    expect(screen.findHostByTestId(`${testID}:marks-more`)).not.toBeNull();
    expect(screen.getTextContent()).toContain('+2');
    // The usage meter is the card's one band; the resets it can use live on the account.
    expect(inCard(`${testID}:meters`)).toBe(true);
    expect(screen.findHostByTestId(`${testID}:resets`)).toBeNull();
    expect(screen.getTextContent()).toContain('Pro');
    // ★ and ↻ stay on the card, each its own press.
    expect(inCard(`${testID}:star`)).toBe(true);
    await screen.pressByTestIdAsync(`${testID}:refresh`);
    expect(refresh).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it.each([false, true])('names every agent that uses the account in its card\'s accessible name, past the four marks drawn (phone: %s)', async (compact) => {
    const names = ['Codex', 'Claude', 'Gemini', 'OpenCode', 'Cursor', 'Kilo'];
    const agents = names.map((title) => ({ agentId: title.toLowerCase(), title, services: [CODEX], defaults: [] }));
    const screen = await render(undefined, { model: model(undefined, ['work'], agents), presentation: 'grid', compact });
    const open = screen.findAll((node) => typeof node.props?.onPress === 'function'
      && String(node.props.accessibilityLabel ?? '').startsWith('codex@company.com'));
    expect(open.length).toBeGreaterThan(0);
    expect(open.at(-1)!.props.accessibilityLabel).toContain('Used by Codex, Claude, Gemini, OpenCode, Cursor');
    expect(open.at(-1)!.props.accessibilityLabel).toContain('Kilo');
    await screen.unmount();
  });

  it('tells two unnamed API keys of one service apart on the phone card, where a cut title hides its number', async () => {
    const kinds = model(undefined, ['first', 'second']);
    const keys = { ...kinds, sheets: kinds.sheets.map((sheet) => ({ ...sheet, accounts: sheet.accounts.map((account) => account.kind === 'qualified'
      ? { ...account, profile: { ...account.profile, accessMode: 'apiKey', providerIdentity: {} } } : account) })) };
    const textOf = (node: { children: readonly unknown[] }): string => node.children
      .map((child) => typeof child === 'string' ? child : textOf(child as { children: readonly unknown[] })).join('|');
    const cards = async (compact: boolean) => {
      const screen = await render(undefined, { model: keys as typeof kinds, presentation: 'grid', compact });
      const texts = ['first', 'second'].map((id) =>
        textOf(screen.findHostByTestId(`connected-services-account:${CODEX.pluginId}/${CODEX.localId}:${id}:chrome`)!));
      await screen.unmount();
      return texts;
    };
    const [first, second] = await cards(true);
    expect(first).toContain('API key');
    expect(first).not.toContain('API key ·');
    expect(second).toContain('API key · 2');
    // A wide card keeps its own line.
    expect((await cards(false)).join()).not.toContain('API key · 2');
  });

  it('keeps every account card mounted below the fold, so "Refresh all" reads each account again', async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `account-${index}`);
    // The page's scroller with one line of the page in view.
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, subscribe: () => () => {},
      getWindow: () => ({ top: 0, bottom: 1 }), measureSpan: async () => ({ top: 0, height: 4000 }),
      invalidateLayout() {}, getLayoutRevision: () => 0,
    };
    const screen = await render(undefined, { model: model(undefined, ids), presentation: 'grid', tracker });
    for (const id of ids) expect(screen.findHostByTestId(`connected-services-account:${CODEX.pluginId}/${CODEX.localId}:${id}`), id).not.toBeNull();
    await screen.unmount();
  });

  it('gives a signed-out account card\'s right slot to its Sign in, the reason in the band, said once (D1)', async () => {
    const kinds = model(undefined, ['expired']);
    const signedOut = { ...kinds, sheets: kinds.sheets.map((sheet) => ({ ...sheet, canAdd: true, accounts: sheet.accounts.map((account) =>
      account.kind === 'qualified' ? { ...account, status: 'needs_reauth' } : account) })) };
    const testID = `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:expired`;
    const screen = await render(undefined, { model: signedOut as typeof kinds, presentation: 'grid' });
    const chrome = screen.findHostByTestId(`${testID}:chrome`);
    expect(chrome).not.toBeNull();
    expect(chrome!.findAll((node) => node.props?.testID === `${testID}:sign-in-again`).length).toBeGreaterThan(0);
    expect(chrome!.findAll((node) => node.props?.testID === `${testID}:agent:codex`)).toHaveLength(0);
    await screen.unmount();
  });

  it('draws a phone\'s two-per-row account card as the Collection card too, its agents\' marks top right (D1)', async () => {
    const testID = `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:work`;
    const screen = await render(undefined, { presentation: 'grid', compact: true });
    const chrome = screen.findHostByTestId(`${testID}:chrome`);
    expect(chrome).not.toBeNull();
    expect(chrome!.findAll((node) => node.props?.testID === `${testID}:agent:codex`).length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('names the pool using the account now first on its card, never under "+N"', async () => {
    // Only the last of the three pools uses this account now.
    const pools = ['Night', 'Work', 'Spare'].map((displayName) => ({
      v: 1, ref: { service: CODEX, groupId: displayName }, displayName, activeConnectedAccountId: displayName === 'Spare' ? 'work' : null,
      policy: { strategy: 'least_limited', autoSwitch: true }, members: [{ connectedAccountId: 'work', priority: 0, enabled: true }],
    }) as unknown as QualifiedConnectedAccountGroupV4);
    const screen = await render(undefined, { model: model(undefined, ['work'], undefined, pools), presentation: 'grid' });
    expect(screen.getTextContent()).toContain('Spare · in use · Night · +1');
    await screen.unmount();
  });

  it('draws a phone\'s Needs-you accounts as the one Collection card, each across the row: Sign in top right, the reason in the band', async () => {
    const signedOut = model(undefined, ['work', 'expired', 'lapsed'], undefined, [], {
      expired: 'needs_reauth',
      lapsed: 'needs_reauth',
    });
    expect(signedOut.sheets[0]?.canAdd).toBe(true);
    const screen = await render(undefined, { model: signedOut, presentation: 'grid', compact: true,
      summary: { needsYouCount: 2, asOf: null } });
    await measureMountedCollections(screen, { width: 390 });
    const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
    const cardID = (id: string) => `connected-services-account:${CODEX.pluginId}/${CODEX.localId}:${id}`;
    const has = (node: ReturnType<typeof screen.findHostByTestId>, testID: string) => node!.findAll((child) => child.props?.testID === testID).length > 0;
    const needsYou = screen.findHostByTestId('connected-services-index:needs-you');
    for (const id of ['expired', 'lapsed']) {
      const testID = cardID(id);
      expect(screen.findAllByType(WidgetFrame).filter((frame) => frame.props.testID === testID)).toHaveLength(0);
      expect(has(needsYou, `${testID}:chrome`)).toBe(true);
      const chrome = screen.findHostByTestId(`${testID}:chrome`);
      const band = screen.findHostByTestId(`${testID}:chrome.body`);
      // Sign in is the card's right slot, never inside the band, where a native press cannot reach it.
      expect(has(chrome, `${testID}:sign-in-again`)).toBe(true);
      expect(band!.findAll((node) => typeof node.props?.onPress === 'function')).toHaveLength(0);
      expect(has(band, `${testID}:sign-in-reason`)).toBe(true);
      expect(has(chrome, `${testID}:agent:codex`)).toBe(false);
    }
    // One primary per view: only the first fix is filled.
    const display = (id: string) => screen.findAll((node) => node.props?.testID === `${cardID(id)}:sign-in-again` && node.props.display !== undefined)[0]?.props.display;
    expect(['expired', 'lapsed'].map(display)).toEqual(['default', 'secondary']);
    // Across the row on a phone, while the kinds below keep two per row.
    const width = (id: string) => ([screen.findHostByTestId(`${cardID(id)}:card`)!.props.style].flat(Infinity) as Array<{ width?: unknown } | null>)
      .reduce<number>((found, style) => typeof style?.width === 'number' ? style.width : found, 0);
    expect(width('expired')).toBeGreaterThan(300);
    expect(width('work')).toBeLessThan(195);
    await screen.unmount();
  });
});
