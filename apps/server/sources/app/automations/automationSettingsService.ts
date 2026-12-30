import { AUTOMATION_SETTINGS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/changes';
import {
    AutomationV3SettingsSchema,
    type AutomationV3HostedEscrowSetting,
    type AutomationV3RunRetention,
    type AutomationV3Settings,
    type AutomationV3SettingsUpdateRequest,
} from '@happier-dev/protocol/automations/automationApiV3';
import type { Prisma } from "@prisma/client";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { emitAutomationAssignmentUpdated } from "@/app/automations/automationChangePublisher";
import { withdrawHostedEscrowArmsInTx } from "@/app/automations/automationArmingGrant";
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { workflowRunSqlIdentifier } from "@/app/workflows/workflowRunAttention";
import { afterTx, inTx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { prismaRuntime } from "@/storage/prisma";

const automationSettingsSelect = {
    automationMaxActiveRunsPerMachine: true,
    automationRunRetention: true,
} satisfies Prisma.AccountSelect;

type AutomationSettingsRow = Readonly<{
    automationMaxActiveRunsPerMachine: number;
    automationRunRetention: string;
}>;

const VALID_RUN_RETENTIONS = new Set<string>(["sevenDays", "thirtyDays", "ninetyDays", "keepForever"]);

function toAutomationSettings(row: AutomationSettingsRow): AutomationV3Settings {
    const runRetention = VALID_RUN_RETENTIONS.has(row.automationRunRetention)
        ? (row.automationRunRetention as AutomationV3RunRetention)
        : AutomationV3SettingsSchema.parse({
            maxActiveRunsPerMachine: row.automationMaxActiveRunsPerMachine,
            runRetention: row.automationRunRetention,
        }).runRetention;
    return {
        maxActiveRunsPerMachine: row.automationMaxActiveRunsPerMachine,
        runRetention,
    };
}

/** The one server-readable Account owner for Automation operational policy. */
export async function getAutomationSettings(params: Readonly<{
    accountId: string;
}>): Promise<AutomationV3Settings | null> {
    const row = await db.account.findUnique({
        where: { id: params.accountId },
        select: automationSettingsSelect,
    });
    return row ? toAutomationSettings(row) : null;
}

export async function getAutomationHostedEscrowSetting(accountId: string): Promise<AutomationV3HostedEscrowSetting> {
    const account = await db.account.findUnique({
        where: { id: accountId, status: "active" },
        select: { automationHostedEscrowEnabled: true },
    });
    return { enabled: account?.automationHostedEscrowEnabled === true };
}

/** Persist the person's policy and withdraw retained escrow in the same opt-out transaction. */
export async function setAutomationHostedEscrowSetting(accountId: string, enabled: boolean): Promise<boolean> {
    return await inTx(async tx => {
        try {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "exclusive");
        } catch (error) {
            if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return false;
            throw error;
        }
        const updated = await tx.account.updateMany({
            where: { id: accountId, status: "active", automationHostedEscrowEnabled: !enabled },
            data: { automationHostedEscrowEnabled: enabled },
        });
        if (!enabled) {
            await withdrawHostedEscrowArmsInTx(tx, accountId, new Date(), 'hosted_escrow');
            return true;
        }
        if (updated.count === 1) return true;
        const account = await tx.account.findUnique({
            where: { id: accountId, status: "active" },
            select: { automationHostedEscrowEnabled: true },
        });
        return account?.automationHostedEscrowEnabled === true;
    }, { transactionClass: "automation-hosted-escrow-setting" });
}

/**
 * Persists only the settings the request names, then reuses the existing
 * machine-scoped assignment invalidation to make every affected worker reread
 * its authoritative assignment projection. The event is a wake only; it does
 * not become a second settings owner. Equal policy rejoins without changing
 * the Account content clock, allocating a cursor or waking workers.
 */
export async function updateAutomationSettings(params: Readonly<{
    accountId: string;
    settings: AutomationV3SettingsUpdateRequest;
}>): Promise<AutomationV3Settings | null> {
    const { maxActiveRunsPerMachine, runRetention } = params.settings;
    return await inTx(async (tx) => {
        const updated = await tx.account.updateMany({
            where: {
                id: params.accountId,
                OR: [
                    ...(maxActiveRunsPerMachine === undefined ? [] : [{ automationMaxActiveRunsPerMachine: { not: maxActiveRunsPerMachine } }]),
                    ...(runRetention === undefined ? [] : [{ automationRunRetention: { not: runRetention } }]),
                ],
            },
            data: {
                automationMaxActiveRunsPerMachine: maxActiveRunsPerMachine,
                automationRunRetention: runRetention,
            },
        });
        const row = await tx.account.findUnique({ where: { id: params.accountId }, select: automationSettingsSelect });
        if (!row) return null;
        const settings = toAutomationSettings(row);
        if (updated.count !== 1) return settings;

        const cursor = await markAccountChanged(tx, {
            accountId: params.accountId,
            kind: "automation",
            entityId: AUTOMATION_SETTINGS_CHANGE_ENTITY_ID,
        });
        const id = workflowRunSqlIdentifier;
        const assignments = await tx.$queryRaw<Array<{
            machineId: string;
            automationId: string;
            enabled: boolean | number;
            updatedAt: Date | bigint | number | string;
        }>>(prismaRuntime.sql`
            SELECT ${id("machineId")}, ${id("automationId")}, ${id("enabled")}, ${id("updatedAt")}
            FROM (
                SELECT aa.${id("machineId")} AS ${id("machineId")},
                    aa.${id("automationId")} AS ${id("automationId")},
                    aa.${id("enabled")} AS ${id("enabled")},
                    aa.${id("updatedAt")} AS ${id("updatedAt")},
                    ROW_NUMBER() OVER (
                        PARTITION BY aa.${id("machineId")}
                        ORDER BY aa.${id("automationId")} ASC
                    ) AS ${id("rn")}
                FROM ${id("AutomationAssignment")} aa
                INNER JOIN ${id("Automation")} a ON a.${id("id")} = aa.${id("automationId")}
                WHERE a.${id("accountId")} = ${params.accountId}
            ) ranked
            WHERE ranked.${id("rn")} = 1
            ORDER BY ranked.${id("machineId")} ASC
        `);
        const normalizedAssignments = assignments.map((assignment) => ({
            machineId: assignment.machineId,
            automationId: assignment.automationId,
            enabled: Boolean(assignment.enabled),
            updatedAt: assignment.updatedAt instanceof Date
                ? assignment.updatedAt
                : new Date(typeof assignment.updatedAt === "bigint" ? Number(assignment.updatedAt) : assignment.updatedAt),
        }));
        afterTx(tx, () => {
            for (const assignment of normalizedAssignments) {
                emitAutomationAssignmentUpdated({
                    accountId: params.accountId,
                    machineId: assignment.machineId,
                    automationId: assignment.automationId,
                    enabled: assignment.enabled,
                    reconcile: "machine",
                    cursor: cursor.resolveCursor(),
                    updatedAt: assignment.updatedAt,
                });
            }
        });
        return settings;
    }, { transactionClass: "automation-settings-update" });
}
