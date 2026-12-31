// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface, usePluginHostApi, usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { PluginUiAccountCollectionForDefinition, PluginUiDataClient } from '@happier-dev/plugin-sdk/ui';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/storage';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
} from '@happier-dev/triage-protocol/v1';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { REVIEW_DESCRIPTOR_V1 } from '../../reviews/contribution.js';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1 } from '../../reviews/source.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../internalTasks/configuration.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { subscribeToTriageConfiguredSources } from '../window/mountedWindow.js';
import { useTriageListWindow } from '../window/useTriageListWindow.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { useTriageConfiguredSources, type TriageMountedConfiguredSourcesV1 } from './useTriageConfiguredSources.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  await act(async () => {
    for (const fixture of mounted.splice(0)) await fixture.dispose();
  });
});

function createCountingDataClient() {
  const { collections } = createTestkitCorpusCollections();
  const accountKv = createTestkitAccountKv();
  let sourceInstancesQueries = 0;
  const watchListeners: Array<() => void> = [];

  const wrappedSourceInstances = {
    ...collections.sourceInstances,
    query: async (...args: Parameters<typeof collections.sourceInstances.query>) => {
      sourceInstancesQueries += 1;
      return await collections.sourceInstances.query(...args);
    },
  };

  const dataClient: PluginUiDataClient = {
    collection<TDefinition extends PluginAccountCollectionDefinition>(definition: TDefinition) {
      const collection = definition.id === 'source-instances' ? wrappedSourceInstances
        : definition.id === 'session-links' ? collections.sessionLinks
        : definition.id === 'user-marks' ? collections.userMarks : null;
      if (collection === null) throw new Error(`Unexpected collection ${definition.id}`);
      return collection as unknown as PluginUiAccountCollectionForDefinition<TDefinition>;
    },
    watchAccountData: async (selection, onChange) => {
      const listener = () => onChange({ kind: 'collection', collectionId: 'source-instances' } as never);
      if (selection.kind === 'collection' && selection.collectionId === 'source-instances') {
        watchListeners.push(listener);
      }
      return {
        dispose() {
          const index = watchListeners.indexOf(listener);
          if (index >= 0) watchListeners.splice(index, 1);
        },
      };
    },
    accountKv: accountKv.kv,
    openCollectionQuery: async () => { throw new Error('unexpected'); },
  };

  return {
    dataClient,
    getQueryCount: () => sourceInstancesQueries,
    emitSourceInstancesChange: () => {
      for (const listener of [...watchListeners]) listener();
    },
  };
}

