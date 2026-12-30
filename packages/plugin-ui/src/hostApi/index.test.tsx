import type {
  PluginUiHostApi,
  ResourceContent,
  ResourceSubscriptionEvent,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import type { Disposable } from '@happier-dev/plugin-sdk';
import type { ReactElement } from 'react';
import renderer from 'react-test-renderer';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  usePluginHostApi,
  useLivePluginResource,
  useLivePluginResourceProjection,
  usePluginResource,
  usePluginUiEphemeralSharedScope,
  type PluginUiEphemeralSharedScope,
  type PluginUiResourceSnapshot,
  type PluginUiResourceProjection,
  type PluginUiResourceProjectionSnapshot,
} from './index.js';
import {
  PluginHostApiProvider,
  createPluginUiResourceStore,
  type PluginUiResourceClient,
} from '../advanced/index.js';
import {
  PluginHostApiProviderInternal,
  usePluginHostApiResourceActive,
  usePluginSurfaceActivity,
} from './context.js';
import { useHappierUiAnimationActivityInternal } from '../environment/context.js';
import { createHostApiStub as createSharedHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiHostReadinessProviderInternal, usePluginHostReadiness } from './readiness.public.js';

const resourceRef = { pluginId: 'acme.preview', localId: 'review-summary' } as const;
const mountedTrees = new Set<renderer.ReactTestRenderer>();

function createRenderer(element: ReactElement): renderer.ReactTestRenderer {
  const tree = renderer.create(element);
  mountedTrees.add(tree);
  return tree;
}

