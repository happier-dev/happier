/**
 * The band's Runs through row lists sources with the Runs-through content model's own rows (UI refinements
 * ruling 2026-11-19): a Provider source reads the label and the one state `buildSessionRouteSourceRows` gives
 * it everywhere else, and the chosen source's usage line sits under the control.
 */
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Text } from 'react-native';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import { act, renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { createProviderConnectionViewFixture } from '@/dev/testkit/harness/providerSettingsHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

const { buildSessionRouteSourceRows, presentSessionRouteSourceSubtitle } =
  await import('@/providers/session/buildSessionRouteSourceRows');
const { DropdownMenu } =
  await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SessionModelRunsThrough } = await import('./SessionModelRunsThrough');

const AGENT = 'agent:happier.agent.claude/claude';
const id = (value: string) => ProviderConnectionIdSchema.parse(value);
const option = (providerConnectionId: string | null) => ({
  value: {
    agentTargetKey: AGENT,
    providerConnectionId:
      providerConnectionId === null ? null : id(providerConnectionId),
    modelId: 'sonnet',
  },
  label: 'Sonnet 5.5',
  source: {
    label: providerConnectionId ?? 'Claude subscription · Work pool',
    native: providerConnectionId === null,
  },
});
const routeRows = buildSessionRouteSourceRows({
  declarationContext: { kind: 'account' },
  agentTargetKey: AGENT,
  isGateway: () => false,
  views: [
    createProviderConnectionViewFixture({
      connectionId: 'pc_key',
      providerName: 'Anthropic API key',
      displayName: 'Personal',
      role: 'named',
      displayNameMode: 'custom',
    }),
    createProviderConnectionViewFixture({
      connectionId: 'pc_hidden',
      providerName: 'Vercel AI Gateway',
      displayName: 'Team',
      role: 'named',
      displayNameMode: 'custom',
    }),
    createProviderConnectionViewFixture({
      connectionId: 'pc_off',
      providerName: 'OpenRouter',
      displayName: 'Work',
      role: 'named',
      displayNameMode: 'custom',
      authorized: false,
      authorizationError: createProviderErrorV1(
        'provider_endpoint_unreachable',
      ),
    }),
  ],
  shownSources: [
    { connectionId: 'pc_key', rows: [{}] },
    { connectionId: 'pc_off', rows: [{}] },
  ],
  hiddenSources: [{ connectionId: 'pc_hidden', modelCount: 1 }],
}).providers;
const group = {
  key: 'sonnet',
  upstreamRef: { vendor: 'anthropic', vendorModelId: 'sonnet' },
  sourceCount: 3,
  sources: [
    {
      key: 'native',
      providerConnectionId: null,
      state: 'ready' as const,
      hidden: false,
      options: [option(null)],
    },
    {
      key: 'key',
      providerConnectionId: 'pc_key',
      state: 'ready' as const,
      hidden: false,
      options: [option('pc_key')],
    },
    {
      key: 'hidden',
      providerConnectionId: 'pc_hidden',
      state: 'ready' as const,
      hidden: true,
      options: [],
    },
    {
      key: 'off',
      providerConnectionId: 'pc_off',
      state: 'needs-key' as const,
      hidden: false,
      options: [option('pc_off')],
    },
  ],
};

