import type { LiveActivityApnsDeliveryClassification } from '@happier-dev/protocol/activity/live/apnsDelivery';
import type { AccountLiveActivityTarget, Prisma } from "@prisma/client";

import { parseIntEnv } from "@/config/env";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { isPrismaErrorCode } from "@/storage/prismaErrors";

const DEFAULT_TRANSIENT_FAILURE_BUDGET = 50;
const MAX_TRANSIENT_FAILURE_BUDGET = 10_000;

type LiveActivityDeliveryTarget = Pick<AccountLiveActivityTarget, "id" | "rawTokenEncrypted">;

type RecordLiveActivityTargetFailureParams = Readonly<{
    target: LiveActivityDeliveryTarget;
    now: Date;
    code: string;
    classification: LiveActivityApnsDeliveryClassification;
    diagnostics: Prisma.InputJsonValue;
    env?: NodeJS.ProcessEnv;
}>;

export function resolveLiveActivityTargetTransientFailureBudget(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(
        env.HAPPIER_LIVE_ACTIVITY_TARGET_TRANSIENT_FAILURE_BUDGET,
        DEFAULT_TRANSIENT_FAILURE_BUDGET,
        { min: 1, max: MAX_TRANSIENT_FAILURE_BUDGET },
    );
}

function activeDeliveryTargetWhere(target: LiveActivityDeliveryTarget) {
    return { id: target.id, rawTokenEncrypted: target.rawTokenEncrypted, endedAt: null };
}

export async function recordLiveActivityTargetSuccess(
    target: LiveActivityDeliveryTarget,
    now: Date,
    hash: string,
    diagnostics: Prisma.InputJsonValue | Prisma.NullTypes.DbNull = getActivePrismaRuntime().DbNull,
): Promise<void> {
    await db.accountLiveActivityTarget.updateMany({
        where: activeDeliveryTargetWhere(target),
        data: {
            lastPushedAt: now,
            lastPayloadHash: hash,
            failureCount: 0,
            lastFailureCode: null,
            diagnostics,
        },
    });
}

export async function recordLiveActivityTargetFailure(
    params: RecordLiveActivityTargetFailureParams,
): Promise<void> {
    const where = activeDeliveryTargetWhere(params.target);
    const data = {
        lastFailureCode: params.code,
        diagnostics: params.diagnostics,
    };

    if (params.classification.action !== "transient_retry") {
        await db.accountLiveActivityTarget.updateMany({
            where,
            data: {
                ...data,
                ...(params.classification.action === "permanent_drop_target" ? { endedAt: params.now } : {}),
            },
        });
        return;
    }

    const updated = await db.accountLiveActivityTarget.update({
        where,
        data: { ...data, failureCount: { increment: 1 } },
        select: { failureCount: true },
    }).catch((error: unknown) => {
        if (isPrismaErrorCode(error, "P2025")) return null;
        throw error;
    });
    if (!updated) return;

    const budget = resolveLiveActivityTargetTransientFailureBudget(params.env ?? process.env);
    if (updated.failureCount < budget) return;

    await db.accountLiveActivityTarget.updateMany({
        where: { ...where, failureCount: { gte: budget } },
        data: { endedAt: params.now },
    });
}
