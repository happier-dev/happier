// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { defineUiSurface, EmptyState, Text, type MarkdownProps } from '@happier-dev/plugin-ui';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { TriageActivityAgentProvider } from './activityAgent.js';
import { TriageActivityTimeline, type TriageActivityEventV1 } from './activityTimeline.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW_MS = 1_760_000_000_000;
const HOUR_MS = 3_600_000;
const mounted: PluginUiTestkit[] = [];

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(Body: () => React.ReactElement, markdown?: (input: MarkdownProps) => React.ReactElement): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'activity-fixture', mountNonce: 'activity-mount' },
      authorPlugin: { id: 'happier.example.source', version: '0.0.0' },
      surface: context => {
        const entry = defineUiSurface(() => <Body />)(context) as React.ReactElement<{ presentationHost?: unknown }>;
        return markdown === undefined ? entry : React.cloneElement(entry, { presentationHost: { renderMarkdown: markdown, renderIcon: () => null } });
      },
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({
        overlays: true,
        physicalFocus: target => { target.focus(); return true; },
      }),
      launchInput: null,
    });
  });
  mounted.push(fixture);
  return fixture;
}

const EMPTY = <EmptyState title="Nothing happened yet" description="The provider recorded no activity." />;

function event(id: string, hoursAgo: number | null, summary: string, extra: Partial<TriageActivityEventV1> = {}): TriageActivityEventV1 {
  return { id, atMs: hoursAgo === null ? null : NOW_MS - hoursAgo * HOUR_MS, kind: 'other', summary, ...extra };
}

