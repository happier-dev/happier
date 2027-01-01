// @vitest-environment jsdom
import React, { act } from 'react';
import { defineUiSurface, Tabs } from '@happier-dev/plugin-ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  createPluginUiTestkit,
  createPluginTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type {
  PluginUiActionControlEventV1,
  PluginUiActionControlRequestV1,
  PluginUiPageNavigationV1,
  RenderContext,
} from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LINEAR_ACTIONS, LINEAR_DETAIL_SECTIONS, LINEAR_PLUGIN_ID } from '../contracts.js';
import { host, instance, issue, localRef, page as connectionPage } from '../fixtures.test-support.js';
import { LINEAR_PLUGIN } from '../manifest.js';
import { activate as activateAccount } from '../accountRuntime.js';
import { TriageActivityAgentProvider } from '@happier-dev/triage-sources/ui';
import { renderSurface } from './renderSurface.js';

/**
 * The Linear comment composer, composed below the host: the host control prepares from the draft,
 * the plugin's own comment writer runs it, and only Linear HTTP and the account are substituted.
 */

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const INPUT = TriageDetailSurfaceInputV1Schema.parse({
  v: 1,
  instance,
  panel: 'activity',
  observation: {
    entryRef: { source: instance.instance.source, ...localRef },
    observedAtMs: 1_760_000_700_000,
    locator: { v: 1, webUrl: issue.url, displayPath: 'ENG-123' },
    snapshot: {
      v: 1,
      title: issue.title,
      scopeLabel: 'Engineering',
      state: { presentation: 'active', nativeLabel: 'In Progress' },
      facts: [],
    },
    viewer: { involvement: [] },
  },
  linkedSessions: [],
});

type Bound = {
  publish(event: PluginUiActionControlEventV1): void;
  presentation: { title: string; disabled?: boolean };
};

const mounted: PluginUiTestkit[] = [];
const backends: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
  for (const backend of backends.splice(0)) await backend.dispose();
});

it('keeps Linear Comments mapped to Activity under the single outer page Tabs without reading sibling sections', async () => {
  const navigation: Array<PluginUiPageNavigationV1 | null> = [];
  const sections: string[] = [];
  const pageKind = { pluginId: 'happier.triage', localId: 'entry' };
  function Detail({ context }: { context: RenderContext }) {
    const [panel, setPanel] = React.useState('overview');
    const body = renderSurface({ ...context, launchInput: { ...INPUT, panel } as unknown as JsonValue });
    // The SDK element is opaque across its boundary; this RNW host requires a React element.
    if (body !== null && !React.isValidElement(body)) throw new Error('Expected a native Linear surface');
    return <Tabs presentation="page" pageKind={pageKind} value={panel} onValueChange={setPanel} ariaLabel="Entry"
      sharedPanel={body}>
      <Tabs.Item value="overview" title="Overview" />
      <Tabs.Item value="activity" title="Activity" />
    </Tabs>;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'linear-navigation', mountNonce: 'linear-navigation' },
      authorPlugin: { id: LINEAR_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface(context => <Detail context={context} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), launchInput: null,
      handlers: {
        setPageNavigation: ({ navigation: value }) => { navigation.push(value); },
        executeAction: async ({ input }) => {
          const { section } = input as { section: string };
          sections.push(section);
          return { kind: 'ready', entries: [section === 'comments'
            ? { id: section, title: 'Mara', author: 'Mara', atMs: 1_760_000_600_000, body: 'Linear conversation' }
            : { id: section, title: 'Linear description' }] };
        },
      },
    });
  });
  mounted.push(fixture);
  expect(sections).toEqual(['overview']);
  expect((await fixture.getAllByRole('tab')).map(tab => tab.name)).toEqual(['Overview', 'Activity']);
  await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ page: { columnVisible: true,
    navigation: { pageKind, presentation: 'bottom', tabIds: [], request: 'activity' },
  } })); });
  expect(sections).toEqual(['overview', 'comments']);
  await expect(fixture.getByText('Linear conversation')).resolves.toBeDefined();
  expect(await fixture.queryAllByRole('tab')).toHaveLength(0);
  expect(navigation.filter(value => value !== null).every(value => value.pageKind.pluginId === 'happier.triage')).toBe(true);
  expect(navigation.at(-1)).toMatchObject({ value: 'activity' });
});

