// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiSemanticSurfaceMount, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Button, defineUiSurface, PropertyList, type PluginUiDataClient } from '@happier-dev/plugin-ui';
import type { TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { projectTriageTaskPropertiesV1 } from './taskProperties.js';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { preflightTriageRouteLensV1, TRIAGE_ROUTE_DEFAULT_LENS_V1 } from '../navigation/location.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { TRIAGE_ACCOUNT_RESOURCES } from '../../accountDefinition.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { setTaskOriginError, setTaskOriginReview } from '../../corpus/marks/setPinned.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { TriageTaskOrigin, TriageTaskOriginLink } from './taskOrigin.js';
import { TriageRowBylinePublication } from '../list/rowBylinePublication.js';
import { TriageTaskOrigins, TriageTaskOriginText, type TriageTaskOriginsV1, useTaskDiscussion, useTriageTaskDiscussionDirectory, useTriageTaskDiscussionOrigin, type TriageLinkedTaskDiscussion } from './taskDiscussionLink.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });

function originContent(originError: unknown = null, originReview: unknown = null) {
  return { contentType: 'application/json', digest: `sha256:${'1'.repeat(64)}`,
    bytes: new TextEncoder().encode(JSON.stringify({ v: 1, originError, originReview })) };
}

it('reads requester Account origin backlinks without available Machine Actions or finding bodies', async () => {
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('review-task', 'task-owner') };
  const originReview = { reviewId: 'review-1', findingIds: ['finding-1', 'finding-2'] };
  const originError = { entryRef: testkitEntryRef({ kindId: 'error', entryId: 'origin-error' }),
    display: { title: 'Original error', scopeLabel: 'Production' } };
  const requester = createTestkitCorpusCollections();
  const mark = { collections: requester.collections, entryRef, displayAtMark: { title: 'Task', scopeLabel: 'Tasks' }, nowMs: 1 };
  await setTaskOriginReview({ ...mark, originReview });
  await setTaskOriginError({ ...mark, originError });
  // Account storage is the persistence boundary; corpus codecs and readers stay real.
  const accountStorage = { collection: (definition: { id: string }) => {
    if (definition.id === 'source-instances') return requester.collections.sourceInstances;
    if (definition.id === 'session-links') return requester.collections.sessionLinks;
    if (definition.id === 'user-marks') return requester.collections.userMarks;
    throw new Error(`Unexpected Collection ${definition.id}`);
  } } as unknown as PluginAccountStorageScope;
  const reads: unknown[] = [];
  const executeAction = vi.fn(() => { throw new PluginError({ code: 'unsupported_method' }); });
  const opens: unknown[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'persisted-review-origin', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const [unrelated, setUnrelated] = React.useState(0);
      return <><TriageTaskOrigin entryRef={{ ...entryRef }} />
        <Button title={`Unrelated ${unrelated}`} onPress={() => setUnrelated(value => value + 1)} /></>;
    }),
    surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      executeAction,
      readResource: async ({ resource, input, signal }) => {
        expect(resource).toBe('tasks/origin-v1');
        reads.push(input);
        const declaration = Object.entries(TRIAGE_ACCOUNT_RESOURCES).find(([id]) => id === resource)?.[1];
        expect(declaration).toBeDefined();
        if (!declaration) throw new Error('Task origin Resource is missing');
        const content = await declaration.runtime.read(createTestResourceInvocationContext({
          context: { kind: 'surface', mountInstanceKey: 'task-detail', target: { kind: 'app' }, launchInput: input ?? null },
          signal, accountStorage,
          readAction: () => { throw new Error('The Account Resource must read its storage directly'); },
        }));
        return { contentType: declaration.contentType, digest: `sha256:${'1'.repeat(64)}`,
          bytes: typeof content === 'string' ? new TextEncoder().encode(content) : content };
      },
      openResource: ({ resource }) => { opens.push(resource); },
    },
  });
  mounted.push(fixture);
  await fixture.findByRole('button', { name: 'From Review' });
  await fixture.getByText('2 findings · decisions stay on the Review');
  await fixture.getByRole('button', { name: 'From error: Original error' });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Unrelated 0' })); });
  expect(reads).toEqual([{ v: 1, entryRef }]);
  expect(executeAction).not.toHaveBeenCalled();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'From Review' })); });
  expect(opens).toEqual([{ kind: 'artifact', artifactId: 'review-1',
    task: { ownerAccountId: 'task-owner', taskId: 'review-task' } }]);
});

