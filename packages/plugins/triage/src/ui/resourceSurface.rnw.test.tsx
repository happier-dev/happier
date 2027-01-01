// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { afterEach, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { renderSurface } from './surface.js';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import { createTriageResolveResourceActionHandler } from '../actions/resolveResource.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionInputV1Schema } from '../actions/resolveResourceProtocol.js';
import { createTriageReobserveEntryActionHandler } from '../actions/reobserveEntry.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema } from '../actions/reobserveEntryProtocol.js';
import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, TriageMountedUiInputV1Schema } from '../actions/mountedUiProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { createSessionPullRequestOperationsBinding } from '../sessions/testkit/sessionPullRequestOperations.test-support.js';
import { TRIAGE_SESSION_PULL_REQUEST_STATUS_RESOURCE_LOCAL_ID_V1 } from '../sessions/sessionPullRequestResourceId.js';
import { invokeTriageMountedUiAction } from './mountedActions.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { await act(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); }); });

it.each(['session', 'app'] as const)('restores the exact %s resource without ephemeral launch input', async kind => {
  const resource = { kind: 'issue' as const, url: kind === 'session'
    ? 'https://github.com/octo/repo/issues/19#comment-3'
    : 'https://forge.example/octo/repo/issues/19#comment-3' };
  const opened: string[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: `restored-${kind}`, mountNonce: 'resource-restore' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: context => renderSurface({ ...context, ...(kind === 'session'
        ? { surface: { ...context.surface, mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'resource-details' }, container: 'detailsTab', instanceKey: resource.url } } }
        : { subPath: `resource/${encodeURIComponent(JSON.stringify(resource))}` }) }),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { openExternalLink: ({ url }) => { opened.push(url); } },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open source' })); });
  expect(opened).toEqual([resource.url]);
});

it('settles an unavailable resource and offers its exact external URL', async () => {
  const url = 'https://forge.example/octo/repo/pull/17?tab=checks#comment-3';
  const opened: string[] = [];
  const locations: string[] = [];
  const resolutions: unknown[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'resource', mountNonce: 'resource-1' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface: renderSurface,
      surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'triage' }, container: 'appPage' }, target: { kind: 'app' } }), launchInput: { resource: { kind: 'pullRequest', url } },
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        executeAction: ({ action, input }) => {
          expect(action).toBe(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1);
          resolutions.push(input);
          return { kind: 'unavailable' };
        },
        replacePageLocation: ({ subPath }) => { locations.push(subPath); return subPath; },
        openExternalLink: ({ url }) => { opened.push(url); },
      },
    });
  });
  mounted.push(fixture);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open source' })); });
  expect(opened).toEqual([url]);
  expect(resolutions).toEqual([{ v: 1, resource: { kind: 'pullRequest', url } }]);
  expect(locations).toEqual([`resource/${encodeURIComponent(JSON.stringify({ kind: 'pullRequest', url }))}`]);
});

it('reads an open pull request again when its Session status changes, and only then', async () => {
  const { collections, control } = createTestkitCorpusCollections();
  const { configuredInstance, descriptor, getResult } = createTriageSourceV1Fixture();
  if (getResult.kind !== 'present') throw new Error('Expected a present fixture');
  const source = configuredInstance.instance.source;
  control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: configuredInstance,
  }));
  const resolveResource = createTriageResolveResourceActionHandler();
  const reobserve = createTriageReobserveEntryActionHandler();
  let title = 'Blocked by a conflict';
  let sourceReads = 0;
  // Only Account storage, hosted source contribution handles and source replies are supplied by the test.
  const sourceContext = { services: {
    storage: { account: { collection: () => collections.sourceInstances } },
    targetedContributions: { observeForSelf: () => ({
      readCurrent: async () => ({ contributions: [{ contributor: { pluginId: source.pluginId, contributionId: source.localId },
        descriptor, operations: { resolveResource: 'resolve', get: 'get' } }] }),
      dispose: () => {},
    }) },
    actions: { executeAdmittedTargetedOperation: async (operation: unknown) => {
      if (operation === 'resolve') return { kind: 'resolved', localRef: getResult.localRef, locator: getResult.locator };
      sourceReads += 1;
      return { ...getResult, snapshot: { ...getResult.snapshot, title } };
    } },
  } };
  const binding = createSessionPullRequestOperationsBinding();
  if (binding.nativeStatus.kind !== 'current') throw new Error('Expected native status');
  const native = binding.nativeStatus;
  let version = 0;
  let status: typeof native = native;
  const digest = () => `sha256:${String(version).repeat(64)}`;
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'resource-follows', mountNonce: 'resource-1' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface: renderSurface,
      surfaceContext: createSurfaceContextFixture({ target: { kind: 'session', sessionId: 'session-1' },
        mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'resource-details' }, container: 'detailsTab', instanceKey: getResult.locator.webUrl! } }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      launchInput: { resource: { kind: 'pullRequest', url: getResult.locator.webUrl! } },
      handlers: {
        readResource: () => ({ contentType: 'application/json', digest: digest(), bytes: new TextEncoder().encode(JSON.stringify({
          kind: 'ready', sessionId: 'session-1', pullRequests: [{ ...binding, nativeStatus: status }] })) }),
        watchResource: () => ({ digest: digest() }),
        executeAction: async ({ action, input }) => {
          const id = typeof action === 'string' ? action : action.localId;
          const context = { ...sourceContext, signal: new AbortController().signal } as unknown as TriageDataActionContext;
          if (id === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) return resolveResource(TriageResolveResourceActionInputV1Schema.parse(input), context);
          if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) return reobserve(TriageReobserveEntryInputV1Schema.parse(input), context);
          throw new Error(`Unexpected action: ${id}`);
        },
      },
    });
  });
  mounted.push(fixture);
  expect(document.body.textContent).toContain('Blocked by a conflict');
  const publish = async (next: typeof native) => {
    status = next;
    version += 1;
    await act(async () => { fixture.invalidateResource(TRIAGE_SESSION_PULL_REQUEST_STATUS_RESOURCE_LOCAL_ID_V1, digest()); });
  };
  const readsAtOpening = sourceReads;
  // The same facts, checked again, are not a change.
  await publish({ ...native, checkedAtMs: 200, value: { ...native.value, observedAtMs: 199 } });
  expect(sourceReads).toBe(readsAtOpening);

  title = 'Ready to merge';
  await publish({ ...native, checkedAtMs: 300, value: { ...native.value, observedAtMs: 299,
    branch: { head: 'topic', base: 'main', headRevision: 'b'.repeat(40) } } });
  expect(sourceReads).toBe(readsAtOpening + 1);
  expect(document.body.textContent).toContain('Ready to merge');
});