afterEach(() => {
  act(() => {
    for (const tree of mountedTrees) tree.unmount();
  });
  mountedTrees.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const surfaceContextFixture: SurfaceContext = createSurfaceContext({
  mount: {
    kind: 'destination',
    destination: { pluginId: 'acme.preview', localId: 'review-summary' },
    container: 'detailsTab',
  },
  target: { kind: 'session', sessionId: 'session-1' },
  locale: 'en',
  colorScheme: 'light',
  targetedContributions: {
    target: {
      pluginId: 'acme.preview',
      immutableGenerationId: 'resource-store-test',
    },
    points: [],
  },
});

function createHostApiStub(overrides: Partial<PluginUiHostApi> = {}) {
  let resource: ResourceContent = {
    contentType: 'application/json',
    digest: `sha256:${'1'.repeat(64)}`,
    bytes: new TextEncoder().encode('{"status":"ready"}'),
  };

  const api = createSharedHostApiStub(surfaceContextFixture, {
    context: vi.fn(async () => surfaceContextFixture),
    widgetArea: async () => { throw new Error('unsupported_host_method'); },
    watchContext: vi.fn(async (): Promise<Disposable> => ({ dispose: vi.fn() })),
    readResource: vi.fn(async () => resource),
    statOpenableContent: vi.fn(async () => { throw new Error('unsupported_host_method'); }),
    watchOpenableContent: vi.fn(async () => { throw new Error('unsupported_host_method'); }),
    readOpenableContent: vi.fn(async () => { throw new Error('unsupported_host_method'); }),
    watchResource: vi.fn(async () => { throw new Error('unsupported_host_method'); }),
    openSurface: vi.fn(async () => undefined),
    notify: vi.fn(async () => undefined),
    confirm: vi.fn(async () => false),
    diagnostic: vi.fn(),
    readClipboard: vi.fn(async () => ''),
    writeClipboard: vi.fn(async () => undefined),
    openExternalLink: vi.fn(async () => undefined),
    ...overrides,
  });

  return {
    api,
    setResource(nextResource: ResourceContent) {
      resource = nextResource;
    },
  };
}

function createAccountLifetime() {
  let current = true;
  const cancellations = new Set<() => void>();
  return {
    lifetime: {
      isCurrent: () => current,
      onRetire(cancel: () => void) {
        if (!current) {
          cancel();
          return { dispose: () => {} };
        }
        cancellations.add(cancel);
        return { dispose: () => { cancellations.delete(cancel); } };
      },
    },
    retire() {
      if (!current) return;
      current = false;
      for (const cancel of [...cancellations]) cancel();
      cancellations.clear();
    },
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

describe('plugin host API hooks', () => {
  it('shares typed ingress across mounted consumers without rendering unchanged selected status', async () => {
    type Model = Readonly<{ status: Readonly<{ state: string }>; checkedAt: number }>;
    const makeContent = (state: string, checkedAt: number): ResourceContent => ({ contentType: 'application/json',
      digest: `${state}:${checkedAt}`, bytes: new TextEncoder().encode(JSON.stringify({ state, checkedAt })) });
    let current = makeContent('running', 1);
    const decode = vi.fn((content: ResourceContent, previous: Model | undefined): Model => {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(content.bytes));
      if (!parsed || typeof parsed !== 'object' || !('state' in parsed) || typeof parsed.state !== 'string'
        || !('checkedAt' in parsed) || typeof parsed.checkedAt !== 'number') throw new Error('Invalid model');
      return { status: previous?.status.state === parsed.state ? previous.status : { state: parsed.state }, checkedAt: parsed.checkedAt };
    });
    const projection: PluginUiResourceProjection<Model> = { decode };
    const selectStatus = (snapshot: PluginUiResourceProjectionSnapshot<Model>) => snapshot.value?.status;
    const host = createHostApiStub({ readResource: vi.fn(async () => current),
      watchResource: vi.fn(async () => ({ admittedDigest: current.digest, dispose() {} })) });
    const base = createPluginUiResourceStore({ client: host.api });
    const store = { ...base, requiresMachine: () => false };
    let result!: ReturnType<typeof useLivePluginResourceProjection<Model, Model['status'] | undefined>>;
    const renders = [0, 0];
    function Probe({ id, enabled }: { id: number; enabled: boolean }) {
      const selected = useLivePluginResourceProjection(resourceRef, projection, snapshot => selectStatus(snapshot), { enabled });
      if (id === 0) result = selected;
      renders[id] = renders[id]! + 1;
      return null;
    }
    const render = (enabled: boolean) => <PluginHostApiProviderInternal hostApi={host.api} resourceStore={store}>
      <Probe id={0} enabled={enabled} /><Probe id={1} enabled={enabled} />
    </PluginHostApiProviderInternal>;
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(false)); });
    await act(async () => { await result.refresh(); });
    expect(host.api.readResource).not.toHaveBeenCalled();
    expect(host.api.watchResource).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();
    await act(async () => { tree.update(render(true)); });
    expect(host.api.readResource).toHaveBeenCalledTimes(1);
    expect(host.api.watchResource).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
    const admitted = result.value;
    const baseline = [...renders];
    current = makeContent('running', 2);
    await act(async () => { await result.refresh(); });
    expect(decode).toHaveBeenCalledTimes(2);
    expect(result.value).toBe(admitted);
    expect(renders).toEqual(baseline);
    const capturedResult = result;
    current = makeContent('passed', 3);
    await act(async () => {
      await capturedResult.refresh();
      // A retained event handler reads this store now, not its captured render value.
      expect(capturedResult.value).toBe(admitted);
      expect(capturedResult.getSnapshot()?.state).toBe('passed');
      expect(host.api.readResource).toHaveBeenCalledTimes(3);
      expect(host.api.watchResource).toHaveBeenCalledTimes(1);
    });
    expect(result.value?.state).toBe('passed');
    expect(renders).toEqual(baseline.map(value => value + 1));
    await act(async () => { base.dispose(); });
    expect(result.value).toBeUndefined();
    expect(capturedResult.getSnapshot()).toBeUndefined();
    expect(host.api.readResource).toHaveBeenCalledTimes(3);
  });
  it('defers disabled demand and admits Account Resources without a Machine', async () => {
    const host = createHostApiStub();
    const base = createPluginUiResourceStore({ pluginId: resourceRef.pluginId,
      client: { readResource: host.api.readResource, watchResource: host.api.watchResource } });
    const store = { ...base, requiresMachine: () => false };
    let result!: ReturnType<typeof useLivePluginResource>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useLivePluginResource(resourceRef, { enabled });
      return null;
    }
    const render = (enabled: boolean) => <PluginUiHostReadinessProviderInternal hostApi={host.api}
      context={createSurfaceContext({ machineConnectionPending: true, machineExecutionReady: false })}>
      <PluginHostApiProviderInternal hostApi={host.api} resourceStore={store}><Probe enabled={enabled} /></PluginHostApiProviderInternal>
    </PluginUiHostReadinessProviderInternal>;
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(false)); });
    await act(async () => { await result.refresh(); });
    expect(host.api.readResource).not.toHaveBeenCalled();
    expect(host.api.watchResource).not.toHaveBeenCalled();
    await act(async () => { tree.update(render(true)); });
    expect(host.api.readResource).toHaveBeenCalledTimes(1);
    const admitted = result.resource.value;
    await act(async () => { tree.update(render(false)); });
    await act(async () => { await result.refresh(); });
    expect(host.api.readResource).toHaveBeenCalledTimes(1);
    expect(result.resource.value).toBe(admitted);
    base.dispose();
  });
  it('distinguishes Machine admission from settled loading and preserves legacy context omission', async () => {
    const host = createHostApiStub();
    let answer: ReturnType<typeof usePluginHostReadiness> | undefined;
    function Probe() { answer = usePluginHostReadiness(); return null; }
    const render = (context: SurfaceContext) => (
      <PluginUiHostReadinessProviderInternal hostApi={host.api} context={context}><Probe /></PluginUiHostReadinessProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(createSurfaceContext({ machineConnectionPending: true, machineExecutionReady: false }))); });
    expect(answer).toMatchObject({ pending: true, ready: false });
    await act(async () => { tree.update(render(createSurfaceContext({ machineConnectionPending: false, machineExecutionReady: false }))); });
    expect(answer).toMatchObject({ pending: false, ready: false });
    await act(async () => { tree.update(render(createSurfaceContext({ machineConnectionPending: false, machineExecutionReady: true }))); });
    expect(answer).toMatchObject({ pending: false, ready: true, revision: 1 });
    await act(async () => { tree.update(render(createSurfaceContext())); });
    expect(answer).toMatchObject({ pending: false });
    expect(answer?.ready).toBeUndefined();
  });

  it('waits for requester admission without coupling Account reads to Machine readmission', async () => {
    const host = createHostApiStub();
    let answer: ReturnType<typeof usePluginHostReadiness> | undefined;
    function Probe() { answer = usePluginHostReadiness(false); return null; }
    const render = (pending: boolean, ready: boolean, requesterExecutionReady?: boolean) => (
      <PluginUiHostReadinessProviderInternal hostApi={host.api} context={createSurfaceContext({
        machineConnectionPending: pending, machineExecutionReady: ready, requesterExecutionReady,
      })}><Probe /></PluginUiHostReadinessProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(true, false, false)); });
    expect(answer).toEqual({ pending: false, ready: false, cause: 'requester_not_ready', revision: 0 });
    await act(async () => { tree.update(render(false, true, false)); });
    expect(answer).toEqual({ pending: false, ready: false, cause: 'requester_not_ready', revision: 0 });
    await act(async () => { tree.update(render(true, false, true)); });
    expect(answer).toEqual({ pending: false, ready: true, revision: 1 });
    await act(async () => { tree.update(render(false, true, true)); });
    expect(answer).toEqual({ pending: false, ready: true, revision: 1 });
    // A settled daemon outage never hides or re-starts direct Account state.
    await act(async () => { tree.update(render(false, false, true)); });
    expect(answer).toEqual({ pending: false, ready: true, revision: 1 });
    // Omission preserves hosts without the new requester observation.
    await act(async () => { tree.update(render(false, false)); });
    expect(answer).toEqual({ pending: false, ready: true, revision: 1 });
  });

  it.each([
    { kind: 'plugin', reference: resourceRef },
    { kind: 'Account host read', reference: { hostRead: 'usage.query', input: { queries: [] } } },
  ] satisfies ReadonlyArray<{ kind: string; reference: Parameters<PluginUiHostApi['readResource']>[0] }>)
  ('holds automatic and manual Resource reads until its requester is admitted ($kind)', async ({ reference }) => {
    const host = createHostApiStub();
    const projection: PluginUiResourceProjection<ResourceContent> = { decode: content => content };
    let result!: ReturnType<typeof usePluginResource>;
    let projected!: ReturnType<typeof useLivePluginResourceProjection<ResourceContent, PluginUiResourceSnapshot>>;
    function Probe() {
      // Admit live demand first; adding a first live observer to an existing
      // snapshot-only read intentionally requests a separate canonical reread.
      projected = useLivePluginResourceProjection(reference, projection, snapshot => snapshot);
      result = usePluginResource(reference);
      return null;
    }
    const render = (requesterExecutionReady: boolean) => (
      <PluginUiHostReadinessProviderInternal hostApi={host.api} context={createSurfaceContext({
        machineConnectionPending: false, machineExecutionReady: true, requesterExecutionReady,
      })}><PluginHostApiProvider hostApi={host.api}><Probe /></PluginHostApiProvider></PluginUiHostReadinessProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(false)); });
    expect(host.api.readResource).not.toHaveBeenCalled();
    expect(result.resource).toMatchObject({ pending: 'idle', error: { code: 'unavailable', readinessCause: 'requester_not_ready' } });
    expect(projected.value).toEqual(result.resource);
    await act(async () => { await result.refresh(); await projected.refresh(); });
    expect(host.api.readResource).not.toHaveBeenCalled();
    await act(async () => { tree.update(render(true)); });
    expect(host.api.readResource).toHaveBeenCalledTimes(1);
    expect(result.resource.value).toBeDefined();
    expect(projected.value).toEqual(result.resource);
  });

  it('presents readiness before raw and typed Resource selection and reacquires once', async () => {
    const initialAdmission = deferred<Awaited<ReturnType<PluginUiHostApi['watchResource']>>>();
    const watchResource = vi.fn<PluginUiHostApi['watchResource']>()
      .mockReturnValueOnce(initialAdmission.promise)
      .mockResolvedValue({ dispose() {} });
    const host = createHostApiStub({ watchResource });
    type Model = Readonly<{ status: string }>;
    const decode = vi.fn((content: ResourceContent): Model => {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(content.bytes));
      if (!parsed || typeof parsed !== 'object' || !('status' in parsed) || typeof parsed.status !== 'string') {
        throw new Error('Invalid status');
      }
      return { status: parsed.status };
    });
    const projection: PluginUiResourceProjection<Model> = { decode };
    let result!: ReturnType<typeof useLivePluginResource>;
    let projected!: ReturnType<typeof useLivePluginResourceProjection<Model, PluginUiResourceProjectionSnapshot<Model>>>;
    function Probe() {
      result = useLivePluginResource(resourceRef);
      projected = useLivePluginResourceProjection(resourceRef, projection, snapshot => snapshot);
      return null;
    }
    const render = (pending: boolean, ready: boolean) => (
      <PluginUiHostReadinessProviderInternal hostApi={host.api} context={createSurfaceContext({
        machineConnectionPending: pending, machineExecutionReady: ready,
      })}><PluginHostApiProvider hostApi={host.api}><Probe /></PluginHostApiProvider></PluginUiHostReadinessProviderInternal>
    );
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(render(true, false)); });
    expect(result.resource).toMatchObject({ pending: 'initial' });
    expect(projected.value).toMatchObject({ pending: 'initial' });
    expect(result.resource.error).toBeUndefined();
    expect(projected.value.error).toBeUndefined();
    expect(host.api.readResource).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();

    await act(async () => { tree.update(render(false, false)); });
    expect(result.resource).toMatchObject({ pending: 'idle', error: {
      code: 'unavailable', readinessCause: 'machine_not_ready', diagnostics: ['host_api_method_unavailable:readResource'],
    } });
    expect(projected.value).toMatchObject({ pending: 'idle', freshness: 'unknown', error: { code: 'unavailable' } });
    expect(projected.value.error).toEqual(result.resource.error);
    await act(async () => { await result.refresh(); await projected.refresh(); });
    expect(host.api.readResource).not.toHaveBeenCalled();
    expect(decode).not.toHaveBeenCalled();

    await act(async () => { tree.update(render(false, true)); });
    const retained = result.resource.value;
    const retainedModel = projected.value.value;
    if (!retained) throw new Error('Expected the mounted Resource to read its baseline.');
    await act(async () => { initialAdmission.resolve({ admittedDigest: retained.digest, dispose() {} }); });
    expect(retainedModel).toEqual({ status: 'ready' });
    expect(result.resource).toMatchObject({ pending: 'idle', freshness: 'fresh' });
    expect(projected.value).toMatchObject({ pending: 'idle', freshness: 'fresh' });
    expect(result.resource.error).toBeUndefined();
    expect(projected.value.error).toBeUndefined();
    expect(host.api.readResource).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);

    await act(async () => { tree.update(render(true, false)); });
    expect(result.resource).toMatchObject({ pending: 'refresh' });
    expect(projected.value).toMatchObject({ pending: 'refresh' });
    expect(result.resource.value).toBe(retained);
    expect(projected.value.value).toBe(retainedModel);

    await act(async () => { tree.update(render(false, false)); });
    expect(result.resource).toMatchObject({ pending: 'idle', freshness: 'stale', error: { code: 'unavailable' } });
    expect(projected.value).toMatchObject({ pending: 'idle', freshness: 'stale', error: { code: 'unavailable' } });
    expect(result.resource.value).toBe(retained);
    expect(projected.value.value).toBe(retainedModel);
    await act(async () => { await result.refresh(); await projected.refresh(); });
    expect(host.api.readResource).toHaveBeenCalledTimes(1);

    await act(async () => { tree.update(render(false, true)); });
    expect(result.resource).toMatchObject({ pending: 'idle', freshness: 'fresh' });
    expect(projected.value).toMatchObject({ pending: 'idle', freshness: 'fresh' });
    expect(result.resource.error).toBeUndefined();
    expect(projected.value.error).toBeUndefined();
    expect(result.resource.value).toBe(retained);
    expect(projected.value.value).toBe(retainedModel);
    expect(host.api.readResource).toHaveBeenCalledTimes(2);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it('shares an injected Resource owner across mounts without disposing it on one unmount', async () => {
    const host = createHostApiStub();
    let digest = `sha256:${'a'.repeat(64)}`;
    const store = createPluginUiResourceStore({ pluginId: resourceRef.pluginId, client: {
      readResource: async () => ({ contentType: 'text/plain', digest, bytes: new TextEncoder().encode(digest) }),
    } });
    const observed: Record<string, PluginUiResourceSnapshot> = {};
    function Probe({ id }: { id: string }) {
      observed[id] = usePluginResource(resourceRef).resource;
      return null;
    }
    let first: renderer.ReactTestRenderer;
    let second: renderer.ReactTestRenderer;
    await act(async () => {
      first = createRenderer(<PluginHostApiProviderInternal hostApi={host.api} resourceStore={store}><Probe id="first" /></PluginHostApiProviderInternal>);
      second = createRenderer(<PluginHostApiProviderInternal hostApi={host.api} resourceStore={store}><Probe id="second" /></PluginHostApiProviderInternal>);
    });
    expect(observed.first?.digest).toBe(digest);
    expect(observed.second?.digest).toBe(digest);
    expect(host.api.readResource).not.toHaveBeenCalled();
    await act(async () => { first!.unmount(); });
    digest = `sha256:${'b'.repeat(64)}`;
    await act(async () => { await store.getEntry(resourceRef).refresh(); });
    expect(observed.second?.digest).toBe(digest);
    await act(async () => { second!.unmount(); });
    store.dispose();
  });

  it('keeps motion inactive without a surface activity fact while Resource work remains live', () => {
    const seen: Array<Readonly<{
      animationActive: boolean;
      resourceActive: boolean;
      surfaceActive: boolean;
    }>> = [];
    function Probe() {
      seen.push({
        animationActive: useHappierUiAnimationActivityInternal(),
        resourceActive: usePluginHostApiResourceActive(),
        surfaceActive: usePluginSurfaceActivity().active,
      });
      return null;
    }

    act(() => {
      createRenderer(
        <PluginHostApiProviderInternal hostApi={createHostApiStub().api}>
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });
    expect(seen.at(-1)).toEqual({
      animationActive: false,
      resourceActive: true,
      surfaceActive: false,
    });
  });

  it('exposes only the host-injected ephemeral shared scope and has no artifact-local fallback', () => {
    const scope: PluginUiEphemeralSharedScope = {
      acquire: vi.fn(() => null),
    };
    const seen: Array<PluginUiEphemeralSharedScope | null> = [];

    function Probe() {
      seen.push(usePluginUiEphemeralSharedScope());
      return null;
    }

    let withoutScope: renderer.ReactTestRenderer | undefined;
    act(() => {
      withoutScope = createRenderer(
        <PluginHostApiProviderInternal hostApi={createHostApiStub().api}>
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });
    expect(seen.at(-1)).toBeNull();

    let withScope: renderer.ReactTestRenderer | undefined;
    act(() => {
      withScope = createRenderer(
        <PluginHostApiProviderInternal
          hostApi={createHostApiStub().api}
          ephemeralSharedScope={scope}
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });
    expect(seen.at(-1)).toBe(scope);

    act(() => {
      withoutScope?.unmount();
      withScope?.unmount();
    });
  });

  it('accepts a minimal bound Resource client without a Surface host facade', async () => {
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => ({
        contentType: 'application/json',
        digest: `sha256:${'9'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"session":"a"}'),
      })),
      watchResource: vi.fn(async () => ({ dispose: vi.fn() })),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const observed: PluginUiResourceSnapshot[] = [];
    const admitted = deferred<void>();
    const unsubscribe = entry.subscribe(() => {
      const snapshot = entry.getSnapshot();
      observed.push(snapshot);
      if (snapshot.freshness === 'fresh') admitted.resolve();
    }, true);

    await act(async () => { await admitted.promise; });

    expect(client.readResource).toHaveBeenCalledWith({
      pluginId: 'acme.preview',
      localId: 'review-summary',
    }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(client.watchResource).toHaveBeenCalledTimes(1);
    expect(observed.at(-1)).toMatchObject({
      freshness: 'fresh',
      subscription: 'live',
    });

    unsubscribe();
    store.dispose();
  });

  it('reads canonical Resource bytes while a live watch admission is still pending', async () => {
    const watchAdmission = deferred<Disposable>();
    const calls: string[] = [];
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => {
        calls.push('read');
        return {
          contentType: 'application/json',
          digest: `sha256:${'8'.repeat(64)}`,
          bytes: new TextEncoder().encode('{"session":"a"}'),
        };
      }),
      watchResource: vi.fn(async () => {
        calls.push('watch');
        return await watchAdmission.promise;
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const baselineAdmitted = deferred<void>();
    const unsubscribe = entry.subscribe(() => {
      if (entry.getSnapshot().freshness === 'fresh') baselineAdmitted.resolve();
    }, true);

    // A watch carries invalidations only. Its admission must not become the
    // sole route to the authoritative Resource snapshot: a pending transport
    // open still has to show the mounted Resource's current bytes.
    expect(calls).toEqual(['watch', 'read']);

    await act(async () => {
      await baselineAdmitted.promise;
    });
    expect(entry.getSnapshot()).toMatchObject({
      freshness: 'fresh',
      subscription: 'establishing',
    });

    await act(async () => {
      watchAdmission.resolve({ dispose: vi.fn() });
      await Promise.resolve();
    });
    // Establishment remains a level-triggered re-sync boundary even when the
    // independent baseline read has already completed.
    expect(calls).toEqual(['watch', 'read', 'read']);

    unsubscribe();
    store.dispose();
  });

  it('does not reread when contextual watch admission confirms the in-flight baseline digest', async () => {
    const digest = `sha256:${'3'.repeat(64)}`;
    const watchAdmission = deferred<Disposable & Readonly<{ admittedDigest?: string }>>();
    const calls: string[] = [];
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => {
        calls.push('read');
        return {
          contentType: 'application/json',
          digest,
          bytes: new TextEncoder().encode('{"session":"confirmed"}'),
        };
      }),
      watchResource: vi.fn(async () => {
        calls.push('watch');
        return await watchAdmission.promise;
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const admitted = deferred<void>();
    const unsubscribe = entry.subscribe(() => {
      const snapshot = entry.getSnapshot();
      if (snapshot.subscription === 'live' && snapshot.freshness === 'fresh') admitted.resolve();
    }, true);

    await act(async () => { await Promise.resolve(); });
    expect(calls).toEqual(['watch', 'read']);

    await act(async () => {
      watchAdmission.resolve({ dispose: vi.fn(), admittedDigest: digest });
      await admitted.promise;
    });

    // The known admission digest proves this in-flight canonical read already
    // crossed the watch's resynchronization boundary. A different digest must
    // still queue the normal second read.
    expect(calls).toEqual(['watch', 'read']);

    unsubscribe();
    store.dispose();
  });

  it('rereads canonical Resource bytes when an existing static entry gains its first live subscriber', async () => {
    const watchAdmission = deferred<Disposable>();
    const calls: string[] = [];
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => {
        calls.push('read');
        return {
          contentType: 'application/json',
          digest: `sha256:${'4'.repeat(64)}`,
          bytes: new TextEncoder().encode('{"session":"static-to-live"}'),
        };
      }),
      watchResource: vi.fn(async () => {
        calls.push('watch');
        return await watchAdmission.promise;
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const staticRead = deferred<void>();
    const unsubscribeStatic = entry.subscribe(() => {
      if (entry.getSnapshot().freshness === 'fresh') staticRead.resolve();
    }, false);
    let unsubscribeLive: (() => void) | undefined;

    try {
      await act(async () => { await staticRead.promise; });
      expect(calls).toEqual(['read']);

      unsubscribeLive = entry.subscribe(() => {}, true);

      // A first live subscriber activates the invalidation channel, but that
      // new lifecycle must not make the existing static snapshot its only
      // authoritative read while admission is pending.
      expect(calls).toEqual(['read', 'watch', 'read']);
    } finally {
      unsubscribeLive?.();
      unsubscribeStatic();
      watchAdmission.resolve({ dispose: vi.fn() });
      store.dispose();
    }
  });

  it('recovers a transient initial watch-open failure on a host signal without discarding last-known-good Resource bytes', async () => {
    vi.useFakeTimers();
    try {
      const lastKnownGood: ResourceContent = {
        contentType: 'application/json',
        digest: `sha256:${'7'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"status":"last-known-good"}'),
      };
      const recovered: ResourceContent = {
        contentType: 'application/json',
        digest: `sha256:${'6'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"status":"recovered"}'),
      };
      const recoveryRead = deferred<ResourceContent>();
      let reads = 0;
      let recover: (() => void) | undefined;
      const client: PluginUiResourceClient = {
        onWatchRecovery(listener) {
          recover = listener;
          return { dispose() { recover = undefined; } };
        },
        readResource: vi.fn(async () => {
          reads += 1;
          return reads === 1 ? lastKnownGood : await recoveryRead.promise;
        }),
        watchResource: vi.fn()
          .mockRejectedValueOnce(Object.assign(new Error('temporary transport failure'), {
            code: 'plugin_resource_transport_error',
          }))
          .mockResolvedValueOnce({ dispose: vi.fn() }),
      };
      const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
      const entry = store.getEntry('review-summary');
      const baseline = deferred<void>();
      const unsubscribeBaseline = entry.subscribe(() => {
        if (entry.getSnapshot().freshness === 'fresh') baseline.resolve();
      }, false);
      await act(async () => { await baseline.promise; });
      unsubscribeBaseline();

      const recoveredSnapshot = deferred<void>();
      const unsubscribeLive = entry.subscribe(() => {
        const snapshot = entry.getSnapshot();
        if (snapshot.subscription === 'live' && snapshot.digest === recovered.digest) recoveredSnapshot.resolve();
      }, true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(entry.getSnapshot()).toMatchObject({
        value: lastKnownGood,
        digest: lastKnownGood.digest,
        freshness: 'stale',
        subscription: 'reconnecting',
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(client.watchResource).toHaveBeenCalledTimes(1);
      await act(async () => {
        recover!();
      });
      expect(client.watchResource).toHaveBeenCalledTimes(2);

      await act(async () => {
        recoveryRead.resolve(recovered);
        await recoveredSnapshot.promise;
      });
      expect(entry.getSnapshot()).toMatchObject({
        value: recovered,
        digest: recovered.digest,
        freshness: 'fresh',
        subscription: 'live',
      });

      unsubscribeLive();
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases initial watch-open recovery when its Account lifetime retires', async () => {
    vi.useFakeTimers();
    try {
      const account = createAccountLifetime();
      const recoveryListeners = new Set<() => void>();
      const client: PluginUiResourceClient = {
        onWatchRecovery(listener) {
          recoveryListeners.add(listener);
          return { dispose() { recoveryListeners.delete(listener); } };
        },
        readResource: vi.fn(async () => new Promise<ResourceContent>(() => {})),
        watchResource: vi.fn(async () => {
          throw Object.assign(new Error('temporary transport failure'), {
            code: 'plugin_resource_transport_error',
          });
        }),
      };
      const store = createPluginUiResourceStore({
        client,
        accountLifetime: account.lifetime,
        pluginId: 'acme.preview',
      });
      const entry = store.getEntry('review-summary');
      entry.subscribe(() => {
      }, true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(entry.getSnapshot().subscription).toBe('reconnecting');
      expect(recoveryListeners.size).toBe(1);

      account.retire();
      expect(recoveryListeners.size).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(client.watchResource).toHaveBeenCalledTimes(1);
      expect(entry.getSnapshot()).toMatchObject({
        freshness: 'unknown',
        subscription: 'ended',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a terminal initial watch-open failure', async () => {
    vi.useFakeTimers();
    try {
      const client: PluginUiResourceClient = {
        readResource: vi.fn(async () => new Promise<ResourceContent>(() => {})),
        watchResource: vi.fn(async () => {
          throw Object.assign(new Error('generation is stale'), {
            code: 'plugin_generation_stale',
            retryable: false,
          });
        }),
      };
      const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
      const entry = store.getEntry('review-summary');
      const unsubscribe = entry.subscribe(() => {}, true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(entry.getSnapshot().subscription).toBe('ended');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(client.watchResource).toHaveBeenCalledTimes(1);

      unsubscribe();
      store.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads canonical bytes when the live watch transport fails terminally', async () => {
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'c'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"snapshot-after-terminal-watch"}'),
    };
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => value),
      watchResource: vi.fn(async () => {
        throw Object.assign(new Error('watch transport is unavailable'), {
          code: 'unavailable',
          retryable: false,
        });
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const unsubscribe = entry.subscribe(() => {}, true);

    await vi.waitFor(() => {
      expect(entry.getSnapshot().subscription).toBe('ended');
    });

    // A transport refusal ends watching without withdrawing read authority.
    // The independent baseline can still admit canonical bytes; a stale
    // generation refusal instead aborts reads started under that authority.
    expect(client.readResource).toHaveBeenCalledTimes(1);
    expect(entry.getSnapshot()).toMatchObject({
      value,
      digest: value.digest,
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'ended',
    });

    unsubscribe();
    store.dispose();
  });

  it('rereads once after its last live consumer remounts without losing unsupported truth', async () => {
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'d'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"unsupported-remount"}'),
    };
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => value),
      watchResource: vi.fn(async () => {
        throw Object.assign(new Error('watching is unavailable'), {
          code: 'unsupported_host_method',
          retryable: false,
        });
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const firstUnsubscribe = entry.subscribe(() => {}, true);

    await vi.waitFor(() => {
      expect(client.readResource).toHaveBeenCalledTimes(1);
      expect(entry.getSnapshot().subscription).toBe('unsupported');
    });
    firstUnsubscribe();

    // No active watch remains, but this is a capability fact, not a terminal
    // Resource lifecycle state. The mounted store remains the one owner.
    expect(entry.getSnapshot().subscription).toBe('unsupported');

    const secondUnsubscribe = entry.subscribe(() => {}, true);
    await vi.waitFor(() => {
      expect(client.readResource).toHaveBeenCalledTimes(2);
    });
    expect(client.watchResource).toHaveBeenCalledTimes(1);
    expect(entry.getSnapshot()).toMatchObject({
      value,
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });

    secondUnsubscribe();
    store.dispose();
  });

  it('keeps last-known-good Resource bytes when the protocol completes a live watch', async () => {
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'5'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"complete"}'),
    };
    let deliver!: (event: ResourceSubscriptionEvent) => void;
    const dispose = vi.fn();
    const client: PluginUiResourceClient = {
      readResource: vi.fn(async () => value),
      watchResource: vi.fn(async (_resource, listener) => {
        deliver = listener;
        return { dispose };
      }),
    };
    const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
    const entry = store.getEntry('review-summary');
    const baseline = deferred<void>();
    const unsubscribe = entry.subscribe(() => {
      if (entry.getSnapshot().freshness === 'fresh') baseline.resolve();
    }, true);
    await act(async () => { await baseline.promise; });

    await act(async () => {
      deliver({ version: 1, subscriptionId: 'watch-1', kind: 'complete', diagnostics: [] });
    });

    expect(entry.getSnapshot()).toMatchObject({
      value,
      digest: value.digest,
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'ended',
    });
    expect(entry.getSnapshot().error).toBeUndefined();
    expect(dispose).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.dispose();
  });

  const reopenableTerminalWatchEvents: readonly Readonly<{
    label: string;
    event: ResourceSubscriptionEvent;
  }>[] = [
    {
      label: 'completes',
      event: { version: 1, subscriptionId: 'watch-1', kind: 'complete', diagnostics: [] },
    },
    {
      label: 'errors',
      event: {
        version: 1,
        subscriptionId: 'watch-1',
        kind: 'error',
        code: 'unavailable',
        diagnostics: ['transport ended'],
      },
    },
  ];

  it.each(reopenableTerminalWatchEvents)(
    'allows a later live consumer to reopen after the prior watch $label',
    async ({ event }) => {
      const value: ResourceContent = {
        contentType: 'application/json',
        digest: `sha256:${'4'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"status":"reopen-after-complete"}'),
      };
      const deliveries: Array<(event: ResourceSubscriptionEvent) => void> = [];
      const client: PluginUiResourceClient = {
        readResource: vi.fn(async () => value),
        watchResource: vi.fn(async (_resource, listener) => {
          deliveries.push(listener);
          return { dispose: vi.fn() };
        }),
      };
      const store = createPluginUiResourceStore({ client, pluginId: 'acme.preview' });
      const entry = store.getEntry('review-summary');
      const firstUnsubscribe = entry.subscribe(() => {}, true);

      await vi.waitFor(() => {
        expect(entry.getSnapshot().subscription).toBe('live');
        expect(deliveries).toHaveLength(1);
      });
      await act(async () => {
        deliveries[0]?.(event);
      });
      expect(entry.getSnapshot().subscription).toBe('ended');
      firstUnsubscribe();

      const secondUnsubscribe = entry.subscribe(() => {}, true);
      await vi.waitFor(() => {
        expect(client.watchResource).toHaveBeenCalledTimes(2);
        expect(deliveries).toHaveLength(2);
        expect(entry.getSnapshot().subscription).toBe('live');
      });

      secondUnsubscribe();
      store.dispose();
    },
  );

  // The removed "exposes the canonical SDK host API identity without a
  // framework-local facade" case only asserted that the `vi.fn()` stub above
  // returned what the same file told it to return, and would have passed
  // against an empty package (plan UI-D23). The architectural claim it borrowed
  // its name from is enforced structurally by `packageBoundary.test.ts`
  // ("does not declare a second PluginUiHostApi or export the host factory").
  it('fails clearly when a host API provider is missing', () => {
    function Probe() {
      usePluginHostApi();
      return null;
    }

    expect(() => {
      act(() => {
        createRenderer(<Probe />);
      });
    }).toThrow(/PluginHostApiProvider/);
  });

  it('keeps a successful snapshot when live watching is unavailable (UI-D05)', async () => {
    const host = createHostApiStub();
    const snapshots: PluginUiResourceSnapshot[] = [];
    let subscribedDuringRender = false;
    let isRendering = false;

    function Probe() {
      isRendering = true;
      const summary = usePluginResource(resourceRef);
      isRendering = false;
      snapshots.push(summary.resource);
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });

    expect(subscribedDuringRender).toBe(false);
    expect(host.api.readResource).toHaveBeenCalledWith(resourceRef, expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    // The snapshot hook is snapshot-only: it never establishes a subscription.
    expect(host.api.watchContext).not.toHaveBeenCalled();
    expect(snapshots.at(-1)).toMatchObject({
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });
    expect(snapshots.at(-1)?.value).toMatchObject({ digest: `sha256:${'1'.repeat(64)}` });

    await act(async () => {
      tree?.unmount();
    });
  });

  it('preserves snapshot-only unsupported status across an unobserved remount', async () => {
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
    });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(usePluginResource(resourceRef).resource);
      return null;
    }

    function Harness({ mounted }: Readonly<{ mounted: boolean }>) {
      return (
        <PluginHostApiProvider hostApi={host.api}>
          {mounted ? <Probe /> : null}
        </PluginHostApiProvider>
      );
    }

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = createRenderer(<Harness mounted />);
    });
    expect(snapshots.at(-1)).toMatchObject({
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });

    await act(async () => {
      tree.update(<Harness mounted={false} />);
    });
    await act(async () => {
      tree.update(<Harness mounted />);
    });

    expect(host.api.watchResource).not.toHaveBeenCalled();
    expect(snapshots.at(-1)).toMatchObject({
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });
  });

  it('re-reads through the snapshot authority on explicit refresh', async () => {
    const host = createHostApiStub();
    let refresh: (() => unknown) | undefined;
    const digests: string[] = [];

    function Probe() {
      const summary = usePluginResource(resourceRef);
      refresh = summary.refresh;
      if (summary.resource.value) digests.push(summary.resource.value.digest);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    expect(digests).toEqual([`sha256:${'1'.repeat(64)}`]);

    const nextRead = deferred<ResourceContent>();
    vi.mocked(host.api.readResource).mockImplementationOnce(() => nextRead.promise);
    const nextResource: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'2'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"updated"}'),
    };
    await act(async () => {
      const pending = refresh?.();
      expect(pending).toBeInstanceOf(Promise);
      let settled = false;
      void Promise.resolve(pending).then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      nextRead.resolve(nextResource);
      await pending;
    });

    expect(host.api.readResource).toHaveBeenCalledTimes(2);
    expect(digests.at(-1)).toBe(`sha256:${'2'.repeat(64)}`);
  });

  it('ends a missing Resource read without fabricating a value', async () => {
    const host = createHostApiStub({
      readResource: vi.fn(async () => {
        throw Object.assign(new Error('plugin_resource_not_found'), { code: 'plugin_resource_not_found' });
      }),
    });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      const summary = usePluginResource(resourceRef);
      snapshots.push(summary.resource);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });

    expect(snapshots.at(-1)).toMatchObject({
      freshness: 'unknown',
      pending: 'idle',
      error: { code: 'plugin_resource_not_found' },
      subscription: 'ended',
    });
    expect(snapshots.at(-1)?.value).toBeUndefined();
    expect(snapshots.at(-1)?.digest).toBeUndefined();
  });

  it('keeps last-known-good bytes and publishes stale/error facts when an explicit refresh fails', async () => {
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'3'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"ready"}'),
    };
    let failRefresh = false;
    const host = createHostApiStub({
      readResource: vi.fn(async () => {
        if (failRefresh) throw Object.assign(new Error('temporary resource failure'), { code: 'temporary' });
        return value;
      }),
    });
    let refresh: (() => void) | undefined;
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      const summary = usePluginResource(resourceRef);
      refresh = summary.refresh;
      snapshots.push(summary.resource);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    expect(snapshots.at(-1)).toMatchObject({
      value,
      digest: value.digest,
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });

    failRefresh = true;
    await act(async () => {
      refresh?.();
    });

    expect(snapshots.at(-1)).toMatchObject({
      value,
      digest: value.digest,
      freshness: 'stale',
      pending: 'idle',
      error: { code: 'temporary' },
      subscription: 'unsupported',
    });
  });

  it('keeps a live hook truthful when the host refuses to serve watchResource', async () => {
    // Both physical transports refuse an unadvertised method locally, so the
    // host — not a method set sampled once at mount — is the admission
    // authority. A refusal is the capability fact the hook reports.
    const watchResource: PluginUiHostApi['watchResource'] = vi.fn(async () => {
      throw Object.assign(new Error('watchResource is not installed for this mount'), {
        code: 'unsupported_method',
        retryable: false,
      });
    });
    const host = createHostApiStub({ watchResource });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(useLivePluginResource(resourceRef).resource);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });

    expect(watchResource).toHaveBeenCalledTimes(1);
    expect(snapshots.at(-1)).toMatchObject({
      freshness: 'fresh',
      pending: 'idle',
      subscription: 'unsupported',
    });
  });

  it('suspends retained Resource work and resumes fresh without losing its snapshot', async () => {
    let revision = 1;
    const activeWatches = new Set<number>();
    let watchId = 0;
    const host = createHostApiStub({
      readResource: async () => ({
        contentType: 'application/json',
        digest: `sha256:${String(revision).repeat(64)}`,
        bytes: new TextEncoder().encode(JSON.stringify({ revision })),
      }),
      watchResource: async () => {
        const id = ++watchId;
        activeWatches.add(id);
        return { dispose: () => { activeWatches.delete(id); } };
      },
    });
    const snapshots: PluginUiResourceSnapshot[] = [];
    function Probe() {
      snapshots.push(useLivePluginResource(resourceRef).resource);
      return null;
    }
    const content = (active?: boolean) => <PluginHostApiProviderInternal hostApi={host.api}
      {...(active === undefined ? {} : { surfaceActivity: { active } })}><Probe /></PluginHostApiProviderInternal>;
    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = createRenderer(content(true)); });
    expect(activeWatches.size).toBe(1);
    const retained = snapshots.at(-1)?.value;
    await act(async () => { tree.update(content(false)); });
    expect(activeWatches.size).toBe(0);
    expect(snapshots.at(-1)?.value).toBe(retained);
    revision = 2;
    await act(async () => { tree.update(content(true)); });
    expect(activeWatches.size).toBe(1);
    expect(snapshots.at(-1)?.digest).toBe(`sha256:${'2'.repeat(64)}`);
    await act(async () => { tree.update(content()); });
    expect(activeWatches.size).toBe(1);
  });

  it('reuses the same Resource entry when React replaces its subscription mode', async () => {
    const watchResource: PluginUiHostApi['watchResource'] = vi.fn(async () => ({ dispose: vi.fn() }));
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
      watchResource,
    });

    function Probe({ live }: Readonly<{ live: boolean }>) {
      const summary = live
        ? useLivePluginResource(resourceRef)
        : usePluginResource(resourceRef);
      return <output data-subscription={summary.resource.subscription} />;
    }

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe live={false} />
        </PluginHostApiProvider>,
      );
    });
    expect(watchResource).not.toHaveBeenCalled();

    await act(async () => {
      tree.update(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe live />
        </PluginHostApiProvider>,
      );
      await Promise.resolve();
    });

    expect(watchResource).toHaveBeenCalledTimes(1);
    expect(tree.root.findByType('output').props['data-subscription']).toBe('live');
  });

  it('coalesces bare and same-plugin Resource references without aliasing another plugin', async () => {
    const ownerValue: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'a'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"owner":true}'),
    };
    const otherValue: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'b'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"owner":false}'),
    };
    let failOwnerRefresh = false;
    const readResource: PluginUiHostApi['readResource'] = vi.fn(async (reference) => {
      if (typeof reference !== 'string' && 'hostRead' in reference) throw new Error('Unsupported host read in plugin Resource fixture');
      const pluginId = typeof reference === 'string' ? 'acme.preview' : reference.pluginId;
      if (pluginId === 'acme.preview' && failOwnerRefresh) {
        throw Object.assign(new Error('temporary resource failure'), { code: 'temporary' });
      }
      return pluginId === 'acme.preview' ? ownerValue : otherValue;
    });
    const watchAdmissions: Array<ReturnType<typeof deferred<Disposable>>> = [];
    const watchResource: PluginUiHostApi['watchResource'] = vi.fn(() => {
      const admission = deferred<Disposable>();
      watchAdmissions.push(admission);
      return admission.promise;
    });
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
      readResource,
      watchResource,
    });
    const snapshots: Array<Readonly<{
      bare: PluginUiResourceSnapshot;
      qualified: PluginUiResourceSnapshot;
      other: PluginUiResourceSnapshot;
    }>> = [];
    let refreshOwner: (() => void) | undefined;
    const admitted = deferred<void>();
    const refreshFailed = deferred<void>();

    function Probe() {
      const bare = useLivePluginResource('review-summary');
      const qualified = useLivePluginResource(resourceRef);
      const other = useLivePluginResource({ pluginId: 'other.plugin', localId: 'review-summary' });
      refreshOwner = bare.refresh;
      if (bare.resource.freshness === 'fresh' && other.resource.freshness === 'fresh') {
        admitted.resolve();
      }
      if (bare.resource.error?.code === 'temporary') refreshFailed.resolve();
      snapshots.push({
        bare: bare.resource,
        qualified: qualified.resource,
        other: other.resource,
      });
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = createRenderer(
        <PluginHostApiProviderInternal
          hostApi={host.api}
          accountLifetime={null}
          resourceStoreGeneration="generation-a"
          mountedPluginId="acme.preview"
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });

    // The two qualified entries establish independent invalidation watches,
    // while their canonical baseline reads proceed without waiting for either
    // admission. The local spelling is normalized before both boundaries.
    expect(watchResource).toHaveBeenCalledTimes(2);
    expect(readResource).toHaveBeenCalledTimes(2);
    expect(readResource.mock.calls.map(([reference]) => reference)).toEqual([
      resourceRef,
      { pluginId: 'other.plugin', localId: 'review-summary' },
    ]);
    await act(async () => {
      for (const admission of watchAdmissions) admission.resolve({ dispose: vi.fn() });
      await admitted.promise;
    });

    const admittedSnapshots = snapshots.at(-1);
    if (!admittedSnapshots) throw new Error('Expected Resource snapshots after admission.');
    expect(readResource).toHaveBeenCalledTimes(4);
    // A settled watch is a level-triggered resync boundary. The two public
    // spellings still share one entry and one canonical identity for each
    // read/watch pair.
    expect(readResource.mock.calls.map(([reference]) => reference)).toEqual([
      resourceRef,
      { pluginId: 'other.plugin', localId: 'review-summary' },
      resourceRef,
      { pluginId: 'other.plugin', localId: 'review-summary' },
    ]);
    expect(watchResource.mock.calls.map(([reference]) => reference)).toEqual([
      resourceRef,
      { pluginId: 'other.plugin', localId: 'review-summary' },
    ]);
    expect(admittedSnapshots.bare).toBe(admittedSnapshots.qualified);
    expect(admittedSnapshots.bare.value).toBe(ownerValue);
    expect(admittedSnapshots.other).not.toBe(admittedSnapshots.bare);
    expect(admittedSnapshots.other.value).toBe(otherValue);

    failOwnerRefresh = true;
    await act(async () => {
      refreshOwner?.();
      await refreshFailed.promise;
    });

    const failed = snapshots.at(-1);
    if (!failed) throw new Error('Expected Resource snapshots after refresh.');
    expect(readResource).toHaveBeenCalledTimes(5);
    expect(failed.bare).toBe(failed.qualified);
    expect(failed.bare).toMatchObject({
      value: ownerValue,
      digest: ownerValue.digest,
      freshness: 'stale',
      pending: 'idle',
      error: { code: 'temporary' },
    });

    await act(async () => {
      tree?.unmount();
    });
  });

  it('re-reads canonical bytes when an invalidation repeats the fresh digest', async () => {
    let deliver: ((event: ResourceSubscriptionEvent) => void) | undefined;
    const watchResource: PluginUiHostApi['watchResource'] = async (_resource, listener) => {
      deliver = listener;
      return { dispose: vi.fn() };
    };
    const firstValue: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'d'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"first"}'),
    };
    const currentValue: { value: ResourceContent } = { value: firstValue };
    const readResource = vi.fn(async () => currentValue.value);
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
      watchResource,
      readResource,
    });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(useLivePluginResource(resourceRef).resource);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    const before = snapshots.at(-1);
    if (!before || !deliver) throw new Error('Expected a live Resource subscription.');
    const readsBeforeInvalidation = readResource.mock.calls.length;
    const currentValueAfterInvalidation: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'e'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"current"}'),
    };
    currentValue.value = currentValueAfterInvalidation;

    await act(async () => {
      deliver({
        version: 1,
        subscriptionId: 'subscription-1',
        kind: 'invalidated',
        digest: before.digest!,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(readResource).toHaveBeenCalledTimes(readsBeforeInvalidation + 1);
    expect(snapshots.at(-1)).toMatchObject({
      value: currentValueAfterInvalidation,
      digest: currentValueAfterInvalidation.digest,
      freshness: 'fresh',
      pending: 'idle',
    });
  });

  it('does not publish a semantic update when that duplicate-digest reread is identical', async () => {
    let deliver: ((event: ResourceSubscriptionEvent) => void) | undefined;
    const watchResource: PluginUiHostApi['watchResource'] = async (_resource, listener) => {
      deliver = listener;
      return { dispose: vi.fn() };
    };
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'f'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"unchanged"}'),
    };
    const readResource = vi.fn(async () => value);
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
      watchResource,
      readResource,
    });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(useLivePluginResource(resourceRef).resource);
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    const before = snapshots.at(-1);
    const renderCount = snapshots.length;
    if (!before || !deliver) throw new Error('Expected a live Resource subscription.');
    const readsBeforeInvalidation = readResource.mock.calls.length;

    await act(async () => {
      deliver({
        version: 1,
        subscriptionId: 'subscription-1',
        kind: 'invalidated',
        digest: before.digest!,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(readResource).toHaveBeenCalledTimes(readsBeforeInvalidation + 1);
    expect(snapshots).toHaveLength(renderCount);
    expect(snapshots.at(-1)).toBe(before);
  });

  it('keeps an admitted snapshot stable across coalesced duplicate-digest wakeups', async () => {
    let deliver: ((event: ResourceSubscriptionEvent) => void) | undefined;
    const watchResource: PluginUiHostApi['watchResource'] = async (_resource, listener) => {
      deliver = listener;
      return { dispose: vi.fn() };
    };
    const value: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'g'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"status":"unchanged"}'),
    };
    const firstReread = deferred<ResourceContent>();
    const firstRereadStarted = deferred<void>();
    let deferNextRead = false;
    const readResource = vi.fn(() => {
      if (deferNextRead) {
        deferNextRead = false;
        firstRereadStarted.resolve();
        return firstReread.promise;
      }
      return Promise.resolve(value);
    });
    const host = createHostApiStub({
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['watchResource'] }),
      watchResource,
      readResource,
    });
    const snapshots: PluginUiResourceSnapshot[] = [];
    const baselineAdmitted = deferred<void>();

    function Probe() {
      const resource = useLivePluginResource(resourceRef).resource;
      snapshots.push(resource);
      if (resource.freshness === 'fresh') baselineAdmitted.resolve();
      return null;
    }

    await act(async () => {
      createRenderer(
        <PluginHostApiProvider hostApi={host.api}>
          <Probe />
        </PluginHostApiProvider>,
      );
    });
    // useSyncExternalStore subscribes from React's effect phase. Waiting for
    // the baseline inside the mounting act deadlocks that phase before the
    // Resource owner is allowed to establish its watch/read pair.
    await act(async () => {
      await baselineAdmitted.promise;
    });
    const before = snapshots.at(-1);
    const renderCount = snapshots.length;
    if (!before || !deliver) throw new Error('Expected a live Resource subscription.');
    const readsBeforeInvalidations = readResource.mock.calls.length;
    // A React subscription replacement may perform another initial read while
    // establishing the live store. Delay the first *invalidation* reread, not
    // a numerically assumed baseline call, so this regression tests the
    // Resource owner's coalescing contract rather than renderer timing.
    deferNextRead = true;

    await act(async () => {
      deliver({
        version: 1,
        subscriptionId: 'subscription-1',
        kind: 'invalidated',
        digest: before.digest!,
      });
      await firstRereadStarted.promise;
      deliver({
        version: 1,
        subscriptionId: 'subscription-1',
        kind: 'invalidated',
        digest: before.digest!,
      });
      firstReread.resolve(value);
      // Let the first reread settle and schedule the single coalesced follow-up
      // without making this regression wait indefinitely when that owner loses
      // the pending wakeup.
      await Promise.resolve();
      await Promise.resolve();
    });

    // The two same-digest wakeups coalesce into one in-flight reread plus one
    // convergence reread, irrespective of renderer-owned baseline timing.
    expect(readResource).toHaveBeenCalledTimes(readsBeforeInvalidations + 2);
    expect(snapshots).toHaveLength(renderCount);
    expect(snapshots.at(-1)).toBe(before);
  });

  it('does not let a late Account-A read publish into an Account-B/generation store', async () => {
    const accountA = createAccountLifetime();
    const accountB = createAccountLifetime();
    const accountARead = deferred<ResourceContent>();
    const accountBValue: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'b'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"account":"b"}'),
    };
    let readCount = 0;
    const host = createHostApiStub({
      readResource: vi.fn(() => {
        readCount += 1;
        return readCount === 1 ? accountARead.promise : Promise.resolve(accountBValue);
      }),
    });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(usePluginResource(resourceRef).resource);
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = createRenderer(
        <PluginHostApiProviderInternal
          hostApi={host.api}
          accountLifetime={accountA.lifetime}
          resourceStoreGeneration="generation-a"
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });

    await act(async () => {
      accountA.retire();
      tree?.update(
        <PluginHostApiProviderInternal
          hostApi={host.api}
          accountLifetime={accountB.lifetime}
          resourceStoreGeneration="generation-b"
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });
    await act(async () => {
      accountARead.resolve({
        contentType: 'application/json',
        digest: `sha256:${'a'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"account":"a"}'),
      });
      await Promise.resolve();
    });

    expect(snapshots.some((snapshot) => snapshot.digest === `sha256:${'a'.repeat(64)}`)).toBe(false);
    expect(snapshots.at(-1)).toMatchObject({
      digest: accountBValue.digest,
      freshness: 'fresh',
      pending: 'idle',
    });
  });

  it('does not alias an identical Resource reference across bound host-API lifetimes', async () => {
    const account = createAccountLifetime();
    const hostARead = deferred<ResourceContent>();
    const hostA = createHostApiStub({ readResource: vi.fn(() => hostARead.promise) });
    const hostBValue: ResourceContent = {
      contentType: 'application/json',
      digest: `sha256:${'c'.repeat(64)}`,
      bytes: new TextEncoder().encode('{"host":"b"}'),
    };
    const hostB = createHostApiStub({ readResource: vi.fn(async () => hostBValue) });
    const snapshots: PluginUiResourceSnapshot[] = [];

    function Probe() {
      snapshots.push(usePluginResource(resourceRef).resource);
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = createRenderer(
        <PluginHostApiProviderInternal
          hostApi={hostA.api}
          accountLifetime={account.lifetime}
          resourceStoreGeneration="generation-a"
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });

    await act(async () => {
      tree?.update(
        <PluginHostApiProviderInternal
          hostApi={hostB.api}
          accountLifetime={account.lifetime}
          resourceStoreGeneration="generation-a"
        >
          <Probe />
        </PluginHostApiProviderInternal>,
      );
    });
    await act(async () => {
      hostARead.resolve({
        contentType: 'application/json',
        digest: `sha256:${'a'.repeat(64)}`,
        bytes: new TextEncoder().encode('{"host":"a"}'),
      });
      await Promise.resolve();
    });

    expect(snapshots.some((snapshot) => snapshot.digest === `sha256:${'a'.repeat(64)}`)).toBe(false);
    expect(snapshots.at(-1)).toMatchObject({
      digest: hostBValue.digest,
      freshness: 'fresh',
      pending: 'idle',
    });
  });
});