describe('useTriageConfiguredSources query economy', () => {
  it('waits for Account requester admission before reading configured sources', async () => {
    const { dataClient, getQueryCount } = createCountingDataClient();
    let latest!: TriageMountedConfiguredSourcesV1;
    const Probe = defineUiSurface(() => {
      latest = useTriageConfiguredSources();
      return null;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-readiness', mountNonce: 'configured-sources-readiness-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => React.cloneElement(
          Probe({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
          { dataClient },
        ),
        surfaceContext: createSurfaceContextFixture({ requesterExecutionReady: false }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    expect(latest.loaded).toBe(false);
    expect(latest.unavailableReason).toBeNull();
    expect(getQueryCount()).toBe(0);

    await act(async () => {
      await fixture.updateSurface(createSurfaceContextFixture({ requesterExecutionReady: true }));
      await Promise.resolve();
    });
    expect(latest.loaded).toBe(true);
    expect(getQueryCount()).toBe(1);
  });

  it('does not publish an unavailable reason while Account data access is still being prepared', async () => {
    let latest!: TriageMountedConfiguredSourcesV1;
    const Probe = defineUiSurface(() => {
      latest = useTriageConfiguredSources();
      return null;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-unavailable', mountNonce: 'configured-sources-unavailable-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => Probe({ ...context, activity: { active: true } }),
        surfaceContext: createSurfaceContextFixture({ requesterExecutionReady: false }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    expect(latest.loaded).toBe(false);
    expect(latest.unavailableReason).toBeNull();
  });

  it('shows the unavailable reason when the requester is ready but the Account data client is absent', async () => {
    let latest!: TriageMountedConfiguredSourcesV1;
    const Probe = defineUiSurface(() => {
      latest = useTriageConfiguredSources();
      return null;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-null-client', mountNonce: 'configured-sources-null-client-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => Probe({ ...context, activity: { active: true } }),
        surfaceContext: createSurfaceContextFixture({ requesterExecutionReady: true }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    expect(latest.loaded).toBe(false);
    expect(latest.unavailableReason).toContain('cannot reach');
  });

  it('does not re-query source-instances when targetedContributions account-data sources change after the initial read', async () => {
    const { dataClient, getQueryCount } = createCountingDataClient();
    let latest!: TriageMountedConfiguredSourcesV1;

    const Probe = defineUiSurface(() => {
      latest = useTriageConfiguredSources();
      return null;
    });

    const sharedScope = createTriageEphemeralSharedScopeFixture();
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-contrib', mountNonce: 'configured-sources-contrib-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => React.cloneElement(
          Probe({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
          { dataClient },
        ),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: sharedScope }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    expect(latest.loaded).toBe(true);
    expect(getQueryCount()).toBe(1);

    await act(async () => {
      await fixture.updateSurface(createSurfaceContextFixture({
        targetedContributions: {
          points: [{
            pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
            protocols: [{
              protocol: {
                id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
                version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
              },
              contributions: [{
                contributor: { pluginId: 'happier.triage', contributionId: 'reviews', version: '0.0.0' },
                descriptor: REVIEW_DESCRIPTOR_V1,
                operations: {},
              }],
            }],
          }],
        } as never,
      }));
      await Promise.resolve();
    });

    expect(getQueryCount()).toBe(1);
    expect(latest.sources.some(source => source.sourceInstanceId === REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId)).toBe(true);
  });

  it('names the built-in tasks source in the reader’s language', async () => {
    const { dataClient } = createCountingDataClient();
    let latest!: TriageMountedConfiguredSourcesV1;
    const Probe = defineUiSurface(() => {
      latest = useTriageConfiguredSources();
      return null;
    });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-locale', mountNonce: 'configured-sources-locale-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => React.cloneElement(
          Probe({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
          { dataClient },
        ),
        surfaceContext: createSurfaceContextFixture({ locale: 'de', translations: { 'plugins.triage.source.tasks': 'Happier-Aufgaben' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    const tasks = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance.sourceInstanceId;
    expect(latest.sources.find(source => source.sourceInstanceId === tasks)?.displayLabel).toBe('Happier-Aufgaben');
  });

  it('shares a single live-watched source-instances read through mountedWindow across remounts and refreshes on watch invalidation', async () => {
    const { dataClient, getQueryCount, emitSourceInstancesChange } = createCountingDataClient();
    let latest!: TriageMountedConfiguredSourcesV1;
    let remountChild!: () => void;

    function ConfiguredSourcesReader() {
      useTriageListWindow();
      const hostApi = usePluginHostApi();
      const sharedScope = usePluginUiEphemeralSharedScope();
      const subscribeToReads = React.useCallback(
        (listener: Parameters<typeof subscribeToTriageConfiguredSources>[2]) =>
          subscribeToTriageConfiguredSources(hostApi, sharedScope, listener),
        [hostApi, sharedScope],
      );
      latest = useTriageConfiguredSources(subscribeToReads);
      return null;
    }

    const Probe = defineUiSurface(() => {
      useTriageListWindow();
      const [childKey, setChildKey] = React.useState(0);
      remountChild = () => setChildKey(k => k + 1);
      return <ConfiguredSourcesReader key={childKey} />;
    });

    const sharedScope = createTriageEphemeralSharedScopeFixture();
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'configured-sources-shared', mountNonce: 'configured-sources-shared-1' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: (context) => React.cloneElement(
          Probe({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
          { dataClient },
        ),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: sharedScope }),
      });
    });
    mounted.push(fixture);
    await act(async () => { await Promise.resolve(); });

    expect(latest.loaded).toBe(true);
    expect(getQueryCount()).toBe(1);

    // Remounting the configured-sources consumer while mountedWindow's watch stays live must reuse its read.
    await act(async () => {
      remountChild();
      await Promise.resolve();
    });
    expect(latest.loaded).toBe(true);
    expect(getQueryCount()).toBe(1);

    // A durable source-instances change event must trigger a fresh read (count -> 2).
    await act(async () => {
      emitSourceInstancesChange();
      await Promise.resolve();
    });
    expect(getQueryCount()).toBe(2);
  });
});