it('shows how to connect a repository and reads the PR after retry', async () => {
  const { collections, control } = createTestkitCorpusCollections();
  const { configuredInstance, descriptor, getResult } = createTriageSourceV1Fixture();
  if (getResult.kind !== 'present') throw new Error('Expected a present fixture');
  const source = configuredInstance.instance.source;
  const resource = { kind: 'pullRequest' as const, url: getResult.locator.webUrl! };
  const scope = createTriageEphemeralSharedScopeFixture();
  const resolveResource = createTriageResolveResourceActionHandler();
  const reobserve = createTriageReobserveEntryActionHandler();
  const resolveHandle = { handle: 'resolve' };
  const getHandle = { handle: 'get' };
  // Only Account storage, hosted source contribution handles and source replies are supplied by the test.
  const sourceContext = {
    services: {
      storage: { account: { collection: () => collections.sourceInstances } },
      targetedContributions: { observeForSelf: () => ({
        readCurrent: async () => ({ contributions: [{
          contributor: { pluginId: source.pluginId, contributionId: source.localId },
          descriptor, operations: { resolveResource: resolveHandle, get: getHandle },
        }] }),
        dispose: () => {},
      }) },
      actions: { executeAdmittedTargetedOperation: async (operation: unknown) => {
        if (operation === resolveHandle) return {
          kind: 'resolved', localRef: getResult.localRef, locator: getResult.locator,
        };
        if (operation === getHandle) return getResult;
        throw new Error('Unexpected source operation');
      } },
    },
  };
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'resource-disconnected', mountNonce: 'resource-1' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: renderSurface,
      surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'triage' }, container: 'appPage' }, target: { kind: 'app' } }),
      launchInput: { resource },
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ephemeralSharedScope: scope }),
      handlers: {
        replacePageLocation: ({ subPath }) => subPath,
        executeAction: async ({ action, input }) => {
          const id = typeof action === 'string' ? action : action.localId;
          const signal = new AbortController().signal;
          const context = { ...sourceContext, signal } as unknown as TriageDataActionContext;
          if (id === TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1) {
            return resolveResource(TriageResolveResourceActionInputV1Schema.parse(input), context);
          }
          if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
            return reobserve(TriageReobserveEntryInputV1Schema.parse(input), context);
          }
          if (id === TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1) {
            const mountedInput = TriageMountedUiInputV1Schema.parse(input);
            return invokeTriageMountedUiAction(scope, mountedInput.mountId, mountedInput.operation, signal);
          }
          throw new Error(`Unexpected action: ${id}`);
        },
      },
    });
  });
  mounted.push(fixture);
  const retry = await fixture.getByRole('button', { name: 'Retry' });
  await expect(fixture.getByRole('button', { name: 'Open source' })).resolves.toBeDefined();
  expect(document.body.textContent).toContain('Connect the repository in PRs & Issues');

  control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: configuredInstance,
  }));
  await act(async () => { await fixture.press(retry); });
  expect(document.body.textContent).toContain(getResult.snapshot.title);
  expect(document.body.textContent).not.toContain('Connect the repository in PRs & Issues');
});

it('shows the resource resolver refusal code and request ID beside recovery controls', async () => {
  const url = 'https://forge.example/octo/repo/pull/17';
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'resource-refused', mountNonce: 'resource-1' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: renderSurface,
      surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: { pluginId: 'happier.triage', localId: 'triage' }, container: 'appPage' }, target: { kind: 'app' } }),
      launchInput: { resource: { kind: 'pullRequest', url } },
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: {
        replacePageLocation: ({ subPath }) => subPath,
        executeAction: () => {
          throw new PluginError({ code: 'provider_read_refused', retryable: true, details: { requestId: 'resource-read-51' } });
        },
      },
    });
  });
  mounted.push(fixture);
  await expect(fixture.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
  await expect(fixture.getByRole('button', { name: 'Open source' })).resolves.toBeDefined();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain('provider_read_refused');
  expect(document.body.textContent).toContain('resource-read-51');
});
