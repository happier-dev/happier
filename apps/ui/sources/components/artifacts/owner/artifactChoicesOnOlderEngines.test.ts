import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectArtifactDestination } from './ArtifactCopyDestinationSheet';

const withResolvers = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');

afterEach(() => {
    if (withResolvers) Object.defineProperty(Promise, 'withResolvers', withResolvers);
    vi.restoreAllMocks();
});

// The phone App's Promise and older browsers have no Promise.withResolvers.
it('asks where an Artifact goes on an engine without Promise.withResolvers', async () => {
    Reflect.deleteProperty(Promise, 'withResolvers');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('destination');
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
    };
    const answer = selectArtifactDestination({ lifetime, purpose: 'copy', isCurrent: () => true });
    expect(show).toHaveBeenCalledOnce();
    show.mock.calls[0]![0].onRequestClose?.();
    await expect(answer).resolves.toEqual({ kind: 'cancelled' });
});
