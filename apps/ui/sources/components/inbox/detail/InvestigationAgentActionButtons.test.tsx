import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentActionButton } from '@happier-dev/plugin-ui/components';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

import { InvestigationAgentActionButtons } from './InvestigationAgentActionButtons';

afterEach(standardCleanup);

it('R15-D7: several configured actions are one control; the others launch from its menu in their own mode', async () => {
  const onLaunch = vi.fn();
  const screen = await renderScreen(
    <InvestigationAgentActionButtons
      actions={[
        {
          actionId: 'investigate',
          label: 'Investigate',
          launchMode: 'start',
          startable: true,
        },
        {
          actionId: 'fix',
          label: 'Fix this deploy',
          launchMode: 'review',
          startable: true,
        },
      ]}
      pending={false}
      compact={false}
      onLaunch={onLaunch}
    />,
  );
  try {
    const buttons = screen.findAllByType(AgentActionButton);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.title).toBe('Investigate');
    const items =
      buttons[0]!.props.groups?.flatMap(
        (group: { items: readonly { id: string; label: string }[] }) =>
          group.items,
      ) ?? [];
    expect(items.map((item: { label: string }) => item.label)).toEqual([
      'Fix this deploy',
    ]);
    await act(async () => {
      buttons[0]!.props.onSelectDestination?.(items[0]!.id);
    });
    expect(onLaunch).toHaveBeenCalledWith('review', 'fix');
  } finally {
    await screen.unmount();
  }
});

it('R10 D7: while the catalog first reads, the page’s default record keeps its place, pending; nothing to offer yet says it reads', async () => {
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const screen = await renderScreen(
    <InvestigationAgentActionButtons
      actions={[{ label: 'Investigate', launchMode: 'review', startable: true }]}
      pending={false}
      compact={false}
      catalogOutcome={{ kind: 'loading' }}
      onRetry={() => {}}
      onLaunch={() => {}}
    />,
  );
  try {
    const buttons = screen.findAllByType(AgentActionButton);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props.title).toBe('Investigate');
    expect(buttons[0]!.props.pending).toBe(true);
    expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
  const empty = await renderScreen(
    <InvestigationAgentActionButtons actions={[]} pending={false} compact={false} catalogOutcome={{ kind: 'loading' }}
      onLaunch={() => {}} />,
  );
  try {
    expect(empty.findAllByType(AgentActionButton)).toHaveLength(0);
    expect(empty.findAllByType(SurfaceStateCard)).toHaveLength(1);
  } finally {
    await empty.unmount();
  }
});

it('reveals the settled catalog diagnostic and lets the person retry', async () => {
  const reason = 'plugin_surface_client_action_unavailable';
  const onRetry = vi.fn();
  const line = 'investigation.agentActions.unavailable';
  const screen = await renderScreen(
    <InvestigationAgentActionButtons actions={[]} pending={false} compact={false}
      catalogOutcome={{ kind: 'unavailable', code: reason }} onRetry={onRetry} onLaunch={() => {}} />,
  );
  try {
    expect(screen.getTextContent()).not.toContain(reason);
    await screen.pressByTestIdAsync(`${line}-details-toggle`);
    expect(screen.getTextContent()).toContain(reason);
    await screen.pressByTestIdAsync(`${line}-action`);
    expect(onRetry).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});
