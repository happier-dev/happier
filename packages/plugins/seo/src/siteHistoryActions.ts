import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject,
    defineProtocolNumber, defineProtocolUnion, growthRowSchema } from '@happier-dev/plugin-sdk/protocol';
import { deleteSiteHistory, historyImportProgressKey, openSeoDatabase, SEO_HISTORY_ORDER, type SeoHistoryTable } from './database.js';
import { exportSiteHistoryPage, finalizeGrowthHistoryImport, importGrowthHistoryPage } from './growthHistoryTransfer.js';
import { mutateHistory, readSite, settleAdmittedHistoryWork, text } from './sites.js';

const localInput = { siteId: text, expectedMachineId: text };
export const historyExportInput = defineProtocolObject({ ...localInput, table: text,
    after: defineProtocolUnion([text, defineProtocolLiteral(null)]) }, { policy: 'closed' });
const importInput = { ...localInput, revision: defineProtocolNumber({ integer: true, minimum: 1 }) };
export const historyImportInput = defineProtocolObject({ ...importInput,
    rows: defineProtocolArray(defineProtocolJsonValue()) }, { policy: 'closed' });
export const historyImportLocalInput = defineProtocolObject(importInput, { policy: 'closed' });
export const historyLocalInput = defineProtocolObject(localInput, { policy: 'closed' });

export async function exportHistory(input: ReturnType<typeof historyExportInput.parse>, context: PluginInvocationContext) {
    await settleAdmittedHistoryWork(input.siteId, context.signal);
    return mutateHistory(input.siteId, context, async () => {
        await readSite(input.siteId, context, input.expectedMachineId);
        if (!SEO_HISTORY_ORDER.includes(input.table as SeoHistoryTable)) throw new PluginError({ code: 'seo_history_table_invalid' });
        return exportSiteHistoryPage(await openSeoDatabase(context), input.siteId, input.table as SeoHistoryTable,
            input.after, context.signal);
    });
}

type HistoryImport = ReturnType<typeof historyImportLocalInput.parse>;
type ImportProgress = { revision: number; finished: boolean };

function updateHistoryImport(input: HistoryImport, context: PluginInvocationContext, phase: 'begin' | 'page' | 'finish',
    apply: () => Promise<void>) {
    return mutateHistory(input.siteId, context, async () => {
        await readSite(input.siteId, context, input.expectedMachineId);
        const key = historyImportProgressKey(input.siteId);
        return context.services.storage.daemon.transaction(async tx => {
            const progress = await tx.get<ImportProgress>(key);
            if (progress?.revision === input.revision) {
                if (progress.finished || phase === 'begin') return { ok: true };
            } else if (phase !== 'begin' || (progress && progress.revision > input.revision)) {
                throw new PluginError({ code: 'placement_conflict' });
            }
            // Record the revision only after the SQLite effect succeeds. An interrupted begin
            // can clear again before any page is admitted, and a replay cannot clear a started revision.
            await apply();
            if (phase !== 'page') await tx.set(key, { revision: input.revision, finished: phase === 'finish' });
            return { ok: true };
        }, { signal: context.signal });
    });
}

export function beginHistoryImport(input: HistoryImport, context: PluginInvocationContext) {
    return updateHistoryImport(input, context, 'begin', () => deleteSiteHistory(input.siteId, context));
}

export function importHistory(input: ReturnType<typeof historyImportInput.parse>, context: PluginInvocationContext) {
    return updateHistoryImport(input, context, 'page', async () => {
        await importGrowthHistoryPage(await openSeoDatabase(context), input.siteId,
            input.rows.map(row => growthRowSchema.parse(row)), context.signal);
    });
}

export function finishHistoryImport(input: HistoryImport, context: PluginInvocationContext) {
    return updateHistoryImport(input, context, 'finish', async () => {
        await finalizeGrowthHistoryImport(await openSeoDatabase(context), input.siteId, context.signal);
    });
}
