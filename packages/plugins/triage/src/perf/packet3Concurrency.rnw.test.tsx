// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { PluginUiAccountCollectionForDefinition, PluginUiDataClient } from '@happier-dev/plugin-sdk/ui';
import type { PluginAccountCollectionDefinition } from '@happier-dev/plugin-sdk/storage';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { TRIAGE_SESSION_LINKS_RESOURCE_RUNTIME } from '../sessions/sessionLinksResource.js';
import { TRIAGE_SESSION_PULL_REQUEST_STATUS_RESOURCE_RUNTIME } from '../sessions/sessionPullRequestResource.js';
import { createTestkitAccountKv } from '../settings/testkit/accountKv.test-support.js';
import { useTriageConfiguredSources } from '../ui/configuration/useTriageConfiguredSources.js';
import { useTriageSavedViews } from '../ui/views/useTriageSavedViews.js';
import { createTriageEphemeralSharedScopeFixture } from '../ui/window/ephemeralSharedScope.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
    await act(async () => {
        for (const fixture of mounted.splice(0)) await fixture.dispose();
    });
});

describe('Packet 3 concurrency cost contracts', () => {
    it('overlaps relation watch and metadata observeAction in sessionPullRequestResource.observe', async () => {
        const watchGate = Promise.withResolvers<{ dispose(): void }>();
        let watchSettled = false;
        let observeActionStartedBeforeWatchSettled = false;

        const controller = new AbortController();
        const run = TRIAGE_SESSION_PULL_REQUEST_STATUS_RESOURCE_RUNTIME.observe!(
            () => {},
            {
                context: { kind: 'session', sessionId: 'session-1' },
                signal: controller.signal,
                resources: {
                    watch: async () => {
                        const handle = await watchGate.promise;
                        watchSettled = true;
                        return handle;
                    },
                    read: async () => { throw new Error('unexpected read'); },
                },
                observeAction: async () => {
                    observeActionStartedBeforeWatchSettled = !watchSettled;
                    return { dispose() {} };
                },
            } as never,
        );

        await new Promise((resolve) => setTimeout(resolve, 20));
        watchGate.resolve({ dispose() {} });
        const handle = await run;
        await handle.dispose();

        expect(observeActionStartedBeforeWatchSettled).toBe(true);
    });

    it('starts initial reads in parallel with watchAccountData in useTriageConfiguredSources and useTriageSavedViews', async () => {
        const { collections } = createTestkitCorpusCollections();
        const accountKv = createTestkitAccountKv();
        const watchGate = Promise.withResolvers<{ dispose(): void }>();
        let watchSettled = false;
        let sourcesReadBeforeWatchSettled = false;
        let viewsReadBeforeWatchSettled = false;

        const wrappedSourceInstances = {
            ...collections.sourceInstances,
            query: async (...args: Parameters<typeof collections.sourceInstances.query>) => {
                sourcesReadBeforeWatchSettled = !watchSettled;
                return await collections.sourceInstances.query(...args);
            },
        };
        const wrappedAccountKv = {
            ...accountKv.kv,
            get: async (...args: Parameters<typeof accountKv.kv.get>) => {
                viewsReadBeforeWatchSettled = !watchSettled;
                return await accountKv.kv.get(...args);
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
            watchAccountData: async () => {
                const handle = await watchGate.promise;
                watchSettled = true;
                return handle;
            },
            accountKv: wrappedAccountKv,
            openCollectionQuery: async () => { throw new Error('unexpected'); },
        };

        const Probe = defineUiSurface(() => {
            useTriageConfiguredSources();
            useTriageSavedViews();
            return null;
        });

        let fixture!: PluginUiTestkit;
        await act(async () => {
            fixture = await createPluginUiTestkit({
                identity: { instanceId: 'account-hooks-overlap', mountNonce: 'account-hooks-overlap-1' },
                authorPlugin: { id: 'happier.triage', version: '0.0.0' },
                surface: (context) => React.cloneElement(
                    Probe({ ...context, activity: { active: true } }) as unknown as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
                    { dataClient },
                ),
                surfaceContext: createSurfaceContextFixture(),
                adapter: createPluginUiRnwSemanticSurfaceAdapter({
                    ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(),
                }),
            });
        });
        mounted.push(fixture);

        await new Promise((resolve) => setTimeout(resolve, 20));
        watchGate.resolve({ dispose() {} });
        await act(async () => { await Promise.resolve(); });

        expect(sourcesReadBeforeWatchSettled).toBe(true);
        expect(viewsReadBeforeWatchSettled).toBe(true);
    });
});
