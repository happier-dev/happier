import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/domains/accessEndpoints/classify', () => ({
    classifyAccessEndpointHostedHttpsCompatibility: vi.fn(),
}));
vi.mock('@/sync/domains/server/activeServerSwitch', () => ({
    isSameServerUrl: vi.fn(),
    normalizeServerUrl: (value: string) => value,
}));
vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: vi.fn(),
}));
vi.mock('@/sync/domains/server/serverProfiles', () => ({
    HAPPIER_CLOUD_SERVER_URL: 'https://api.happier.dev',
    getOrCreateHappierCloudServerProfile: vi.fn(),
    listServerProfiles: vi.fn(() => []),
}));
vi.mock('@/sync/domains/server/setup/setupSurfacePolicy', () => ({
    resolveSetupSurfacePolicy: vi.fn(() => ({ relay: { allowHappierCloud: true } })),
}));

import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveSetupSurfacePolicy } from '@/sync/domains/server/setup/setupSurfacePolicy';
import { buildDefaultRelaySelection, resolveTrueLocalRelayRuntimeBindUrl } from './relaySelectionHelpers';

describe('resolveTrueLocalRelayRuntimeBindUrl', () => {
    it('accepts every valid IPv4 loopback bind address', () => {
        expect(resolveTrueLocalRelayRuntimeBindUrl({
            activeServerUrl: 'https://relay.example.test',
            activeLocalRelayUrl: 'http://127.0.0.2:3005',
        })).toBe('http://127.0.0.2:3005');
    });
});

it.each([
    { ownHomeAvailable: true, choiceId: 'thisComputer' },
    { ownHomeAvailable: false, choiceId: 'customUrl' },
])('without Happier Cloud preselects $choiceId when a Home of one\'s own is possible: $ownHomeAvailable', ({ ownHomeAvailable, choiceId }) => {
    vi.mocked(getActiveServerSnapshot).mockReturnValue({ serverId: '', serverUrl: '', generation: 0 } as ReturnType<typeof getActiveServerSnapshot>);
    const policy = vi.mocked(resolveSetupSurfacePolicy);
    policy.mockReturnValue({ relay: { allowHappierCloud: false } } as ReturnType<typeof resolveSetupSurfacePolicy>);
    expect(buildDefaultRelaySelection({ preselectCurrentHome: false, ownHomeAvailable })).toMatchObject({ choiceId });
});