it.each(LINEAR_DETAIL_SECTIONS)('opens only Linear %s and leaves no work after close', async section => {
  const reads: unknown[] = [];
  const empty = connectionPage([]);
  const provider = host(({ operationName, variables }) => {
    expect(operationName).toBe('LinearDetail');
    expect(variables.id).toBe(localRef.entryId);
    return { viewer: { id: 'viewer-1' }, issue: {
      ...issue, description: 'Issue description', labels: empty, children: empty,
      relations: empty, inverseRelations: empty, comments: empty, team: { ...issue.team, states: empty },
    } };
  });
  const backend = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest,
    module: { activate: LINEAR_PLUGIN.activate, activateAccount }, services: provider.context.services });
  backends.push(backend);
  let page!: PluginUiTestkit;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'linear-detail-reads', mountNonce: section },
      authorPlugin: { id: LINEAR_PLUGIN_ID, version: '0.0.0' },
      surface: renderSurface,
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: { ...INPUT, panel: section === 'comments' ? 'activity' : section } as unknown as JsonValue,
      handlers: {
        executeAction: async ({ action, input, signal }) => {
          expect(action).toEqual({ pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_ACTIONS.detail });
          reads.push(input);
          const result = await backend.invokeAction(LINEAR_ACTIONS.detail, input!, { surface: 'ui', signal });
          expect(result).toMatchObject({ kind: 'ready' });
          return result;
        },
      },
    });
  });
  mounted.push(page);
  expect(reads).toEqual([expect.objectContaining({ section })]);
  expect(provider.request).toHaveBeenCalledTimes(1);
  await act(async () => { await page.updateSurface(createSurfaceContextFixture()); });
  await act(async () => { await page.retire(); });
  expect(reads).toHaveLength(1);
  expect(provider.request).toHaveBeenCalledTimes(1);
});

async function mountComments(answer: Parameters<typeof host>[0], realDetail = false,
  beforeDetailSettles?: (read: number) => Promise<void>,
) {
  const provider = host(answer);
  const backend = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest,
    module: { activate: LINEAR_PLUGIN.activate, activateAccount }, services: provider.context.services });
  backends.push(backend);
  const controls = new Map<string, Bound>();
  const prepared: unknown[] = [];
  let detailReads = 0;
  let refreshGeneration = 0;
  const context = createSurfaceContextFixture();
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: {
        instanceId: 'linear-comments',
        mountNonce: 'linear-comments-mount',
      },
      authorPlugin: { id: LINEAR_PLUGIN_ID, version: '0.0.0' },
      surface: realDetail ? defineUiSurface(surfaceContext => (
        <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
          {renderSurface(surfaceContext) as React.ReactElement}
        </TriageActivityAgentProvider>
      )) : renderSurface,
      surfaceContext: context,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: INPUT as unknown as JsonValue,
      handlers: {
        executeAction: async ({ action, input, signal }) => {
          expect(action).toEqual({
            pluginId: LINEAR_PLUGIN_ID,
            localId: LINEAR_ACTIONS.detail,
          });
          const read = ++detailReads;
          if (realDetail) {
            const result = await backend.invokeAction(LINEAR_ACTIONS.detail, input!, { surface: 'ui', signal });
            await beforeDetailSettles?.(read);
            return result;
          }
          return {
            kind: 'ready',
            entries: [{ id: 'comment-0', title: 'Mara', body: 'Earlier note' }],
          };
        },
        async actionControl({
          request,
          publish,
        }: Readonly<{
          request: PluginUiActionControlRequestV1;
          publish(event: PluginUiActionControlEventV1): void;
        }>) {
          if (request.kind === 'bind') {
            expect(request.action).toEqual({
              pluginId: LINEAR_PLUGIN_ID,
              localId: LINEAR_ACTIONS.comment,
            });
            controls.set(request.subscriptionId, {
              publish,
              presentation: request.presentation,
            });
            return;
          }
          if (request.kind === 'update') {
            controls.get(request.subscriptionId)!.presentation =
              request.presentation;
            return;
          }
          prepared.push(request.preparation);
          if (request.preparation === null) return;
          // The host transport enters the real Account Action adapter and comment writer.
          const result = await backend.invokeAction(LINEAR_ACTIONS.comment, request.preparation.input ?? null);
          publish({
            kind: 'settled',
            requestId: request.requestId,
            execution: { ok: true, result: result as JsonValue },
          });
        },
      },
    });
  });
  mounted.push(fixture);
  const publishControl = () => [...controls.values()][0];
  return {
    fixture,
    provider,
    prepared,
    publishControl,
    reads: () => detailReads,
    refresh: async () => {
      refreshGeneration += 1;
      await act(async () => { await fixture.updateSurface({ ...context }); });
    },
  };
}

