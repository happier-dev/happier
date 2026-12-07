import { z } from "zod/mini";
import { pqcWriterActivationEnabled } from "@happier-dev/protocol/crypto/pqcWriterActivation";
import {
    MACHINE_CONTENT_ROOT_UPGRADE_HTTP_PATH_V1,
    MachineContentRootUpgradeOperationV1Schema,
    MachineContentRootUpgradeStateV1Schema,
} from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";

import type { Fastify } from "../../types";
import { machineContentRootUpgradeInTx } from "@/app/machines/machineContentRootUpgrade";
import { inReadSnapshot, inTx } from "@/storage/inTx";

export function registerMachineContentRootUpgradeRoutes(app: Fastify): void {
    if (!pqcWriterActivationEnabled) return;

    const params = z.strictObject({ id: z.string().check(z.minLength(1)) });
    const forbidden = { error: "machine_upgrade_forbidden" } as const;
    const unavailable = { error: "machine_upgrade_unavailable" } as const;
    const errors = {
        403: z.strictObject({ error: z.literal(forbidden.error) }),
        409: z.strictObject({ error: z.literal(unavailable.error) }),
    };

    app.get(MACHINE_CONTENT_ROOT_UPGRADE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: { params, response: { ...errors, 200: MachineContentRootUpgradeStateV1Schema } },
    }, async (request, reply) => {
        const result = await inReadSnapshot(
            tx => machineContentRootUpgradeInTx(tx, request, request.params.id),
            { transactionClass: "machine-content-root-upgrade-read" },
        );
        if (result.status === 200 && "state" in result) return reply.send(result.state);
        if (result.status === 403) return reply.code(403).send(forbidden);
        return reply.code(409).send(unavailable);
    });

    app.post(MACHINE_CONTENT_ROOT_UPGRADE_HTTP_PATH_V1, {
        preHandler: app.authenticate,
        schema: {
            params,
            body: MachineContentRootUpgradeOperationV1Schema,
            response: { ...errors, 200: z.strictObject({ phase: z.enum(["pending", "delivered", "ready"]) }) },
        },
    }, async (request, reply) => {
        const result = await inTx(tx => machineContentRootUpgradeInTx(tx, request, request.params.id, request.body));
        if (result.status === 200 && "phase" in result) return reply.send({ phase: result.phase });
        if (result.status === 403) return reply.code(403).send(forbidden);
        return reply.code(409).send(unavailable);
    });
}
