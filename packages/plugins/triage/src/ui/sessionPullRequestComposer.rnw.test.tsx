// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { SessionPullRequestStatusResourceResultV1Schema } from '@happier-dev/triage-protocol/v1';

import { createSessionPullRequestOperationsBinding } from '../sessions/testkit/sessionPullRequestOperations.test-support.js';
import { TriageSessionPullRequestComposer } from './sessionPullRequestComposer.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Session PR Composer', () => {
    it('shows known terminal links when the provider status is unavailable', async () => {
        const original = createSessionPullRequestOperationsBinding();
        const value = SessionPullRequestStatusResourceResultV1Schema.parse({
            kind: 'ready', sessionId: 'session-1',
            pullRequests: (['merged', 'closed', 'open'] as const).map((state, index) => {
                const number = 7 + index;
                return { ...original, bindingId: `binding-${number}`,
                    link: { ...original.link, number, url: `https://github.com/acme/widgets/pull/${number}`, state },
                    nativeStatus: { kind: 'unavailable', failure: { class: 'transient', code: 'offline' } } };
            }),
        });
        const digest = `sha256:${'a'.repeat(64)}`;
        let fixture!: Awaited<ReturnType<typeof createPluginUiTestkit>>;
        await act(async () => { fixture = await createPluginUiTestkit({
            identity: { instanceId: 'pr-composer-status', mountNonce: 'pr-composer-status-mount' },
            authorPlugin: { id: 'happier.triage', version: '0.0.0' },
            surfaceContext: createSurfaceContextFixture(),
            adapter: createPluginUiRnwSemanticSurfaceAdapter(),
            surface: defineUiSurface(() => <TriageSessionPullRequestComposer
                launchInput={{ v: 1, role: 'region', regionLocalId: 'session-pull-request-status',
                    composer: { kind: 'session', sessionId: 'session-1' } }}
                renderDetails={() => null}
            />),
            handlers: {
                readResource: () => ({ digest, contentType: 'application/json',
                    bytes: new TextEncoder().encode(JSON.stringify(value)) }),
                watchResource: () => ({ digest }),
            },
        }); });
        try {
            expect(await fixture.getByText('PR #9 · Status unavailable')).toBeDefined();
            expect(await fixture.getByText('PR #7 · Merged')).toBeDefined();
            expect(await fixture.getByText('PR #8 · Closed')).toBeDefined();
        } finally {
            await act(async () => { await fixture.dispose(); });
        }
    });
});
