import { describe, expect, it } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, EnvironmentSavedHealthReadInputV1Schema } from '@happier-dev/protocol/deployments/healthCheckV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { HappyError } from '@/utils/errors/errors';

import { readEnvironmentSavedHealth } from './readEnvironmentSavedHealth';

const triggerId = '097cbbfa-5905-4afe-9198-754e9ac338b4';
const secondTrigger = '32772ce9-5e96-48d0-b85c-bc18a19b2640';
const environment = { serverId: 'home', environmentId: 'environment-1' };
const credentials = { token: 'member-token', secret: 'member-account-material' };

describe('Environment saved health member read', () => {
    it('combines the saved alternate watcher pages and carries an offline refusal to Retry', async () => {
        let state: 'offline' | 'invalid' | 'ready' = 'offline';
        const request = async (path: string, init?: RequestInit) => {
            expect(path).toBe('/v3/automations/query');
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer member-token');
            const selection = JSON.parse(String(init?.body));
            expect(selection.savedHealthWatchers).toEqual(environment);
            const first = selection.cursor === undefined;
            return Response.json({ savedHealthWatchers: [
                { triggerId: first ? triggerId : secondTrigger, machineId: 'watcher', installationId: 'installed-watcher', environmentId: environment.environmentId, authorAccountId: 'check-author' },
            ], nextCursor: first ? triggerId : null });
        };
        const item = { automationId: 'saved-check', triggerId, checkId: 'receipt', enabled: true, name: 'Receipt',
            kind: { pluginId: 'happier.telemetry', localId: 'key-flow' },
            retained: { result: { status: 'up', observedAt: 12000 } } };
        const secondItem = { ...item, automationId: 'another-check', triggerId: secondTrigger,
            checkId: 'catalog', name: 'Catalog' };
        const execute = async (actionId: string, input: unknown, options?: { externalActionTarget?: unknown }) => {
            expect(actionId).toBe(ACTION_INVOKE_ACTION_ID_V1);
            expect(input).toEqual({ action: ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1,
                input: { ...environment, triggerIds: [triggerId, secondTrigger] } });
            expect(options?.externalActionTarget).toEqual({ kind: 'machine', machineId: 'watcher' });
            if (state === 'offline') throw new HappyError('target_unavailable', true, { code: 'target_unavailable' });
            if (state === 'invalid') return { items: [item, { ...secondItem,
                triggerId: '274d47c4-c609-48be-8f8e-eb36bfdb256c' }] };
            return { items: [item, secondItem] };
        };
        const discovered: number[] = [];
        const read = () => readEnvironmentSavedHealth({ environment, credentials, context: { serverId: 'home', request }, execute,
            onDiscovered: count => discovered.push(count) });
        expect(await read()).toMatchObject({ items: [], unavailable: [{ machineId: 'watcher', installationId: 'installed-watcher',
            environmentId: environment.environmentId, authorAccountId: 'check-author', triggerIds: [triggerId, secondTrigger], code: 'target_unavailable', retryable: true }] });
        state = 'ready';
        expect(await read()).toEqual({ items: [item, secondItem].map(result => ({
            ...result, environmentId: environment.environmentId, machineId: 'watcher', authorAccountId: 'check-author',
        })), unavailable: [] });
        expect(discovered).toEqual([2, 2]);
        state = 'invalid';
        expect(await read()).toEqual({ items: [], unavailable: [{ machineId: 'watcher',
            installationId: 'installed-watcher', environmentId: environment.environmentId, authorAccountId: 'check-author', triggerIds: [triggerId, secondTrigger],
            code: 'invalid_response', retryable: true }] });
    });

    it('asks each Environment separately when the same watcher holds checks for two Environments', async () => {
        const secondEnvironment = 'environment-2';
        const subjects = [
            { environmentId: environment.environmentId, triggerId, authorAccountId: 'check-author' },
            { environmentId: secondEnvironment, triggerId: secondTrigger, authorAccountId: 'another-author' },
        ];
        const request = async (_path: string, init?: RequestInit) => {
            expect(JSON.parse(String(init?.body))).toEqual({ savedHealthWatchers: { serverId: environment.serverId } });
            return Response.json({ savedHealthWatchers: subjects.map(subject => ({
                ...subject, machineId: 'watcher', installationId: 'installed-watcher',
            })), nextCursor: null });
        };
        const { items, unavailable } = await readEnvironmentSavedHealth({
            environment: { serverId: environment.serverId }, credentials, context: { serverId: 'home', request },
            execute: async (_actionId, input) => {
                const { environmentId, triggerIds } = EnvironmentSavedHealthReadInputV1Schema.parse(readRecord(input).input);
                const expected = subjects.find(subject => subject.environmentId === environmentId);
                expect(triggerIds).toEqual([expected?.triggerId]);
                return { items: [{ automationId: 'saved-check', triggerId: triggerIds[0], checkId: 'ping',
                    enabled: true, name: 'Ping', kind: { pluginId: 'happier.telemetry', localId: 'key-flow' } }] };
            },
        });
        expect(unavailable).toEqual([]);
        expect(items).toMatchObject(subjects);
    });

    it('reads an own saved check from the exact observer already named by its definition', async () => {
        const { items } = await readEnvironmentSavedHealth({ environment, credentials, context: { serverId: 'home',
            request: async () => Response.json({ savedHealthWatchers: [], nextCursor: null }) },
            watchers: [{ environmentId: environment.environmentId, triggerId, machineId: 'my-computer',
                installationId: 'my-installation', authorAccountId: 'me' }],
            execute: async (_actionId, input, options) => {
                expect(options?.externalActionTarget).toEqual({ kind: 'machine', machineId: 'my-computer' });
                expect(readRecord(input).input).toEqual({ ...environment, triggerIds: [triggerId] });
                return { items: [{ automationId: 'my-check', triggerId, checkId: 'ping', enabled: true,
                    kind: { pluginId: 'happier.telemetry', localId: 'key-flow' },
                    retained: { result: { status: 'up', observedAt: 2000 } } }] };
            },
        });
        expect(items).toMatchObject([{ triggerId, retained: { result: { observedAt: 2000 } } }]);
    });

    it('preserves the typed Home refusal and does not dispatch an observer read', async () => {
        const request = async () => Response.json({ error: 'source_access_denied' }, { status: 403 });
        await expect(readEnvironmentSavedHealth({ environment, credentials,
            context: { serverId: 'home', request },
            execute: async () => { throw new Error('Reader dispatch after a Home refusal'); },
        })).rejects.toMatchObject({ code: 'source_access_denied', status: 403 });
    });
});
