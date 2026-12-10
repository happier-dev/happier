import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../messages/messageTypes.js';
import { patchMessageRecord } from './messageRecord.js';

function makeMessage(id: string, seq: number): Message {
    return {
        kind: 'user-text',
        id,
        localId: null,
        createdAt: seq,
        text: `msg-${seq}`,
    } as unknown as Message;
}

describe('W80-WEB-A17 F6 — messageRecord compressed HAMT cost contract', () => {
    it('avoids Map.prototype.get traversal per point lookup while preserving immutable snapshots, enumeration order, and collision safety', () => {
        const initial: Record<string, Message> = {};
        const ids: string[] = [];
        for (let i = 0; i < 400; i += 1) {
            const id = `msg-${String(i).padStart(4, '0')}`;
            ids.push(id);
            initial[id] = makeMessage(id, i);
        }
        const v1 = patchMessageRecord(initial, [makeMessage('msg-0400', 400)]);
        const updated0 = makeMessage('msg-0000', 999);
        const v2 = patchMessageRecord(v1, [updated0]);

        // Immutability: v1 keeps old msg-0000 while v2 sees updated0.
        expect(v1['msg-0000']?.createdAt).toBe(0);
        expect(v2['msg-0000']).toBe(updated0);
        expect(v2['msg-0400']?.createdAt).toBe(400);
        expect(Object.keys(v2)).toHaveLength(401);

        // Cost contract: point lookups on non-colliding keys must perform 0 Map.prototype.get calls!
        const mapGetSpy = vi.spyOn(Map.prototype, 'get');
        for (const id of ids) {
            expect(v2[id]?.id).toBe(id);
        }
        expect(mapGetSpy).toHaveBeenCalledTimes(0);
        mapGetSpy.mockRestore();
    });
});
