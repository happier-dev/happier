import { z } from 'zod';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_SUBAGENTS_LIST_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { createSessionSubagentActivityReads } from './readSessionSubagentActivity';

describe('readSessionSubagentActivity', () => {
    afterEach(() => vi.restoreAllMocks());

    it('opens the retained rows under the launch’s explicit native child thread', async () => {
        const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
        const sidechainId = 'acp-retained-child-thread';
        const marker = '# Isolated README heading';
        const session = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'plain' });
        function row(seq: number, body: unknown, thread: string | null) {
            return { id: `row-${seq}`, seq, sidechainId: thread, localId: `local-${seq}`, createdAt: seq,
                updatedAt: seq, content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'kilo', data: body } } } };
        }
        const launch = row(1, { type: 'tool-call', id: 'tool-row', callId: 'native-tool-call',
            name: 'SubAgent', input: { sidechainId } }, null);
        const answer = row(2, { type: 'message', message: marker, sidechainId }, sidechainId);
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === '/v1/account/encryption/currentness') {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
            }
            if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
            if (pathname === `/v1/sessions/${sessionId}/messages`) {
                const scope = searchParams.get('scope');
                if (scope === 'main') return { status: 200, data: { messages: [launch], hasMore: false } };
                if (scope === 'sidechain' && searchParams.get('sidechainId') === sidechainId) {
                    return { status: 200, data: { messages: [answer], hasMore: false } };
                }
            }
            throw new Error(`Unexpected Home read ${url}`);
        });

        const reads = createSessionSubagentActivityReads({
            credentials: { token: 'fixture-account', encryption: null },
            withHome: run => runWithServerHttpBaseUrl('https://home.test', run),
            isSameActionHomeId: () => true,
            readServerFeaturesSnapshot: async () => undefined,
            readTransportSessionOwnerMetadata: () => null,
            resolveServerRequestHeaders: () => ({ authorization: 'Bearer fixture-account' }),
        });
        const context = { surface: 'cli' as const };
        const list = getActionSpec(SESSION_SUBAGENTS_LIST_ACTION_ID).outputSchema!.parse(
            await reads.subagentsList({ parentSessionId: sessionId }, context),
        );
        const [listed] = z.object({ rows: z.array(z.object({
            id: z.string(),
            operand: z.strictObject({ sessionId: z.string(), entryId: z.string(), toolId: z.string(), beforeSeq: z.number().optional() }),
        })) }).parse(list).rows;
        if (!listed) throw new Error('Expected the retained child thread in the list');
        expect(list).toMatchObject({ rows: [{ id: `subagent_sidechain:${sidechainId}` }] });
        const detail = await reads.subagentsGet(listed.operand, context);
        expect(detail).toMatchObject({ id: listed.id, detail: { sidechainId, messages: [{ kind: 'agent-text', text: marker }] } });
    });
});
