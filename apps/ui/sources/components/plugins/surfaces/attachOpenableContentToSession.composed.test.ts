import { expect, it, vi } from 'vitest';
import { PluginUiHostApiRequestEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui';

import { createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

it('leaves the mounted bytes untouched when the requester declines copying to a colleague’s computer', async ({ onTestFinished }) => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const accountId = 'word-requester';
    const serverId = await homes.addHome({ name: 'Word Home', serverUrl: 'https://word-handover.test', accountId, currentAccount: true });
    const scope = { serverId, accountId };
    const session = createSessionFixture({ serverId, active: true, metadata: { ...createSessionFixture().metadata!, name: 'Proof review', host: 'Colleague Workstation' } });
    const machineId = session.metadata!.machineId!;
    homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found',
        machine: createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: 'colleague' }),
    }] } });
    const ref = { kind: 'artifact', handle: '53b1264b-3906-4d82-b688-be6067b07c7c' } as const;
    const binding = { ref, stat: async () => ({ status: 'cancelled' } as const),
        read: vi.fn(async () => ({ status: 'cancelled' } as const)) };
    const confirmCopy = vi.fn(async () => false);
    const mounted = { binding, scope, confirmCopy };
    const { createAttachOpenableContentToSessionHandler } = await import('./attachOpenableContentToSession');
    const attach = createAttachOpenableContentToSessionHandler(mounted);
    const request = PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: 'send-word', method: 'attachOpenableContentToSession',
        surface: { pluginId: 'happier.document-previews', contributionId: 'office-docx-kept', surfaceId: 'word-letter',
            placement: 'appSurface', platform: 'web', channel: 'internal' },
        payload: { ref, sessionId: session.id, name: 'Letter.docx', sha256: 'a'.repeat(64), expectedRevision: 'artifact:2:sha' } });

    // Only the colleague's computer is there: the person chooses the Session it works in.
    const { sessionId: _chosen, ...unchosen } = request.payload as Record<string, unknown>;
    expect(await attach({ ...request, payload: unchosen as typeof request.payload })).toEqual({ status: 'chooseSession' });
    expect(confirmCopy).not.toHaveBeenCalled();
    expect(await attach(request)).toEqual({ status: 'cancelled' });
    expect(confirmCopy).toHaveBeenCalledWith(expect.objectContaining({
        machineId, sessionId: session.id, sessionTitle: 'Proof review', computerName: 'Colleague Workstation',
    }), undefined);
    expect(binding.read).not.toHaveBeenCalled();
});