describe('SessionModelRunsThrough', () => {
  it("lists Provider sources with the Runs-through content model's own label and state", async () => {
    const screen = await renderScreen(
      <SessionModelRunsThrough
        group={group}
        selectedKey={JSON.stringify([AGENT, 'pc_key', 'sonnet'])}
        sourceLabel={() => 'Claude subscription · Work pool'}
        routeRows={routeRows}
        onPick={() => {}}
      />,
    );
    try {
      const items = screen.root.findByType(DropdownMenu).props.items as ReadonlyArray<{
        title: string;
        subtitle?: string;
      }>;
      for (const row of routeRows) {
        expect(items).toContainEqual(
          expect.objectContaining({
            title: row.label,
            subtitle: presentSessionRouteSourceSubtitle(row),
          }),
        );
      }
      expect(items.map((item) => item.title)).toContain(
        'Claude subscription · Work pool',
      );
    } finally {
      await screen.unmount();
    }
  });

  it('ends the source menu with Add provider when the picker can add one, and only then', async () => {
    const onAddProvider = vi.fn();
    const onPick = vi.fn();
    const menu = (add: boolean) => (
      <SessionModelRunsThrough
        group={group}
        selectedKey={JSON.stringify([AGENT, 'pc_key', 'sonnet'])}
        sourceLabel={() => 'Claude subscription · Work pool'}
        routeRows={routeRows}
        onPick={onPick}
        onAddProvider={add ? onAddProvider : undefined}
      />
    );
    const screen = await renderScreen(menu(true));
    try {
      const props = () => screen.root.findByType(DropdownMenu).props;
      const last = props().items.at(-1)!;
      expect(last.title).toBe(t('settingsProvidersCollection.addProvider'));
      await act(async () => props().onSelect(last.id));
      expect(onAddProvider).toHaveBeenCalledTimes(1);
      expect(onPick).not.toHaveBeenCalled();
      await screen.update(menu(false));
      expect(props().items).toHaveLength(group.sources.length);
    } finally {
      await screen.unmount();
    }
  });

  it("shows the chosen source's usage under its control, once", async () => {
    const renderUsage = vi.fn(
      (source: { providerConnectionId: string | null }) => (
        <Text testID={`usage:${source.providerConnectionId}`}>usage</Text>
      ),
    );
    const screen = await renderScreen(
      <SessionModelRunsThrough
        group={group}
        selectedKey={JSON.stringify([AGENT, 'pc_key', 'sonnet'])}
        sourceLabel={() => 'Claude subscription · Work pool'}
        routeRows={routeRows}
        renderUsage={renderUsage}
        onPick={() => {}}
      />,
    );
    try {
      expect(screen.findByTestId('usage:pc_key')).not.toBeNull();
      expect(
        screen.findAll(
          (node) =>
            typeof node.type === 'string' &&
            typeof node.props?.testID === 'string' &&
            node.props.testID.startsWith('usage:'),
        ),
      ).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('offers the remaining ready route while the selected source is unavailable', async () => {
    const { selectSessionModelPickerSourceGroups } = await import('./selectSessionModelPickerSourceGroups');
    const { sessionModelSelectionKey } = await import('./sessionModelSelectionKey');
    const unavailable = { ...option('pc_off'), upstreamRef: group.upstreamRef, sourceState: 'unavailable' as const };
    const ready = { ...option('pc_key'), upstreamRef: group.upstreamRef };
    const [routes] = selectSessionModelPickerSourceGroups([{ id: 'models', options: [unavailable, ready] }]);
    const pick = vi.fn();
    const screen = await renderScreen(
      <SessionModelRunsThrough
        group={routes!}
        selectedKey={sessionModelSelectionKey(unavailable.value)}
        sourceLabel={(source) => source.key}
        routeRows={routeRows}
        onPick={pick}
      />,
    );
    try {
      expect(screen.findByTestId('model-picker-runs-through:sources')).not.toBeNull();
      const menu = screen.findByType(DropdownMenu);
      expect(menu.props.selectedId).toBe(routes!.sources[0]?.key);
      const readyItem = menu.props.items[0];
      expect(readyItem.title).toBe(routeRows.find(row => row.connectionId === 'pc_key')?.label);
      await act(async () => menu.props.onSelect(readyItem.id));
      expect(pick).toHaveBeenCalledWith(expect.objectContaining({ options: [ready] }));
    } finally {
      await screen.unmount();
    }
  });

  it('shows both ready sources’ distinct usage on the two-source switch', async () => {
    const paid = { ...group.sources[1]!, key: 'paid', providerConnectionId: 'pc_paid', options: [option('pc_paid')] };
    const primary = group.sources[1]!;
    const screen = await renderScreen(
      <SessionModelRunsThrough
        group={{ ...group, sourceCount: 2, sources: [primary, paid] }}
        selectedKey={JSON.stringify([AGENT, 'pc_key', 'sonnet'])}
        sourceLabel={(source) => source.key === 'paid' ? 'Paid gateway' : 'Personal gateway'}
        renderUsage={(source, comparisonLabel) => <Text testID={`usage:${source.key}`}>
          {`${comparisonLabel}: ${source.key === 'paid' ? '$20 at 17:00' : '$2 at 12:00'}`}
        </Text>}
        onPick={() => {}}
      />,
    );
    try {
      expect(screen.findByTestId('model-picker-runs-through:switch')).not.toBeNull();
      expect(screen.findByTestId('usage:paid')?.props.children).toBe('Paid gateway: $20 at 17:00');
      expect(screen.findByTestId('usage:key')?.props.children).toBe('Personal gateway: $2 at 12:00');
    } finally {
      await screen.unmount();
    }
  });

  it('names its source button with the value, says it opens a menu, and lets the source line open it too', async () => {
    const { IconButton } = await import('@/components/ui/buttons/IconButton');
    const screen = await renderScreen(
      <SessionModelRunsThrough group={group} selectedKey={JSON.stringify([AGENT, 'pc_key', 'sonnet'])}
        sourceLabel={() => 'Claude subscription · Work pool'} routeRows={routeRows} onPick={() => {}} />,
    );
    try {
      const button = screen.root.findAll((node) => node.type === IconButton
        && node.props.testID === 'model-picker-runs-through:sources')[0]!;
      const keyRow = routeRows.find((row) => row.connectionId === 'pc_key')!;
      expect(button.props.accessibilityLabel).toContain(keyRow.label);
      expect(button.props.hasPopup).toBe('menu');
      expect(button.props.expanded).toBe(false);
      // The source line is a second target for the same menu, under the same name (opening it mounts the
      // real popover, which this node environment cannot host; the live frames open it).
      const value = screen.findByTestId('model-picker-runs-through:value-press');
      expect(value?.props.accessibilityLabel).toBe(button.props.accessibilityLabel);
      expect(typeof value?.props.onPress).toBe('function');
      // On a phone the menu floats from its button rather than replacing the picker (owner 11-18 decision 2).
      expect(screen.root.findByType(DropdownMenu).props.popoverPhonePresentation).toBe('anchored');
    } finally {
      await screen.unmount();
    }
  });
});
