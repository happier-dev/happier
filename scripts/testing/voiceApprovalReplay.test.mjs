import assert from 'node:assert/strict';
import test from 'node:test';
import { replayVoiceApproval } from '../../packages/tests/src/testkit/voice/voiceApprovalReplay.mjs';

const homeOrigin = 'https://home.example';
const approvalKind = 'approval_request.v1';
const artifactId = 'approval-created-in-this-turn';

test('a spoken Action can be reviewed while its receipt is still pending', async () => {
    let observeResponse;
    let preference = 1000;
    const receipt = { ok: true, kind: 'approval_request_created', artifactId, actionId: 'settings.set' };
    const pending = Promise.withResolvers();
    const reply = (origin, body, response) => ({
        url: () => origin + '/v1/artifacts',
        ok: () => true,
        request: () => ({ method: () => 'POST', postDataJSON: () => body }),
        json: async () => response,
    });
    const output = await replayVoiceApproval({
        page: {
            waitForResponse(predicate) {
                const found = Promise.withResolvers();
                observeResponse = async response => {
                    if (await predicate(response)) found.resolve(response);
                };
                return found.promise;
            },
        },
        homeOrigin,
        approvalKind,
        async startTurn() {
            if (!observeResponse) return;
            await observeResponse(reply('https://other.example', { id: 'foreign', kind: approvalKind },
                { id: 'foreign', created: true }));
            await observeResponse(reply(homeOrigin, { id: 'old', kind: approvalKind }, { id: 'old', created: false }));
            await observeResponse(reply(homeOrigin, { id: artifactId, kind: approvalKind }, { id: artifactId, created: true }));
        },
        async review(id) {
            assert.equal(id, artifactId);
            assert.equal(preference, 1000);
            preference = 1100;
            pending.resolve(receipt);
        },
        async readReceipt() {
            assert.equal(preference, 1100, 'the Voice receipt cannot arrive before the mounted decision');
            return pending.promise;
        },
    });
    assert.equal(output, receipt);
});

test('matches an opaque Home create to the typed spoken receipt before mounted review', async () => {
    const receipt = { ok: true, kind: 'approval_request_created', artifactId, actionId: 'settings.set' };
    const emitted = Promise.withResolvers();
    const created = Promise.withResolvers();
    let accepts;
    const reply = (origin, id, firstWrite = true) => ({
        url: () => origin + '/v1/artifacts',
        ok: () => true,
        request: () => ({ method: () => 'POST', postDataJSON: () => ({ id }) }),
        json: async () => ({ id, created: firstWrite }),
    });
    const output = await replayVoiceApproval({
        page: { waitForResponse(predicate) { accepts = predicate; return created.promise; } },
        homeOrigin,
        approvalKind,
        receiptBeforeReview: true,
        async startTurn() {
            emitted.resolve(receipt);
            assert.equal(await accepts(reply('https://other.example', artifactId)), false);
            assert.equal(await accepts(reply(homeOrigin, 'unrelated-created-artifact')), false);
            assert.equal(await accepts(reply(homeOrigin, artifactId, false)), false);
            const exact = reply(homeOrigin, artifactId);
            assert.equal(await accepts(exact), true, 'the typed Ask identifies the exact opaque write');
            created.resolve(exact);
        },
        async readReceipt() { return emitted.promise; },
        async review(id) { assert.equal(id, artifactId); },
    });
    assert.equal(output, receipt);
});
