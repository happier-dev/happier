import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindTaskResourcePathV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { z } from 'zod/mini';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { KvItem, KvMutation } from '@/sync/api/account/apiKv';
import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import type { EntityFlatReorderBinding } from './EntityFlatReorder';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-gesture-handler', async () => (await import('@/dev/testkit/mocks/gestureHandler')).createGestureHandlerMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { TodoList } = await import('@/components/zen/lists/TodoList');
const { EntityFlatReorderList } = await import('./EntityFlatReorder');
const { storage } = await import('@/sync/domains/state/storage');
const { Modal } = await import('@/modal');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => { standardCleanup(); await connection?.dispose(); connection = undefined; });

describe('flat-list production Action completion', () => {
    it.each(['reject', 'approve'] as const)('holds an Ask-first Todo move until native confirmation answers %s', async decision => {
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Reorder', serverUrl: 'https://reorder.test', accountId: 'alice' });
        connection = await restoreServerAccountForTest({ serverUrl: 'https://reorder.test', accountId: 'alice', request: homes.request });
        await homes.requireUiApproval(serverId, 'tasks.internal.reorder');
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const todos = ['one', 'two'].map(id => ({ id, title: id, done: false, createdAt: 1, updatedAt: 1 }));
        storage.getState().applyTodos({ todos: Object.fromEntries(todos.map(todo => [todo.id, todo])), undoneOrder: ['one', 'two'], doneOrder: [], versions: {} });
        for (const todo of todos) {
            const address = { ownerAccountId: 'alice', taskId: todo.id };
            homes.answer(serverId, `GET ${bindTaskResourcePathV1(address)}`, { body: TaskResourceV1Schema.parse({
                ...address, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
                content: { t: 'plain', v: todo },
            }) });
        }
        const index: KvItem = {
            key: 'todo.index', version: 1, value: encodeBase64StoredJsonContentEnvelope({
                t: 'plain', v: { undoneOrder: ['one', 'two'], completedOrder: [] },
            }),
        };
        homes.answer(serverId, 'POST /v1/kv/bulk', { select: input => {
            const { keys } = z.object({ keys: z.array(z.string()) }).parse(input);
            return { body: { values: keys.includes(index.key) ? [index] : [] } };
        } });
        const writes: KvMutation[] = [];
        homes.answer(serverId, 'POST /v1/kv', { select: input => {
            const { mutations } = z.object({ mutations: z.array(z.object({ key: z.string(), value: z.string(), version: z.number() })) }).parse(input);
            writes.push(...mutations);
            return { body: { success: true, results: mutations.map(row => ({ key: row.key, version: row.version + 1 })) } };
        } });
        const confirmation = createDeferred<void>();
        const answer = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => {
            confirmation.resolve(undefined);
            return answer.promise;
        });
        const screen = await renderScreen(<TodoList todos={todos} />);
        try {
            const binding: EntityFlatReorderBinding = screen.findByType(EntityFlatReorderList).props.binding;
            const admission = binding.resolve('one', { anchorId: 'two', placement: 'after' });
            expect(admission.status).toBe('allowed');
            if (admission.status !== 'allowed') throw new Error('Move was not admitted');
            const pending = binding.execute(admission.effect);
            await Promise.race([
                confirmation.promise,
                pending.then(result => { throw new Error(`Move settled before confirmation: ${JSON.stringify(result)}`); }),
            ]);
            expect(writes).toEqual([]);
            await act(async () => {
                answer.resolve(decision === 'approve');
                await pending;
            });
            const result = await pending;
            expect(result, JSON.stringify(result)).toMatchObject(decision === 'reject' ? { status: 'refused' } : { status: 'applied' });
            expect(writes).toEqual(decision === 'approve' ? [{
                key: 'todo.index', version: 1, value: encodeBase64StoredJsonContentEnvelope({
                    t: 'plain', v: { undoneOrder: ['two', 'one'], completedOrder: [] },
                }),
            }] : []);
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            expect(storage.getState().todoState?.undoneOrder).toEqual(decision === 'approve' ? ['two', 'one'] : ['one', 'two']);
        } finally {
            answer.resolve(false);
            await screen.unmount();
        }
    });
});
