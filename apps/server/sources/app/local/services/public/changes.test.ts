import { afterEach, describe, expect, it, vi } from 'vitest';

// Prisma is the database boundary; current Session audience resolution stays real.
vi.mock('@/storage/db', async () => {
    const { createDbMocks, createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    const { db } = createDbMocks({ session: ['findMany'], sessionGrant: ['findMany'] });
    const session = { id: 'session_1', accountId: 'session_owner',
        currentStorageState: 'hosted', seq: 0, acceptedThroughServerSeq: null,
        materializationPublicationId: null, materializedThroughSourceAt: null, publishedThroughServerSeq: null };
    const grants = ['coadmin', 'creator'].map(accountId => ({
        principalKind: 'account', accountId, teamId: null, teamGroupId: null, effectiveAt: null,
    }));
    db.session.findMany.mockResolvedValue([{ ...session, account: { status: 'active' } }]);
    db.sessionGrant.findMany.mockResolvedValue(grants.map(grant => ({ ...grant, sessionId: session.id })));
    const reader = { ...db, ...inTxPostgresControlStatementMock,
        $queryRawUnsafe: async (query: string) => {
            if (query.includes('AS "accountStatus"') && query.includes('grant_agg')) {
                return [{ ...session, accountStatus: 'active', grants }];
            }
            if (query.includes('WITH RECURSIVE selected AS') && query.includes('MachineGrant')) {
                return [{ machineId: 'machine_1', custodianAccountId: 'machine_owner', source: 'account',
                    membershipStatus: null, membershipRole: null, teamArchivedAt: null, groupArchivedAt: null,
                    inherited: 0, accessLevel: 'view', id: 'machine_reader', status: 'active' }];
            }
            throw new Error('Unexpected audience fixture SQL');
        } };
    return { db: createDbTransactionMock(() => reader).wrapDb(reader),
        getDbProviderFromEnv: (await import('@/storage/prisma')).getDbProviderFromEnv };
});
import { eventRouter } from '@/app/events/connectionEventRouter';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { publishLocalServicePublicPreviewChange } from './changes';
import { createLocalServicePreviewRuntime } from '../preview/runtime';
import { createLocalServicePublicRuntime } from './runtime';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { LOCAL_SERVICE_TEMPORARY_PREVIEW_STOPPED_EVENT_V1 } from '@happier-dev/protocol/local/services/public/v1';

describe('public preview change delivery', () => {
    afterEach(() => eventRouter.clearIo());
    it.each([{ kind: 'session', id: 'session_1' }, { kind: 'user', id: 'creator' }] as const)(
        'uses current Session recipients for a $kind preview without a managed Service target', async owner => {
        const delivered: Array<{ room: string | string[]; payload: unknown }> = [];
        eventRouter.setIo({ to: room => ({ emit: (_event, payload) => { delivered.push({ room, payload }); },
            disconnectSockets: () => {} }) });
        const change = { type: 'local-service-public-preview-changed' as const, machineId: 'machine_1',
            previewId: 'preview_1', exposureId: 'exposure_1' };
        await publishLocalServicePublicPreviewChange({ actorId: 'creator', owner,
            sessionId: 'session_1', change });
        expect(delivered).toEqual(['creator', 'coadmin', 'session_owner'].map(accountId => ({
            room: `user-scoped:${accountId}`, payload: change,
        })));
    });
    it('delivers real create and revoke transitions to the creator and current service owner without link content', async () => {
        const delivered: Array<{ room: string | string[]; event: string; payload: unknown }> = [];
        // Only Socket.IO is replaced; runtime lifecycle, recipient selection and routing stay real.
        eventRouter.setIo({ to: room => ({
            emit: (event, payload) => { delivered.push({ room, event, payload }); },
            disconnectSockets: () => {},
        }) });
        const pending: Promise<void>[] = [];
        const runtime = createLocalServicePublicRuntime({
            publicBaseUrl: 'https://home.example.test', hostOriginBaseDomain: 'preview.other.test',
            tokenSecret: 'fixture-key', nowMs: () => 1_000, allowTestDevAuditSink: true,
            recordAuditEvent: () => {}, checkRateLimit: () => true,
            policy: { enabled: true, allowedModes: ['secret_link'], maxTtlMs: 60_000,
                dnsTlsRequired: false, auditRequired: true, rateLimitProfileIds: ['default'] },
            onExposureChanged: change => { pending.push(publishLocalServicePublicPreviewChange(change)); },
        });
        const preview = { previewId: 'preview_1', machineId: 'machine_1', owner: { kind: 'user', id: 'service_owner' },
            serviceTarget: { kind: 'managed_service', machineId: 'machine_1', managedServiceId: 'service_1', cwd: '/workspace/app',
                declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name: 'web' } } },
            target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
            display: { title: 'Service', addressLabel: 'localhost:5173' }, originMode: 'host' } satisfies LocalServicePreviewResourceV1;
        const result = runtime.createExposure({ preview, requestedMode: 'secret_link', requestedTtlMs: 60_000,
            actorId: 'creator', sessionAuthorized: true, dnsTlsValid: true, rateLimitProfileId: 'default' });
        if (!result.ok) throw new Error(result.reasonCode);
        await Promise.all(pending);
        const change = { type: 'local-service-public-preview-changed', machineId: preview.machineId,
            previewId: preview.previewId, exposureId: result.exposure.exposureId };
        const expected = ['creator', 'service_owner', 'machine_owner', 'machine_reader'].map(accountId => ({ room: `user-scoped:${accountId}`,
            event: 'ephemeral', payload: change }));
        expect(delivered).toEqual(expected);
        runtime.revokeExposure(result.exposure.exposureId, { actorId: 'creator' });
        await Promise.all(pending);
        expect(delivered).toEqual([...expected, ...expected]);
    });

    it('wakes the native Preview readers when its authenticated connector Machine reports a stop', async () => {
        const delivered: Array<{ room: string | string[]; payload: unknown }> = [];
        eventRouter.setIo({ to: room => ({ emit: (_event, payload) => { delivered.push({ room, payload }); },
            disconnectSockets: () => {} }) });
        const preview = { previewId: 'native_preview', machineId: 'machine_1', owner: { kind: 'user', id: 'service_owner' },
            serviceTarget: { kind: 'managed_service', machineId: 'machine_1', managedServiceId: 'native_service', cwd: '/workspace/app',
                declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name: 'web' } } },
            target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
            display: { title: 'Service', addressLabel: 'localhost:5173' }, originMode: 'host' } satisfies LocalServicePreviewResourceV1;
        const runtime = createLocalServicePreviewRuntime({ tokenSecret: 'fixture-key', publicBaseUrl: 'https://home.example.test', hostOriginBaseDomain: null });
        expect(runtime.registerPreview({ resource: preview, accountId: 'service_owner', custodianAccountId: 'machine_owner' }).ok).toBe(true);
        const options = { operationSocketBatchLimits: { ok: true as const, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
            resolveLocalServicePreviewContext: runtime.resolvePreviewContext };
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: 'machine_1' } });
        const foreignSocket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: 'machine_2' } });
        machineUpdateHandler('machine_owner', socket as unknown as import('socket.io').Socket, options);
        machineUpdateHandler('other_owner', foreignSocket as unknown as import('socket.io').Socket, options);
        const event = LOCAL_SERVICE_TEMPORARY_PREVIEW_STOPPED_EVENT_V1;
        const report = { actorAccountId: 'machine_reader', previewId: preview.previewId, exposureId: 'native_exposure' };

        await getSocketHandler(foreignSocket, event)(report);
        expect(delivered).toEqual([]);
        await getSocketHandler(socket, event)({ ...report, actorAccountId: 'unrelated_account' });
        expect(delivered).toEqual([]);

        await getSocketHandler(socket, event)(report);
        expect(delivered).toHaveLength(3);
        expect(delivered).toEqual(expect.arrayContaining(['machine_reader', 'service_owner', 'machine_owner'].map(accountId => ({
            room: `user-scoped:${accountId}`,
            payload: { type: 'local-service-public-preview-changed', machineId: preview.machineId,
                previewId: preview.previewId, exposureId: report.exposureId },
        }))));
    });
});
