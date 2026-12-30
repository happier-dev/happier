// @vitest-environment jsdom
import * as React from 'react';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createPluginUiRnwSemanticSurfaceAdapter } from '../testing/index.js';
import { defineUiSurface } from '../surfaceEntry.js';
import {
  AgentActionButton,
  type AgentActionLaunchMode,
} from './AgentActionButton.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(element: () => React.ReactElement) {
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'agent-action-button', mountNonce: 'one' },
    authorPlugin: { id: 'happier.test', version: '0.0.0' },
    surface: defineUiSurface(element),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
  });
  mounted.push(fixture);
  return fixture;
}

describe('AgentActionButton (owner ruling 2026-11-07 "Agent actions: one shared flow")', () => {
  it.each(['start', 'review'] as const)(
    "runs the main press in the action's own launch mode (%s)",
    async (launchMode) => {
      const launches: AgentActionLaunchMode[] = [];
      const fixture = await mount(() => (
        <AgentActionButton
          title="Fix with Claude"
          launchMode={launchMode}
          onLaunch={(mode) => {
            launches.push(mode);
          }}
        />
      ));
      await fixture.press(
        await fixture.getByRole('button', { name: 'Fix with Claude' }),
      );
      expect(launches).toEqual([launchMode]);
    },
  );

  // Triage ORCH 01:40Z: a split whose launch is not ready yet read as dead (disabled, no look, no reason).
  it('reads busy while its launch is pending, and both presses wait', async () => {
    const launches: AgentActionLaunchMode[] = [];
    const fixture = await mount(() => (
      <AgentActionButton title="Investigate" launchMode="review" pending onLaunch={(mode) => { launches.push(mode); }} />
    ));
    const face = await fixture.getByRole('button', { name: 'Investigate' });
    expect(face.state).toMatchObject({ busy: true });
    expect((await fixture.getByRole('button', { name: 'Investigate options' })).state).toMatchObject({ disabled: true });
    await expect(fixture.press(face)).rejects.toThrow(/no longer pressable/);
    expect(launches).toEqual([]);
  });

  it('keeps its words readable while its launch is pending', async () => {
    await mount(() => <AgentActionButton title="Investigate" launchMode="review" pending onLaunch={() => {}} />);
    const label = [...document.querySelectorAll<HTMLElement>('*')].find(node => node.children.length === 0 && node.textContent === 'Investigate');
    const inks: string[] = [];
    for (let node = label ?? null; node !== null; node = node.parentElement) inks.push(getComputedStyle(node).opacity);
    expect(inks.length).toBeGreaterThan(0);
    expect(inks).not.toContain('0');
  });

  it('offers the other launch, and editing the action, on its chevron', async () => {
    const launches: AgentActionLaunchMode[] = [];
    let edits = 0;
    const fixture = await mount(() => (
      <AgentActionButton
        title="Fix"
        launchMode="start"
        onLaunch={(mode) => {
          launches.push(mode);
        }}
        onEdit={() => {
          edits += 1;
        }}
      />
    ));
    await fixture.press(
      await fixture.getByRole('button', { name: 'Fix options' }),
    );
    await fixture.press(
      await fixture.getByRole('menuitem', { name: 'Add instructions…' }),
    );
    await fixture.press(
      await fixture.getByRole('button', { name: 'Fix options' }),
    );
    await fixture.press(
      await fixture.getByRole('menuitem', { name: 'Start now' }),
    );
    await fixture.press(
      await fixture.getByRole('button', { name: 'Fix options' }),
    );
    await fixture.press(
      await fixture.getByRole('menuitem', { name: 'Edit action…' }),
    );
    expect(launches).toEqual(['review', 'start']);
    expect(edits).toBe(1);
  });

  // Lab agents-at-work-1227 `split`: Start now, Add instructions…, Send to a Session…, a line, Edit action….
  it('keeps where the same action can go with its launches, and parts editing it from them', async () => {
    const selected: string[] = [];
    const fixture = await mount(() => (
      <AgentActionButton title="Start with Claude" actionName="Start" launchMode="start" onLaunch={() => undefined}
        onEdit={() => { selected.push('edit'); }}
        destinations={[{ id: 'send', icon: 'chat', label: 'Send to a Session…' }]}
        onSelectDestination={(id) => { selected.push(id); }} />
    ));
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    const rows = [...document.querySelectorAll('[role="menuitem"], [role="separator"]')]
      .map((node) => node.getAttribute('role') === 'separator' ? 'line' : node.textContent?.trim());
    expect(rows).toEqual(['Start now', 'Add instructions…', 'Send to a Session…', 'line', 'Edit action…']);
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Send to a Session…' }));
    await fixture.press(await fixture.getByRole('button', { name: 'Start options' }));
    await fixture.press(await fixture.getByRole('menuitem', { name: 'Edit action…' }));
    expect(selected).toEqual(['send', 'edit']);
  });

  it("lists the caller's other destinations after the launch choices and hands their ids back", async () => {
    const selected: string[] = [];
    const fixture = await mount(() => (
      <AgentActionButton
        title="Fix"
        launchMode="review"
        onLaunch={() => undefined}
        groups={[
          {
            id: 'recent',
            accessibilityLabel: 'Send to a Session',
            items: [{ id: 'session-a', label: 'Investigate sign in' }],
          },
        ]}
        onSelectDestination={(id) => {
          selected.push(id);
        }}
      />
    ));
    await fixture.press(
      await fixture.getByRole('button', { name: 'Fix options' }),
    );
    await expect(
      fixture.queryByRole('menuitem', { name: 'Edit action…' }),
    ).resolves.toBeUndefined();
    await fixture.press(
      await fixture.getByRole('menuitem', { name: 'Investigate sign in' }),
    );
    expect(selected).toEqual(['session-a']);
  });

  it.each([false, true])(
    "parts the caller's other actions from this action's own choices (labels %s)",
    async (showGroupLabels) => {
      const fixture = await mount(() => (
        <AgentActionButton
          title="Investigate"
          launchMode="start"
          onLaunch={() => undefined}
          onEdit={() => undefined}
          groups={[
            {
              id: 'other-agent-actions',
              accessibilityLabel: 'More',
              items: [{ id: 'fix', label: 'Fix this deploy' }],
            },
          ]}
          showGroupLabels={showGroupLabels}
          onSelectDestination={() => undefined}
        />
      ));
      await expect(fixture.queryByRole('separator')).resolves.toBeUndefined();
      await fixture.press(
        await fixture.getByRole('button', { name: 'Investigate options' }),
      );
      const rows = [...document.querySelectorAll('[role="menuitem"], [role="separator"]')]
        .map((node) => node.getAttribute('role') === 'separator' ? 'line' : node.textContent?.trim());
      expect(rows).toEqual(['Start now', 'Add instructions…', 'line', 'Edit action…', 'line', 'Fix this deploy']);
    },
  );
});