async function typeComment(value: string): Promise<void> {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input');
  expect(field).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value',
    )!.set!.call(field, value);
    field!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function press(
  control: Bound | undefined,
  requestId: string,
): Promise<void> {
  if (control === undefined) throw new Error('control not bound');
  await act(async () => {
    control.publish({ kind: 'prepare', requestId });
  });
}

describe('the Linear Activity', () => {
  it('keeps the Internal discussion usable across a first Linear failure and retry', async () => {
    let firstReadFails = true;
    const provider = host(({ operationName, variables }) => {
      expect(operationName).toBe('LinearDetail');
      if (firstReadFails || variables.after === 'next') throw new Error('Provider unavailable');
      return { viewer: { id: 'viewer-1' }, issue: { ...issue, comments: connectionPage([
        { id: 'comment-1', body: 'Earlier note', createdAt: '2026-10-02T09:30:00.000Z', user: { id: 'mara-id', name: 'Mara' } },
      ], true, 'next') } };
    });
    const backend = await createPluginTestkit({ manifest: LINEAR_PLUGIN.manifest,
      module: { activate: LINEAR_PLUGIN.activate, activateAccount }, services: provider.context.services });
    backends.push(backend);
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'linear-discussion-retry', mountNonce: 'linear-discussion-retry' },
        authorPlugin: { id: LINEAR_PLUGIN_ID, version: '0.0.0' },
        surface: renderSurface,
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true }),
        launchInput: INPUT as unknown as JsonValue,
        handlers: { executeAction: ({ action, input, signal }) => {
          expect(action).toEqual({ pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_ACTIONS.detail });
          return backend.invokeAction(LINEAR_ACTIONS.detail, input!, { surface: 'ui', signal });
        } },
      });
    });
    mounted.push(fixture);

    const retry = await fixture.getByRole('button', { name: 'Try again' });
    expect(document.body.textContent).not.toContain('No comments yet');
    await act(async () => fixture.press(await fixture.getByRole('radio', { name: 'Internal' })));
    await expect(fixture.getByRole('group', { name: 'Comments on issue-1, internal' })).resolves.toBeTruthy();
    await typeComment('Internal note');
    await act(async () => fixture.press(await fixture.getByRole('button', { name: 'Send' })));
    expect(document.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input')?.value).toBe('');
    await typeComment('Keep this draft');
    const editor = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input');

    firstReadFails = false;
    await act(async () => fixture.press(retry));
    expect(document.body.textContent).toContain('Mara');
    expect((await fixture.getByRole('radio', { name: 'Internal' })).state?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input')).toBe(editor);
    expect(editor?.value).toBe('Keep this draft');

    await act(async () => fixture.press(await fixture.getByRole('button', { name: 'Show more comments' })));
    expect(document.body.textContent).toContain('Mara');
    expect(document.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input')).toBe(editor);
  });

  it('draws comments on the shared Activity timeline: the author, what they did and their words, oldest first', async () => {
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'linear-activity', mountNonce: 'linear-activity' },
        authorPlugin: { id: LINEAR_PLUGIN_ID, version: '0.0.0' },
        surface: renderSurface,
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: { ...INPUT, panelScrollOwner: 'list' } as unknown as JsonValue,
        handlers: {
          executeAction: async () => ({ kind: 'ready', entries: [
            { id: 'comment-2', title: 'Jonas', author: 'Jonas', atMs: 1_760_000_500_000, body: 'Also on Safari.' },
            { id: 'comment-1', title: 'Mara', author: 'Mara', atMs: 1_760_000_400_000, body: 'Can we keep the flag?' },
          ] }),
        },
      });
    });
    mounted.push(fixture);
    await expect(fixture.getByText('Can we keep the flag?')).resolves.toBeDefined();
    const timeline = document.querySelector('[aria-label="Comments on this Linear issue"]');
    expect(timeline).not.toBeNull();
    const content = timeline!.textContent ?? '';
    expect(content).toContain('Mara');
    expect(content).toContain('Commented');
    // One reading order for every source: the earlier remark leads.
    expect(content.indexOf('Can we keep the flag?')).toBeLessThan(content.indexOf('Also on Safari.'));
    // The provider's raw instant is not the heading.
    expect(document.body.textContent).not.toContain('2026-');
  });
});

