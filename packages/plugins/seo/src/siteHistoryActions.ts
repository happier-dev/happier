import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject,
    defineProtocolUnion, growthRowSchema } from '@happier-dev/plugin-sdk/protocol';
import { deleteSiteHistory, openSeoDatabase, SEO_HISTORY_ORDER, type SeoHistoryTable } from './database.js';
import { exportSiteHistoryPage, finalizeGrowthHistoryImport, importGrowthHistoryPage } from './growthHistoryTransfer.js';
import { mutateHistory, readSite, settleAdmittedHistoryWork, text } from './sites.js';

const localInput = { siteId: text, expectedMachineId: text };
export const historyExportInput = defineProtocolObject({ ...localInput, table: text,
    after: defineProtocolUnion([text, defineProtocolLiteral(null)]) }, { policy: 'closed' });
export const historyImportInput = defineProtocolObject({ ...localInput,
    rows: defineProtocolArray(defineProtocolJsonValue()) }, { policy: 'closed' });
export const historyLocalInput = defineProtocolObject(localInput, { policy: 'closed' });

async function requireLocalMachine(siteId: string, expectedMachineId: string, context: PluginInvocationContext) {
    const { value: site } = await readSite(siteId, context, true);
    if (site.homeMachineId !== expectedMachineId || context.chosenMachine?.machineId !== expectedMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: expectedMachineId } });
    }
    return site;
}

export async function exportHistory(input: ReturnType<typeof historyExportInput.parse>, context: PluginInvocationContext) {
    await settleAdmittedHistoryWork(input.siteId, context.signal);
    return mutateHistory(input.siteId, context, async () => {
        await requireLocalMachine(input.siteId, input.expectedMachineId, context);
        if (!SEO_HISTORY_ORDER.includes(input.table as SeoHistoryTable)) throw new PluginError({ code: 'seo_history_table_invalid' });
        return exportSiteHistoryPage(await openSeoDatabase(context), input.siteId, input.table as SeoHistoryTable,
            input.after, context.signal);
    });
}

export async function beginHistoryImport(input: ReturnType<typeof historyLocalInput.parse>, context: PluginInvocationContext) {
    await requireLocalMachine(input.siteId, input.expectedMachineId, context);
    await deleteSiteHistory(input.siteId, context);
    return { ok: true };
}

export async function importHistory(input: ReturnType<typeof historyImportInput.parse>, context: PluginInvocationContext) {
    await requireLocalMachine(input.siteId, input.expectedMachineId, context);
    await importGrowthHistoryPage(await openSeoDatabase(context), input.siteId,
        input.rows.map(row => growthRowSchema.parse(row)), context.signal);
    return { ok: true };
}

export async function finishHistoryImport(input: ReturnType<typeof historyLocalInput.parse>, context: PluginInvocationContext) {
    await requireLocalMachine(input.siteId, input.expectedMachineId, context);
    await finalizeGrowthHistoryImport(await openSeoDatabase(context), input.siteId, context.signal);
    return { ok: true };
}
