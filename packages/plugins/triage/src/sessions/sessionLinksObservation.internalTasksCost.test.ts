import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { TriageDataActionContext } from '../actions/dataContext.js';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { createInternalTaskSourceContributionV1 } from '../internalTasks/contribution.js';
import { observeTriageSourceSessionLinks } from './sessionLinksObservation.js';
import { INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';

describe('observeTriageSourceSessionLinks internal-task observation cost contract', () => {
    it('makes 0 observeAdmittedTargetedOperation calls and emits 0 spurious invalidations for the built-in internal task source', async () => {
        const fixture = createTestkitCorpusCollections();
        const storageAccount = {
            collection(definition: Readonly<{ id: string }>) {
                if (definition.id === 'source-instances') return fixture.watchableCollections.sourceInstances;
                if (definition.id === 'session-links') return fixture.watchableCollections.sessionLinks;
                if (definition.id === 'user-marks') return fixture.watchableCollections.userMarks;
                throw new Error(`Unexpected collection: ${definition.id}`);
            },
        };
        const internalSource = createInternalTaskSourceContributionV1();
        const observeAdmittedTargetedOperation = vi.fn(async () => {
            throw new PluginError({ code: 'plugin_action_handler_unavailable', message: 'not activated' });
        });
        const invalidate = vi.fn();

        const controller = new AbortController();
        const context = {
            signal: controller.signal,
            invokedAtMs: 1_760_000_000_000,
            services: {
                storage: { account: storageAccount },
                actions: {
                    execute: vi.fn(),
                    observe: vi.fn(),
                    executeAdmittedTargetedOperation: vi.fn(),
                    observeAdmittedTargetedOperation,
                },
                targetedContributions: {
                    observeForSelf: vi.fn(() => ({
                        readCurrent: vi.fn(async () => ({
                            contributions: [{
                                contributor: {
                                    pluginId: INTERNAL_TASK_SOURCE_V1.pluginId,
                                    contributionId: INTERNAL_TASK_SOURCE_V1.localId,
                                },
                                descriptor: internalSource.descriptor,
                                operations: internalSource.operations,
                                surfaces: internalSource.surfaces,
                            }],
                        })),
                        dispose() {},
                    })),
                },
            },
        } as unknown as TriageDataActionContext;

        const handle = await observeTriageSourceSessionLinks({ v: 1, sessionId: 'session-123' }, invalidate, context);
        try {
            expect(observeAdmittedTargetedOperation).toHaveBeenCalledTimes(0);
            expect(invalidate).toHaveBeenCalledTimes(0);
        } finally {
            await handle.dispose();
        }
    });
});
