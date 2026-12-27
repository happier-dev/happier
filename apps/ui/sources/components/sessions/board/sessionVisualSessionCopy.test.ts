import { describe, expect, it, vi } from 'vitest';

import { copySessionVisualToSession } from './sessionVisualSessionCopy';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/sessions/board';
import { createSessionBoardActionAdapter } from '@/sync/api/session/sessionBoardActions';
import { createSessionSystemRecordRepository } from '@/sync/domains/sessionSystemRecords/repository';
import type { SessionSystemRecordTransportOptions } from '@/sync/domains/sessionSystemRecords/transport';

const sourceRevision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
const copied = {
    v: 1,
    serverId: 'home-a',
    sessionId: 'session-b',
    result: { operation: 'upsert_item', itemId: 'copy-1', itemRevision: sourceRevision, layoutRevision: sourceRevision, outcome: 'created' },
    destination: { tabId: 'overview', width: 'medium' },
} as const;

/**
 * Copy to another session (V-OP-02): the exact item at its exact revision becomes an independent item
 * in the chosen Session, through the same `session.board.item.upsert` copySource an agent uses.
 */
describe('copySessionVisualToSession', () => {
    it.each([
        { name: 'copies after destination selection without a second question', loseReply: false },
        { name: 'preserves uncertainty if the issued copy loses its reply', loseReply: true },
    ])('$name', async ({ loseReply }) => {
        const sourceItem = { v: 1, destination: 'board', title: 'QA visual', frame: 'frameless',
            height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'declarative',
                document: { version: 1, root: { kind: 'markdown', text: '# REVISION ONE' } } } } as const;
        const writes: unknown[] = [];
        const scope = { serverId: 'home-a', accountId: 'alice' };
        // HTTP records and the native confirmation are the only substituted boundaries.
        const request: SessionSystemRecordTransportOptions['request'] = async (path, init, options) => {
            if (init?.method === 'PUT') {
                const mutation = JSON.parse(String(init.body));
                options?.onIssued?.();
                writes.push(mutation);
                if (loseReply) throw new TypeError('Connection lost after request was issued');
                return new Response(JSON.stringify({ operation: 'upsert_item', itemId: 'copy-1',
                    outcome: 'created', itemRevision: sourceRevision, layoutRevision: sourceRevision }));
            }
            const sourceRead = path.includes('/session-a/') && path.includes('item.v1');
            return new Response(JSON.stringify({ record: sourceRead ? { id: 'source-row', address: {
                owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'chart' }, revision: sourceRevision,
                content: { t: 'plain', v: sourceItem }, createdAt: '2026-11-09T00:00:00.000Z', updatedAt: '2026-11-09T00:00:00.000Z',
            } : null }));
        };
        const repository = createSessionSystemRecordRepository({ scope, request });
        const executor = createActionExecutor({
            presentUserActionConfirmation: async () => false,
            sessionBoardAction: args => {
                const { sessionId } = SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1[args.actionId].parse(args.input);
                return createSessionBoardActionAdapter({ ownsSession: true, scope, request, repository,
                    session: { serverId: scope.serverId, sessionId: sessionId! }, contentContext: { mode: 'plain' },
                    boardEnabled: true, capabilities: { readTranscript: true, editSessionRecords: sessionId === 'session-b' },
                })(args);
            },
        });
        const outcome = await copySessionVisualToSession({ serverId: scope.serverId,
            source: { sessionId: 'session-a', itemId: 'chart', revision: sourceRevision },
            destinationSessionId: 'session-b', createItemId: () => 'copy-1',
            execute: (actionId, input, context) => executor.execute(actionId, input, { ...context, authority: 'present_user' }),
        });
        if (loseReply) {
            expect(outcome).toMatchObject({ status: 'outcome_unknown', recovery: {
                serverId: 'home-a', sessionId: 'session-b', requestBody: JSON.stringify(writes[0]), mutationRequest: writes[0],
                intent: { item: sourceItem, copySource: {
                    serverId: 'home-a', sessionId: 'session-a', itemId: 'chart', expectedItemRevision: sourceRevision,
                } },
            } });
        } else {
            expect(outcome).toMatchObject({ status: 'ok', value: { sessionId: 'session-b', result: { itemId: 'copy-1' } } });
        }
        expect(writes).toEqual([expect.objectContaining({ itemContent: { t: 'plain', v: sourceItem },
            placement: { expectedLayoutRevision: null, layoutContent: { t: 'plain', v: { v: 1,
                tabs: [{ id: 'overview', title: '', items: [{ itemId: 'copy-1', width: 'medium' }] }] } } },
        })]);
    });
    it('asks the destination Session for an independent copy of the exact source revision, placed on its Board', async () => {
        const execute = vi.fn(async () => ({ ok: true as const, result: copied }));
        const outcome = await copySessionVisualToSession({
            serverId: 'home-a',
            source: { sessionId: 'session-a', itemId: 'chart', revision: sourceRevision },
            destinationSessionId: 'session-b',
            createItemId: () => 'copy-1',
            execute,
        });
        expect(outcome).toEqual({ status: 'ok', value: copied });
        expect(execute).toHaveBeenCalledWith('session.board.item.upsert', {
            sessionId: 'session-b',
            itemId: 'copy-1',
            expectedItemRevision: null,
            destination: 'board',
            placement: { tabId: 'overview', tabTitle: '' },
            copySource: { serverId: 'home-a', sessionId: 'session-a', itemId: 'chart', expectedItemRevision: sourceRevision },
        }, { serverId: 'home-a', defaultSessionId: 'session-b', surface: 'ui', presentUserConfirmation: { actionId: 'session.board.item.upsert' } });
    });

    it('reports a copy waiting for approval and a changed source without claiming it was copied', async () => {
        const approval = { kind: 'approval_request_created' as const, artifactId: 'approval-copy-1', actionId: 'session.board.item.upsert' };
        const pending = await copySessionVisualToSession({
            serverId: 'home-a', source: { sessionId: 'session-a', itemId: 'chart', revision: sourceRevision },
            destinationSessionId: 'session-b',
            execute: vi.fn(async () => ({ ok: true as const, result: approval })),
        });
        expect(pending).toEqual({ status: 'pending_approval', approval });
        const conflict = await copySessionVisualToSession({
            serverId: 'home-a', source: { sessionId: 'session-a', itemId: 'chart', revision: sourceRevision },
            destinationSessionId: 'session-b',
            execute: vi.fn(async () => ({ ok: false as const, errorCode: 'session_board_revision_conflict', error: 'session_board_revision_conflict',
                details: { currentItemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAg' } })),
        });
        expect(conflict).toMatchObject({ status: 'refused', error: { error: 'session_board_revision_conflict' } });
    });
});