it('reads the persisted origin once per open or explicit refresh and opens the complete error reference', async () => {
  const entryRef = testkitEntryRef({ kindId: 'issue', entryId: 'created-issue' });
  const originError = { entryRef: testkitEntryRef({ kindId: 'error-issue', collisionScope: 'production', entryId: 'checkout-error' }),
    display: { title: 'Checkout fails after payment', scopeLabel: 'Production' } };
  const reads: unknown[] = [];
  const opens: unknown[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'persisted-error-origin', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const [refresh, setRefresh] = React.useState(0);
      const [unrelated, setUnrelated] = React.useState(0);
      return <><TriageTaskOrigin entryRef={{ ...entryRef }} refreshGeneration={refresh} />
        <Button title={`Unrelated ${unrelated}`} onPress={() => setUnrelated(value => value + 1)} />
        <Button title="Refresh task" onPress={() => setRefresh(value => value + 1)} /></>;
    }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readResource: ({ resource, input }) => {
        expect(resource).toBe('tasks/origin-v1'); reads.push(input); return originContent(originError);
      },
      openSurface: request => { opens.push(request); },
    },
  });
  mounted.push(fixture);
  const label = 'From error: Checkout fails after payment';
  await fixture.getByRole('button', { name: label });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Unrelated 0' })); });
  expect(reads).toEqual([{ v: 1, entryRef }]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Refresh task' })); });
  expect(reads).toEqual([{ v: 1, entryRef }, { v: 1, entryRef }]);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: label })); });
  const route = preflightTriageRouteLensV1({ ...TRIAGE_ROUTE_DEFAULT_LENS_V1, selection: originError.entryRef });
  expect(route.kind).toBe('accepted');
  expect(opens).toMatchObject([{ view: { pluginId: 'happier.triage', localId: 'triage' },
    ...(route.kind === 'accepted' ? { subPath: route.subPath } : {}) }]);
});


it('presents the linked origin navigation Code and Request ID without exposing raw details', async () => {
  const received: unknown[] = [];
  const notifications: string[] = [];
  const error = new PluginError({ code: 'destination_unavailable', details: { requestId: 'origin-open-17', private: 'never display' } });
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'origin-navigation-failure', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageTaskOriginLink origin={{ entryRef: testkitEntryRef(), display: { title: 'Error', scopeLabel: 'Production' } }} />),
    surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { openSurface: async () => { throw error; },
      presentActionFailure: async ({ failure }) => { received.push(failure); return { reason: 'Cannot open', nextStep: 'Try again', technicalDetails: [
        { key: 'code', label: 'Code', value: failure.errorCode },
        { key: 'requestId', label: 'Request ID', value: failure.requestId! },
      ] }; }, notify: async ({ message }) => { notifications.push(message); } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'From error: Error' })); });
  await vi.waitFor(() => expect(notifications.join(' ')).toContain('origin-open-17'));
  expect(received).toEqual([expect.objectContaining({ errorCode: 'destination_unavailable', requestId: 'origin-open-17' })]);
  expect(notifications.join(' ')).toContain('destination_unavailable');
  expect(notifications.join(' ')).toContain('origin-open-17');
  expect(notifications.join(' ')).not.toContain('never display');
});


it('shows only the inline reason on a background origin failure and notifies when explicit Retry fails', async () => {
  const received: unknown[] = [];
  const notifications: string[] = [];
  let reads = 0;
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'origin-relationship-failure', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageTaskOrigin entryRef={testkitEntryRef()} />),
    surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readResource: async () => {
        reads += 1; if (reads <= 2) throw new PluginError({ code: 'origin_read_unavailable',
        details: { requestId: 'origin-read-17' } }); return originContent(); },
      presentActionFailure: async ({ failure }) => { received.push(failure); return { reason: 'Cannot read', nextStep: 'Try again', technicalDetails: [
        { key: 'code', label: 'Code', value: failure.errorCode },
        { key: 'requestId', label: 'Request ID', value: failure.requestId! },
      ] }; }, notify: async ({ message }) => { notifications.push(message); } },
  });
  mounted.push(fixture);
  await fixture.findByRole('button', { name: 'Try again' });
  await fixture.getByText('Couldn’t read where this came from.');
  expect(received).toEqual([]);
  expect(notifications).toEqual([]);

  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Try again' })); });
  await vi.waitFor(() => expect(notifications).toEqual([expect.stringContaining('origin-read-17')]));
  expect(reads).toBe(2);
  expect(received).toEqual([expect.objectContaining({ errorCode: 'origin_read_unavailable', requestId: 'origin-read-17' })]);
});

