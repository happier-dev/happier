import { z } from 'zod/mini';
import { omit } from 'zod/mini';
import { MachineAccessGrantSetBodyV1Schema, MachineAccessGrantRemoveInputV1Schema, MachineAccessGrantsListResultV1Schema, MachineAccessMutationResultV1Schema, MachineAccessRecipientCensusResponseV1Schema, MachineAccessRefusalV1Schema, MachineAccessRequesterAccountIdsQueryV1Schema, MachineRecipientKeyEnvelopeCommitInputV1Schema, MachineRecipientKeyEnvelopeCommitResponseV1Schema, MachineRecipientKeyEnvelopePageQueryV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import {
    commitMachineRecipientKeyEnvelopesInTx,
    listMachineAccessGrantsInTx,
    readMachineRecipientCensusInTx,
    removeMachineAccessGrantInTx,
    setMachineAccessGrantInTx,
} from '@/app/machines/machineAccess';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { PresentUserRequiredResponseSchema, refuseOtherComputerSignIn, requireNonMachinePresentUserSignIn } from '@/app/api/utils/requirePresentUser';
import type { Fastify } from '../../types';
import { httpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { MachinePresenceReadResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { readMachinePresenceForAccountInTx } from '@/app/presence/machinePresenceTransitions';

const params = z.strictObject({ id: z.string().check(z.minLength(1)) });
const removeBody = z.union([
    omit(MachineAccessGrantRemoveInputV1Schema, { serverId: true, machineId: true }),
    z.strictObject({}),
]);

/** Strict HTTP adapters; the Machine owner decides membership, readiness and mutation effects. */
export function registerMachineAccessRoutes(app: Fastify) {
    app.get('/v1/machines/:id/presence', {
        preHandler: app.authenticate,
        schema: { params, response: { 200: MachinePresenceReadResultV1Schema } },
    }, async request => inReadSnapshot(tx => readMachinePresenceForAccountInTx(tx, {
        actorAccountId: request.userId, machineId: request.params.id,
    })));
    app.get('/v1/machines/:id/access', {
        onSend: httpEntityTagOnSend,
        preHandler: app.authenticate,
        schema: { params, querystring: z.object({ includeAccessClass: z.optional(z.literal('1')),
            includeGrantAccessClass: z.optional(z.literal('1')),
            requesterAccountIds: z.optional(MachineAccessRequesterAccountIdsQueryV1Schema) }),
            response: { 200: MachineAccessGrantsListResultV1Schema, 304: z.undefined() } },
    }, async (request) => inReadSnapshot((tx) => listMachineAccessGrantsInTx(tx, {
        actorAccountId: request.userId, machineId: request.params.id,
        includeAccessClass: request.query.includeAccessClass === '1',
        includeGrantAccessClass: request.query.includeGrantAccessClass === '1',
        requesterAccountIds: request.query.requesterAccountIds,
    })));

    app.put('/v1/machines/:id/access', {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { params, body: MachineAccessGrantSetBodyV1Schema, response: { 200: MachineAccessMutationResultV1Schema, 403: PresentUserRequiredResponseSchema } },
    }, async (request) => inTx((tx) => setMachineAccessGrantInTx(tx, {
        actorAccountId: request.userId, machineId: request.params.id, ...request.body,
    })));

    app.delete('/v1/machines/:id/access', {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { params, body: removeBody, response: { 200: MachineAccessMutationResultV1Schema, 403: PresentUserRequiredResponseSchema } },
    }, async (request) => inTx((tx) => removeMachineAccessGrantInTx(tx, {
        actorAccountId: request.userId,
        machineId: request.params.id,
        ...('principal' in request.body
            ? { principal: request.body.principal }
            : { principal: { kind: 'account' as const, accountId: request.userId }, leave: true as const }),
    })));

    app.get('/v1/machines/:id/data-key-envelopes', {
        onSend: httpEntityTagOnSend,
        preHandler: app.authenticate,
        schema: {
            params,
            querystring: MachineRecipientKeyEnvelopePageQueryV1Schema,
            response: { 200: z.union([MachineAccessRecipientCensusResponseV1Schema, MachineAccessRefusalV1Schema]), 304: z.undefined() },
        },
    }, async (request) => inReadSnapshot((tx) => readMachineRecipientCensusInTx(tx, {
        actorAccountId: request.userId, machineId: request.params.id, query: request.query,
    })));

    app.patch('/v1/machines/:id/data-key-envelopes', {
        preHandler: [app.authenticate, refuseOtherComputerSignIn],
        schema: {
            params,
            body: omit(MachineRecipientKeyEnvelopeCommitInputV1Schema, { machineId: true }),
            response: { 200: z.union([MachineRecipientKeyEnvelopeCommitResponseV1Schema, MachineAccessRefusalV1Schema]), 403: PresentUserRequiredResponseSchema },
        },
    }, async (request) => inTx((tx) => commitMachineRecipientKeyEnvelopesInTx(tx, {
        actorAccountId: request.userId, machineId: request.params.id, ...request.body,
    })));
}
