import { AUTOMATION_SETTINGS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/changes';
import {
    AutomationV3SettingsSchema,
    type AutomationV3RunRetention,
    type AutomationV3Settings,
} from '@happier-dev/protocol/automations/automationApiV3';
import type { Prisma } from "@prisma/client";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { emitAutomationAssignmentUpdated } from "@/app/automations/automationChangePublisher";
import { afterTx, inTx } from "@/storage/inTx";
import { db } from "@/storage/db";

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

/**
 * Persists the complete bounded settings record, then reuses the existing
 * machine-scoped assignment invalidation to make every affected worker reread
 * its authoritative assignment projection. The event is a wake only; it does
 * not become a second settings owner. Equal policy rejoins without changing
 * the Account content clock, allocating a cursor or waking workers.
 */
export async function updateAutomationSettings(params: Readonly<{
    accountId: string;
    settings: AutomationV3Settings;
}>): Promise<AutomationV3Settings | null> {
    const { settings } = params;
    return await inTx(async (tx) => {
        const updated = await tx.account.updateMany({
            where: {
                id: params.accountId,
                OR: [
                    { automationMaxActiveRunsPerMachine: { not: settings.maxActiveRunsPerMachine } },
                    { automationRunRetention: { not: settings.runRetention } },
                ],
            },
            data: {
                automationMaxActiveRunsPerMachine: settings.maxActiveRunsPerMachine,
                automationRunRetention: settings.runRetention,
            },
        });
        if (updated.count !== 1) {
            const account = await tx.account.findUnique({ where: { id: params.accountId }, select: { id: true } });
            return account ? settings : null;
        }

        const cursor = await markAccountChanged(tx, {
            accountId: params.accountId,
            kind: "automation",
            entityId: AUTOMATION_SETTINGS_CHANGE_ENTITY_ID,
        });
        const assignments = await tx.automationAssignment.findMany({
            where: {
                automation: { accountId: params.accountId },
            },
            select: {
                machineId: true,
                automationId: true,
                enabled: true,
                updatedAt: true,
            },
            orderBy: [{ machineId: "asc" }, { automationId: "asc" }],
        });
        const assignmentByMachineId = new Map<string, typeof assignments[number]>();
        for (const assignment of assignments) {
            if (!assignmentByMachineId.has(assignment.machineId)) {
                assignmentByMachineId.set(assignment.machineId, assignment);
            }
        }
        afterTx(tx, () => {
            for (const assignment of assignmentByMachineId.values()) {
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