it('reads the origin again by itself once the lost connection is back', async () => {
  const originError = { entryRef: testkitEntryRef({ kindId: 'error', entryId: 'origin-error' }),
    display: { title: 'Original error', scopeLabel: 'Production' } };
  let online = false;
  let pushed: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
  const dataClient = { async watchAccountData(_selection, listener) { pushed = listener; return { dispose() { pushed = undefined; } }; } } as Partial<PluginUiDataClient> as PluginUiDataClient;
  const surface = defineUiSurface(() => <TriageTaskOrigin entryRef={testkitEntryRef()} />);
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'origin-relationship-reconnect', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: context => React.cloneElement(surface(context) as React.ReactElement<{ dataClient?: PluginUiDataClient }>, { dataClient }),
    surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readResource: async () => {
        if (!online) throw new PluginError({ code: 'origin_read_unavailable', details: {} }); return originContent(originError); },
      presentActionFailure: async () => ({ reason: 'Cannot read', nextStep: 'Try again', technicalDetails: [] }) },
  });
  mounted.push(fixture);
  await fixture.findByRole('button', { name: 'Try again' });
  await vi.waitFor(() => expect(pushed).toBeDefined());
  online = true;
  await act(async () => { pushed!(); });
  await fixture.findByRole('button', { name: 'From error: Original error' });
  expect(await fixture.queryByRole('button', { name: 'Try again' })).toBeUndefined();
});

it('keeps a superseded origin relationship read quiet', async () => {
  let failRead!: (error: unknown) => void;
  const held = new Promise<never>((_resolve, reject) => { failRead = reject; });
  const received: unknown[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'origin-relationship-cancel', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const [shown, setShown] = React.useState(true);
      return <>{shown ? <TriageTaskOrigin entryRef={testkitEntryRef()} /> : null}<Button title="Close task" onPress={() => setShown(false)} /></>;
    }), surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readResource: () => held, presentActionFailure: async ({ failure }) => { received.push(failure);
      return { reason: 'Cannot read', nextStep: 'Try again', technicalDetails: [] }; } },
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Close task' })); });
  await act(async () => { failRead(new PluginError({ code: 'origin_read_unavailable', details: { requestId: 'old-read' } })); });
  expect(received).toEqual([]);
});