describe('the Linear comment composer', () => {
  it('publishes the typed comment once through the comment Action, clears the draft and rereads the comments', async () => {
    const page = await mountComments(({ operationName }) => {
      if (operationName === 'LinearViewer')
        return { viewer: { id: 'viewer-1' } };
      if (operationName === 'LinearComment')
        return {
          commentCreate: { success: true, comment: { id: 'comment-1' } },
        };
      if (operationName === 'LinearCommentRead')
        return {
          comment: {
            id: 'comment-1',
            body: 'Shipping the fix today',
            issue: { id: issue.id },
          },
        };
      return { issue };
    });
    await expect(page.fixture.getByText('Earlier note')).resolves.toBeDefined();
    await vi.waitFor(() =>
      expect(page.publishControl()?.presentation).toMatchObject({
        title: 'Post to Linear',
        disabled: true,
      }),
    );

    await typeComment('Shipping the fix today');
    await vi.waitFor(() =>
      expect(page.publishControl()?.presentation.disabled).toBe(false),
    );
    await press(page.publishControl(), 'press-1');

    await expect(
      page.fixture.getByText('Comment published'),
    ).resolves.toBeDefined();
    expect(page.prepared).toEqual([
      { input: { v: 1, instance, localRef, body: 'Shipping the fix today' } },
    ]);
    const mutations = page.provider.request.mock.calls.filter(([request]) =>
      new TextDecoder().decode(request.body).includes('mutation LinearComment'),
    );
    expect(mutations).toHaveLength(1);
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      '',
    );
    await vi.waitFor(() => expect(page.reads()).toBe(2));
    // The reread replaces the comments it read before; it never appends them a second time.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(document.body.textContent?.match(/Earlier note/g) ?? []).toHaveLength(1);
  });

  it.each(['page refresh', 'local retry'])('requires a successful read after an unconfirmed comment (%s)', async (recovery) => {
    let writes = 0;
    let detailFails = recovery === 'local retry';
    let delayedReadBody = 'Earlier note';
    const delayedRead = Promise.withResolvers<void>();
    const readWaiting = Promise.withResolvers<void>();
    const page = await mountComments(({ operationName }) => {
      if (operationName === 'LinearViewer')
        return { viewer: { id: 'viewer-1' } };
      if (operationName === 'LinearComment') {
        writes += 1;
        throw new Error('answer lost');
      }
      if (operationName === 'LinearDetail') {
        if (detailFails) throw new Error('Comments unavailable');
        return { viewer: { id: 'viewer-1' }, issue: { ...issue, comments: connectionPage([
          { id: 'comment-1', body: delayedReadBody, createdAt: '2026-10-02T09:30:00.000Z', user: { id: 'mara-id', name: 'Mara' } },
        ]) } };
      }
      return { issue };
    }, true, async read => {
      if (recovery === 'page refresh' && read === 2) {
        readWaiting.resolve();
        await delayedRead.promise;
      }
    });
    const retry = async () => {
      if (recovery === 'local retry') {
        await act(async () => page.fixture.press(await page.fixture.getByRole('button', { name: 'Try again' })));
      } else {
        await page.refresh();
      }
    };
    if (recovery === 'local retry') {
      await expect(page.fixture.getByRole('button', { name: 'Try again' })).resolves.toBeDefined();
    } else {
      await expect(page.fixture.getByText('Earlier note')).resolves.toBeDefined();
    }
    await typeComment('One comment');
    await vi.waitFor(() =>
      expect(page.publishControl()?.presentation.disabled).toBe(false),
    );
    if (recovery === 'page refresh') {
      delayedReadBody = 'Read before Publish';
      await page.refresh();
      await readWaiting.promise;
      delayedReadBody = 'Earlier note';
    }
    await press(page.publishControl(), 'press-1');

    await expect(
      page.fixture.getByText('Linear may already have made this change.'),
    ).resolves.toBeDefined();
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe(
      'One comment',
    );
    await vi.waitFor(() =>
      expect(page.publishControl()?.presentation.disabled).toBe(true),
    );
    await press(page.publishControl(), 'press-2');
    expect(page.prepared.at(-1)).toBeNull();
    expect(writes).toBe(1);

    if (recovery === 'page refresh') {
      await act(async () => delayedRead.resolve());
      await expect(page.fixture.getByText('Read before Publish')).resolves.toBeDefined();
      expect(page.publishControl()?.presentation.disabled).toBe(true);
    }

    const readsBeforeRetry = page.reads();
    detailFails = true;
    await retry();
    expect(page.reads()).toBe(readsBeforeRetry + 1);
    expect(page.publishControl()?.presentation.disabled).toBe(true);
    detailFails = false;
    await retry();
    await expect(page.fixture.getByText('Earlier note')).resolves.toBeDefined();
    expect(page.reads()).toBe(readsBeforeRetry + 2);
    expect(page.publishControl()?.presentation.disabled).toBe(false);
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('One comment');
    expect(writes).toBe(1);
  });
});
