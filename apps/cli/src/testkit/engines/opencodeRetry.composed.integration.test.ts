import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';

it.each([
    { waitMs: 45_000, stop: false },
    { waitMs: 120_000, stop: false },
    { waitMs: 600_000, stop: false },
    { waitMs: 600_000, stop: true },
])('keeps the first OpenCode retry visible and the next input queued during a $waitMs ms wait (Stop: $stop)', ({ waitMs, stop }) =>
    withOpenCodeEngine(async engine => {
        const home = await createProtectedFirstInputHomeHarness();
        try {
            const fixture = await home.createSession('First message', {
                enqueueViaAccountHttp: true,
                metadata: { path: engine.cwd, flavor: 'opencode' },
            });
            try {
                const conversation = await openSession(engine, null, undefined, undefined, fixture);
                try {
                    const { vendor } = engine;
                    const promptTexts = () => vendor.prompts.map(prompt => prompt.text);
                    const waitOptions = { timeout: 5_000 };
                    await vi.waitFor(() => expect(promptTexts()).toEqual(['First message']), waitOptions);
                    const readTurns = async () => (await fixture.client.readSessionTurnsProjection())?.turns ?? [];
                    const firstTurn = await vi.waitFor(async () => {
                        const turn = (await readTurns()).at(-1);
                        expect(turn).toMatchObject({ status: 'in_progress' });
                        return turn!.turnId;
                    }, waitOptions);
                    const nextRetryAtMs = Date.now() + waitMs;
                    await vendor.replay!([{
                        type: 'session.status',
                        properties: { sessionID: vendor.prompts[0]!.conversation,
                            status: { type: 'retry', attempt: 1, message: 'Service Unavailable', next: nextRetryAtMs } },
                    }]);
                    const readSharedProgress = async () => {
                        const { data } = await axios.get<{ session: { metadata: string } }>(
                            `https://first-input.example.test/v2/sessions/${fixture.sessionId}`);
                        return StoredSessionSharedMetadataV1Schema.parse(JSON.parse(data.session.metadata)).sessionTurnProgressV1;
                    };
                    const expectedRetry = { turnId: firstTurn, phase: 'retrying', attempt: 1, reason: 'unknown' };
                    await vi.waitFor(async () => expect(await readSharedProgress()).toMatchObject(expectedRetry), waitOptions);
                    expect(await readSharedProgress()).toMatchObject({ nextRetryAtMs });
                    const nextInput = await fixture.enqueueOwnerInput('Next message');
                    expect((await fixture.readPending()).filter(row => row.localId === nextInput)).toMatchObject([{ status: 'queued' }]);
                    expect(promptTexts()).toEqual(['First message']);
                    expect(await readSharedProgress()).toEqual({ ...expectedRetry, nextRetryAtMs });

                    if (stop) {
                        await fixture.stopAndSendOwnerInput(nextInput);
                    } else {
                        await vendor.say('Answer after retry');
                        await vendor.finishTurn();
                    }
                    await vi.waitFor(() => expect(promptTexts()).toEqual(['First message', 'Next message']), waitOptions);
                    await vendor.say('Answer to next message');
                    await vendor.finishTurn();
                    await vi.waitFor(async () => {
                        expect((await readTurns()).map(turn => turn.status)).toEqual([stop ? 'cancelled' : 'completed', 'completed']);
                        expect(await readSharedProgress()).toBeUndefined();
                        expect((await fixture.readTranscript()).filter(row => row.localId === nextInput)).toMatchObject([
                            { deliveryResolution: { kind: 'provider_accepted' } },
                        ]);
                    }, waitOptions);
                    expect(vendor.stops).toBe(stop ? 1 : 0);
                    expect(promptTexts()).toEqual(['First message', 'Next message']);
                } finally {
                    await conversation.dispose();
                }
            } finally {
                await fixture.close();
            }
        } finally {
            await home.close();
        }
    }), 60_000);
