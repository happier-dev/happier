import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';

import { useSessionViewExternalControlFooter } from './useSessionViewExternalControlFooter';

type Params = Parameters<typeof useSessionViewExternalControlFooter>[0];

afterEach(standardCleanup);

describe('useSessionViewExternalControlFooter', () => {
    it.each([
        ['begun outside Happier', {}, true],
        ['Happier itself ran', { startedBy: 'daemon' as const }, false],
    ])('reads from the owner’s details whether a conversation %s has to be taken over', async (_origin, started, offered) => {
        const ownerMetadataView = {
            path: '/repo', host: 'laptop', machineId: 'laptop-1', flavor: 'claude', claudeSessionId: 'remote-1', ...started,
            directSessionV1: {
                v: 1 as const, providerId: 'claude', machineId: 'laptop-1', remoteSessionId: 'remote-1', linkedAtMs: 1,
                source: { kind: 'claudeConfig' as const, configDir: null, projectId: null },
            },
        };
        const link = readExternalSessionLink(ownerMetadataView);
        expect(link).not.toBeNull();
        // The part of the details a Session shares holds neither the link nor who started it.
        const session = createSessionFixture({ id: 'linked', active: false, metadataLayoutVersion: 1,
            metadata: { path: '', host: '' }, ownerMetadataView });
        const params: Params = {
            sessionId: 'linked', session, hasWriteAccess: true, readContinuationDraftText: () => '',
            externalSessionRuntime: { externalSessionLink: link, sessionServerId: 'server-1', refreshStatus: vi.fn(),
                status: { machineOnline: true, runnerActive: false, activity: 'idle', canTakeOverDirect: false, canTakeOverPersist: true },
            } as unknown as Params['externalSessionRuntime'],
            externalSessionRuntimePresentation: null,
            externalSessionIdentityPresentation: { agentLabel: 'Claude', machineLabel: 'laptop' } as Params['externalSessionIdentityPresentation'],
            materializeNeeded: false, importPublished: false, externalSessionOperationPresentation: null,
            externalSessionOperationShell: { running: false, blocksNewOperation: false } as Params['externalSessionOperationShell'],
            externalSessionTakeover: { takeoverInFlight: null, takeoverPreflightInFlight: false, requestTakeoverPreflight: vi.fn(async () => true) },
            isHiddenSystemSessionSession: false, sessionRouteServerId: 'server-1', machineId: 'laptop-1',
            sessionAccountLifetime: null, executionRunsEnabled: false, router: { push: vi.fn() } as unknown as Params['router'],
        };
        const hook = await renderHook(() => useSessionViewExternalControlFooter(params));
        expect(hook.getCurrent()?.onRequestTakeoverPreflight !== undefined).toBe(offered);
        await hook.unmount();
    });
});