it('does not abort or re-issue tasks/origin-v1 when SurfaceContext translations update, and reads userMarks once per resource read', async () => {
  const entryRef = testkitEntryRef({ kindId: 'issue', entryId: 'stable-origin-task' });
  const originReview = { reviewId: 'review-1', findingIds: ['finding-1'] };
  const originError = { entryRef: testkitEntryRef({ kindId: 'error', entryId: 'origin-err' }),
    display: { title: 'Origin error', scopeLabel: 'Production' } };
  const requester = createTestkitCorpusCollections();
  const mark = { collections: requester.collections, entryRef, displayAtMark: { title: 'Task', scopeLabel: 'Tasks' }, nowMs: 1 };
  await setTaskOriginReview({ ...mark, originReview });
  await setTaskOriginError({ ...mark, originError });

  const userMarkTagSpy = vi.spyOn(requester.collections.userMarks, 'identityTag');
  const userMarkGetSpy = vi.spyOn(requester.collections.userMarks, 'get');
  const accountStorage = { collection: (definition: { id: string }) => {
    if (definition.id === 'source-instances') return requester.collections.sourceInstances;
    if (definition.id === 'session-links') return requester.collections.sessionLinks;
    if (definition.id === 'user-marks') return requester.collections.userMarks;
    throw new Error(`Unexpected Collection ${definition.id}`);
  } } as unknown as PluginAccountStorageScope;

  let releaseFirstRead!: () => void;
  const gate = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  let reads = 0;
  let aborts = 0;
  const adapter = createPluginUiRnwSemanticSurfaceAdapter();
  let mount: PluginUiSemanticSurfaceMount | undefined;
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'origin-translation-stability', mountNonce: 'one' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageTaskOrigin entryRef={entryRef} />),
    surfaceContext: createSurfaceContextFixture(),
    adapter: {
      mount: async input => {
        mount = await adapter.mount(input);
        return mount;
      },
    },
    handlers: {
      readResource: async ({ resource, input, signal }) => {
        expect(resource).toBe('tasks/origin-v1');
        reads += 1;
        signal?.addEventListener('abort', () => { aborts += 1; }, { once: true });
        await gate;
        const declaration = Object.entries(TRIAGE_ACCOUNT_RESOURCES).find(([id]) => id === resource)?.[1];
        if (!declaration) throw new Error('Task origin Resource is missing');
        const content = await declaration.runtime.read(createTestResourceInvocationContext({
          context: { kind: 'surface', mountInstanceKey: 'task-detail', target: { kind: 'app' }, launchInput: input ?? null },
          signal, accountStorage,
          readAction: () => { throw new Error('The Account Resource must read its storage directly'); },
        }));
        return { contentType: declaration.contentType, digest: `sha256:${'1'.repeat(64)}`,
          bytes: typeof content === 'string' ? new TextEncoder().encode(content) : content };
      },
    },
  });
  mounted.push(fixture);
  await vi.waitFor(() => expect(reads).toBe(1));

  // Simulate 4 plugin UI translation bundle arrivals while the first read is in flight.
  for (let i = 1; i <= 4; i += 1) {
    await act(async () => {
      await mount!.update({
        ...fixture.context,
        surface: {
          ...fixture.context.surface,
          translations: { ...fixture.context.surface.translations, [`plugin.dynamic.key.${i}`]: `Value ${i}` },
        },
      });
    });
  }
  expect(aborts).toBe(0);
  expect(reads).toBe(1);

  await act(async () => { releaseFirstRead(); });
  await fixture.findByRole('button', { name: 'From Review' });
  await fixture.getByRole('button', { name: 'From error: Origin error' });

  // Translation updates after settle also trigger 0 extra reads.
  await act(async () => {
    await mount!.update({
      ...fixture.context,
      surface: {
        ...fixture.context.surface,
        translations: { ...fixture.context.surface.translations, 'plugin.dynamic.after': 'After' },
      },
    });
  });
  expect(aborts).toBe(0);
  expect(reads).toBe(1);
  // Single userMarks read (1 identityTag + 1 get) for both originError and originReview.
  expect(userMarkTagSpy).toHaveBeenCalledTimes(1);
  expect(userMarkGetSpy).toHaveBeenCalledTimes(1);
});

function Origin({ discussion }: Readonly<{ discussion: TriageLinkedTaskDiscussion }>) {
  return <TriageTaskOriginText origin={useTriageTaskDiscussionOrigin(discussion)} />;
}

it.each([
  { serverId: 'fixture-home', name: 'Falling sales', reads: 1 },
  // Another Home's Discussion is never asked for here; its own page says who may read it.
  { serverId: 'other-home', name: 'A Discussion', reads: 0 },
])('names the Discussion a task is linked to as this reader may see it, and opens it ($name)', async ({ serverId, name, reads }) => {
  const asked: unknown[] = [];
  const opens: unknown[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'task-discussion', mountNonce: serverId },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => {
      const discussion = useTaskDiscussion({ serverId, discussionId: 'thread-1' });
      return discussion === undefined ? null : <Origin discussion={discussion} />;
    }),
    surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'fixture-home', accountId: 'sarah' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      executeAction: ({ input }) => { asked.push(input); return { discussion: { title: 'Falling sales', capabilities: { postMessages: true } } }; },
      openResource: ({ resource }) => { opens.push(resource); },
    },
  });
  mounted.push(fixture);
  const link = await fixture.findByRole('link', { name });
  await act(async () => { await fixture.press(link); });
  expect(asked).toHaveLength(reads);
  expect(opens).toEqual([{ kind: 'discussion', serverId, discussionId: 'thread-1' }]);
});