describe('TriageActivityTimeline', () => {
  it('keeps source-rendered remark content inside its quote instead of reparsing it as Markdown text', async () => {
    const events = [event('image-comment', 1, 'Commented', { quote: <Text value="Picture content" /> })];
    const page = await mount(() => <TriageActivityTimeline events={events} locale="en" nowMs={NOW_MS}
      accessibilityLabel="Activity" empty={EMPTY} />, input => {
      // An incumbent Markdown parser consumes text. A source-rendered quote must never reach it.
      expect(typeof input.value).toBe('string');
      return <Text value={input.value} />;
    });
    await expect(page.getByText('Picture content')).resolves.toBeDefined();
  });

  it('shows the words of a remark written with HTML, never its tags', async () => {
    const quote = '<details>\n<summary>Failure details</summary>\n\nThe **build** stopped.<br>Run it again.\n</details>\n<!-- bot state -->';
    let shown = '';
    const page = await mount(() => <TriageActivityTimeline events={[event('note:bot', 1, 'Commented', { kind: 'comment', actor: 'Mara', quote })]}
      locale="en" nowMs={NOW_MS} accessibilityLabel="Activity" empty={EMPTY} />, input => {
      shown = input.value;
      return <Text value="Remark" />;
    });
    await expect(page.getByText('Remark')).resolves.toBeDefined();
    expect(shown).toContain('Failure details');
    expect(shown).toContain('The **build** stopped. Run it again.');
    expect(shown).not.toMatch(/[<>]|bot state/);
  });

  it('reads every merged collection as one chronological stream, undated last', async () => {
    // Two collections handed over back to back, each in its own order, as a source merges them.
    const events = [
      event('event:closed', 1, 'Closed the issue'),
      event('event:undated', null, 'Added a label'),
      event('note:first', 30, 'Commented', { kind: 'comment', actor: 'Mara', quote: 'Can we keep the flag for one release?' }),
      event('event:pushed', 5, 'Pushed a commit', { kind: 'change', detail: 'flag client rounding' }),
    ];
    const page = await mount(() => (
      <TriageActivityTimeline events={events} locale="en" nowMs={NOW_MS}
        accessibilityLabel="Activity" empty={EMPTY} />
    ));

    await expect(page.getByText('Mara')).resolves.toBeDefined();
    // A remark's own words are quoted under its sentence, not folded into it.
    await expect(page.getByText('Can we keep the flag for one release?')).resolves.toBeDefined();
    await expect(page.getByText('flag client rounding')).resolves.toBeDefined();
    const text = document.body.textContent ?? '';
    const order = ['Commented', 'Pushed a commit', 'Closed the issue', 'Added a label'].map((summary) => text.indexOf(summary));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    await expect(page.queryByText('Nothing happened yet')).resolves.toBeUndefined();
  });

  it('mixes the mounting Triage target\'s Session events into the stream and ends with its agent tail before the composer', async () => {
    const agent = {
      events: [event('happier-session:s1', 3, 'Fixed the lint error', { kind: 'session', actor: 'Codex' })],
      tail: <Text value="Agent card" />,
    };
    const sourceEvents = [event('note:old', 10, 'Opened the pull request'), event('event:new', 1, 'Checks failed')];
    await mount(() => (
      <TriageActivityAgentProvider value={agent}>
        <TriageActivityTimeline events={sourceEvents} locale="en" nowMs={NOW_MS}
          accessibilityLabel="Activity" empty={EMPTY} footer={<Text value="Comment box" />} />
      </TriageActivityAgentProvider>
    ));
    const text = document.body.textContent ?? '';
    const order = ['Opened the pull request', 'Fixed the lint error', 'Checks failed', 'Agent card', 'Comment box']
      .map((words) => text.indexOf(words));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
  });

  it('re-reads through the source once per page refresh, never on mount, and draws no refresh control of its own', async () => {
    const reads: string[] = [];
    let bump: () => void = () => undefined;
    function Page(): React.ReactElement {
      const [generation, setGeneration] = React.useState(0);
      bump = () => setGeneration((value) => value + 1);
      return (
        <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration: generation }}>
          <TriageActivityTimeline events={[event('note', 1, 'Commented')]} locale="en" nowMs={NOW_MS}
            accessibilityLabel="Activity" empty={EMPTY}
            refresh={{ label: 'Re-read this activity', pending: false, onRefresh: () => { reads.push('read'); } }} />
        </TriageActivityAgentProvider>
      );
    }
    const page = await mount(() => <Page />);
    expect(reads).toEqual([]);
    await expect(page.queryByRole('button', { name: 'Re-read this activity' })).resolves.toBeUndefined();
    await act(async () => { bump(); });
    expect(reads).toEqual(['read']);
    await act(async () => { bump(); });
    expect(reads).toEqual(['read', 'read']);
  });

  it('keeps each collection\'s own continuation and merges the next page into the same stream', async () => {
    const calls: string[] = [];
    function Paged(): React.ReactElement {
      const [events, setEvents] = React.useState<readonly TriageActivityEventV1[]>([
        event('note:recent', 2, 'Commented recently', { kind: 'comment', actor: 'Jonas' }),
      ]);
      const [more, setMore] = React.useState(true);
      return (
        <TriageActivityTimeline events={events} locale="en" nowMs={NOW_MS}
          accessibilityLabel="Activity" empty={EMPTY}
          continuations={more ? [{
            key: 'notes', title: 'Show earlier notes', pending: false, reads: 'earlier',
            onLoadMore: () => {
              calls.push('notes');
              setMore(false);
              setEvents((current) => [...current, event('note:earlier', 20, 'Opened the issue', { kind: 'state', actor: 'Priya' })]);
            },
          }] : []}
        />
      );
    }
    const page = await mount(Paged);
    // Newest-first notes read EARLIER remarks next, so the control sits above the stream.
    const before = document.body.textContent ?? '';
    expect(before.indexOf('Show earlier notes')).toBeGreaterThanOrEqual(0);
    expect(before.indexOf('Show earlier notes')).toBeLessThan(before.indexOf('Commented recently'));

    await act(async () => { await page.press(await page.getByRole('button', { name: 'Show earlier notes' })); });

    expect(calls).toEqual(['notes']);
    await expect(page.queryByRole('button', { name: 'Show earlier notes' })).resolves.toBeUndefined();
    const text = document.body.textContent ?? '';
    // The earlier page lands before the remark already on screen, not stapled after it.
    expect(text.indexOf('Opened the issue')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Opened the issue')).toBeLessThan(text.indexOf('Commented recently'));
  });

  it('says nothing happened instead of drawing an empty rail', async () => {
    const page = await mount(() => (
      <TriageActivityTimeline events={[]} locale="en" nowMs={NOW_MS} accessibilityLabel="Activity" empty={EMPTY} />
    ));
    await expect(page.getByText('Nothing happened yet')).resolves.toBeDefined();
  });

  it('retains focus inside the timeline when activating Show earlier comments removes the button on the final page', async () => {
    function Paged(): React.ReactElement {
      const [events, setEvents] = React.useState<readonly TriageActivityEventV1[]>([
        event('event:opened', 48, 'Opened the issue', { kind: 'state', actor: 'Mara' }),
        event('note:recent', 2, 'Commented recently', { kind: 'comment', actor: 'Jonas' }),
      ]);
      const [more, setMore] = React.useState(true);
      return (
        <TriageActivityTimeline events={events} locale="en" nowMs={NOW_MS}
          accessibilityLabel="Activity" empty={EMPTY}
          continuations={more ? [{
            key: 'comments', title: 'Show earlier comments', pending: false, reads: 'earlier',
            onLoadMore: () => {
              setMore(false);
              setEvents((current) => [...current, event('note:earlier', 20, 'Earlier comment', { kind: 'comment', actor: 'Priya' })]);
            },
          }] : []}
        />
      );
    }
    const page = await mount(Paged);
    await page.getByRole('button', { name: 'Show earlier comments' });
    const button = [...document.querySelectorAll<HTMLElement>('[role="button"],button')]
      .find(node => node.textContent === 'Show earlier comments');
    if (!button) throw new Error('Expected the Show earlier comments button');
    await act(async () => { button.focus(); });
    expect(document.activeElement).toBe(button);

    await act(async () => {
      const eventInit = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true };
      const control = document.activeElement;
      control?.dispatchEvent(new KeyboardEvent('keydown', eventInit));
      control?.dispatchEvent(new KeyboardEvent('keyup', eventInit));
      control?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    await expect(page.queryByRole('button', { name: 'Show earlier comments' })).resolves.toBeUndefined();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).not.toBeNull();
    expect(document.activeElement?.textContent ?? '').toContain('Earlier comment');
  });

  it('keeps focus on Show earlier comments across an async page load when more pages remain, then retains focus when the final page removes it', async () => {
    let finishPage: (() => void) | null = null;
    function MultiPage(): React.ReactElement {
      const [events, setEvents] = React.useState<readonly TriageActivityEventV1[]>([
        event('event:opened', 48, 'Opened the issue', { kind: 'state', actor: 'Mara' }),
        event('note:recent', 2, 'Commented recently', { kind: 'comment', actor: 'Jonas' }),
      ]);
      const [pagesLeft, setPagesLeft] = React.useState(2);
      const [pending, setPending] = React.useState(false);
      return (
        <TriageActivityTimeline events={events} locale="en" nowMs={NOW_MS}
          accessibilityLabel="Activity" empty={EMPTY}
          continuations={pagesLeft > 0 ? [{
            key: 'comments', title: 'Show earlier comments', pending, reads: 'earlier',
            onLoadMore: () => {
              setPending(true);
              finishPage = () => {
                setPending(false);
                setPagesLeft((n) => n - 1);
                setEvents((current) => [...current, event(`note:page-${pagesLeft}`, 10 + pagesLeft * 5, `Loaded page ${pagesLeft}`, { kind: 'comment', actor: 'Priya' })]);
              };
            },
          }] : []}
        />
      );
    }
    const page = await mount(MultiPage);
    await page.getByRole('button', { name: 'Show earlier comments' });
    const button = [...document.querySelectorAll<HTMLElement>('[role="button"],button')]
      .find(node => node.textContent === 'Show earlier comments');
    if (!button) throw new Error('Expected the Show earlier comments button');
    await act(async () => { button.focus(); });
    expect(document.activeElement).toBe(button);

    const pressEnter = () => act(async () => {
      const eventInit = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true };
      const control = document.activeElement;
      control?.dispatchEvent(new KeyboardEvent('keydown', eventInit));
      control?.dispatchEvent(new KeyboardEvent('keyup', eventInit));
      control?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    // First page: pending -> resolved with 1 page left; button stays mounted and focused.
    await pressEnter();
    expect(document.activeElement).toBe(button);
    await act(async () => { finishPage?.(); });
    expect(document.activeElement).toBe(button);

    // Final page: pending -> resolved with 0 pages left; button unmounts and focus lands inside the timeline.
    await pressEnter();
    await act(async () => { finishPage?.(); });
    await expect(page.queryByRole('button', { name: 'Show earlier comments' })).resolves.toBeUndefined();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent ?? '').toContain('Loaded page 1');
  });
});