it('tells the header a job\'s own issue once its number is known, and takes it back with the page', async () => {
  const outsideRef = testkitEntryRef({ kindId: 'issue', entryId: 'shop-43' });
  const job = { outsideRef } as NonNullable<React.ComponentProps<typeof TriageTaskOrigins>['trackedJob']>;
  // The list publication is the boundary: it holds the issue's number once its row arrived.
  let designation: string | null = null;
  const listeners = new Set<() => void>();
  const rows = { configuredSources: [], readRow: () => designation === null ? null : { designation },
    subscribeRow: (_key: string, listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } as unknown as React.ContextType<typeof TriageRowBylinePublication>;
  const told: (TriageTaskOriginsV1 | null)[] = [];
  const onChange = (next: TriageTaskOriginsV1 | null) => { told.push(next); };
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-issue', mountNonce: 'one' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <TriageRowBylinePublication.Provider value={rows}>
      <TriageTaskOrigins discussion={undefined} trackedJob={job} place="Linear" onChange={onChange} /></TriageRowBylinePublication.Provider>),
    surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
  });
  expect(told.at(-1)).toBeNull();
  designation = 'SHOP-43';
  await act(async () => { for (const listener of [...listeners]) listener(); });
  expect(told.at(-1)).toMatchObject({ discussion: null, issue: { text: 'SHOP-43 in Linear', source: outsideRef.source } });
  await fixture.dispose();
  expect(told.at(-1)).toBeNull();
});

it('links one Discussion, replaces it in one press and unlinks it, reading the list only when the picker opens', async () => {
  const text = ((_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{(\w+)\}/g, (_, name: string) => values?.[name] ?? '')) as Parameters<typeof projectTriageTaskPropertiesV1>[0]['text'];
  const names: Record<string, string> = { falling: 'Falling sales', prices: 'Prices 2027' };
  const commits: TriageTaskFieldsV1[] = [];
  let lists = 0;
  let items: ReturnType<typeof projectTriageTaskPropertiesV1> = [];
  function Linked() {
    const [discussion, setDiscussion] = React.useState<TriageTaskFieldsV1['discussion']>({ serverId: 'fixture-home', discussionId: 'falling' });
    const linked = useTaskDiscussion(discussion);
    const discussionDirectory = useTriageTaskDiscussionDirectory(discussion, linked);
    items = projectTriageTaskPropertiesV1({
      fields: ['discussion'], values: { discussion: discussion ?? null }, candidates: new Map(), text,
      ...(discussionDirectory === undefined ? {} : { discussionDirectory }),
      commit: fields => { commits.push(fields); setDiscussion(fields.discussion); },
    });
    return <PropertyList presentation="pills" items={items} />;
  }
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'link-discussion', mountNonce: 'link-discussion' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Linked />),
    surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'fixture-home', accountId: 'sarah' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
    handlers: { executeAction: ({ action, input }) => {
      if (action === 'discussion.get') return { discussion: { title: names[(input as { discussionId: string }).discussionId], capabilities: { postMessages: true } } };
      lists += 1;
      return { discussions: Object.entries(names).map(([id, title]) => ({ id, title })), nextCursor: null };
    } },
  });
  mounted.push(fixture);
  // The title line's "From Falling sales" names it, so no pill says it again: the choice waits in the row's ⋯, whose
  // submenu the App draws from this item.
  await expect(fixture.findByRole('button', { name: 'More properties' })).resolves.toBeDefined();
  await expect(fixture.queryByRole('button', { name: 'Discussion, Falling sales' })).resolves.toBeUndefined();
  expect(lists).toBe(0);
  const picker = () => {
    const editor = items[0]!.editor;
    if (editor?.kind !== 'choice') throw new Error('expected one choice');
    return { value: editor.value, clear: items[0]!.clearLabel, open: editor.directory?.onOpen,
      labels: ('read' in editor.choices ? editor.choices.read() : editor.choices).map(choice => choice.label),
      commit: editor.onCommit as (value: string | null) => unknown };
  };
  // The linked one is checked before the list is read.
  expect(picker()).toMatchObject({ value: 'falling', labels: ['Falling sales'], clear: 'Unlink from Falling sales' });
  await act(async () => { picker().open?.(); });
  await vi.waitFor(() => expect(picker().labels).toContain('Prices 2027'));
  await act(async () => { await picker().commit('prices'); });
  expect(commits).toEqual([{ discussion: { serverId: 'fixture-home', discussionId: 'prices' } }]);
  await vi.waitFor(() => expect(picker()).toMatchObject({ value: 'prices', clear: 'Unlink from Prices 2027' }));
  await act(async () => { await picker().commit(null); });
  expect(commits.at(-1)).toEqual({ discussion: null });
});
