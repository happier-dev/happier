import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject,
    defineProtocolString, defineProtocolUnion, growthRowKindSchema, growthRowSchema, HAPPIER_CLOUD_TERMS_VERSION,
    type GrowthPlacementDestination, type GrowthPlacementResult, type GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { deleteSiteHistory, openSeoDatabase } from './database.js';
import { exportSiteHistoryPage, finalizeGrowthHistoryImport, importGrowthHistoryPage,
    SEO_HISTORY_ORDER, type SeoHistoryTable } from './growthHistoryTransfer.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { readSite, saveInputForSite } from './sites.js';

const text = defineProtocolString({ minLength: 1 });
const localInput = { siteId: text, expectedMachineId: text };
export const moveSiteInput = defineProtocolObject({ siteId: text, destination: defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('cloud') }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('machine'), machineId: text }, { policy: 'closed' }),
]), termsAcceptance: defineProtocolObject({ version: defineProtocolLiteral(HAPPIER_CLOUD_TERMS_VERSION) },
    { policy: 'closed' }).optional() }, { policy: 'closed' });
export const historyExportInput = defineProtocolObject({ ...localInput, table: text,
    after: defineProtocolUnion([text, defineProtocolLiteral(null)]) }, { policy: 'closed' });
export const historyImportInput = defineProtocolObject({ ...localInput,
    rows: defineProtocolArray(defineProtocolJsonValue()) }, { policy: 'closed' });
export const historyLocalInput = defineProtocolObject(localInput, { policy: 'closed' });
const exportResultSchema = defineProtocolObject({ rows: defineProtocolArray(defineProtocolJsonValue()),
    nextCursor: defineProtocolUnion([defineProtocolString(), defineProtocolLiteral(null)]) }, { policy: 'closed' });

function admitted<T extends GrowthPlacementResult>(result: T): Extract<T, { ok: true }> {
    if (!result.ok) throw new PluginError({ code: result.error });
    return result as Extract<T, { ok: true }>;
}

function localRef(localId: string) { return { pluginId: SEO_PLUGIN_ID, localId }; }

async function localAction(context: PluginAccountActionContext, machineId: string, localId: string, input: JsonValue) {
    const result = await context.services.actions.execute(localRef(localId), input,
        { signal: context.signal, machineId });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    return result;
}

async function requireLocalMachine(siteId: string, expectedMachineId: string, context: PluginInvocationContext) {
    const { value: site } = await readSite(siteId, context, true);
    if (site.homeMachineId !== expectedMachineId || context.chosenMachine?.machineId !== expectedMachineId) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: expectedMachineId } });
    }
    return site;
}

export async function exportHistory(input: ReturnType<typeof historyExportInput.parse>, context: PluginInvocationContext) {
    await requireLocalMachine(input.siteId, input.expectedMachineId, context);
    if (!SEO_HISTORY_ORDER.includes(input.table as SeoHistoryTable)) throw new PluginError({ code: 'seo_history_table_invalid' });
    return exportSiteHistoryPage(await openSeoDatabase(context), input.siteId, input.table as SeoHistoryTable,
        input.after, context.signal);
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

/** The Account action is the sole placement and trigger reconciliation caller for a site move. */
export async function moveSite(input: ReturnType<typeof moveSiteInput.parse>, context: PluginAccountActionContext) {
    const { value: site } = await readSite(input.siteId, context);
    const placement = context.services.growthPlacement;
    if (!placement) throw new PluginError({ code: 'growth_placement_unavailable' });
    const destination: GrowthPlacementDestination = input.destination;
    if (destination.kind === 'machine' && destination.machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_move_machine_unsupported' });
    }
    let current = await placement.read(site.id, { signal: context.signal });
    if (!current) {
        current = admitted(await placement.create(site.id, { kind: 'machine', machineId: site.homeMachineId },
            { signal: context.signal }));
    }
    if (current.placement.kind !== 'moving' && current.placement.kind === destination.kind) {
        await localAction(context, site.homeMachineId, SEO_ACTION_IDS.siteSave,
            saveInputForSite(site, site.homeMachineId));
        return current;
    }
    const originalRevision = current.placement.kind === 'moving' ? current.revision - 1 : current.revision;
    const source = current.placement.kind === 'moving' ? current.placement.from : current.placement;
    if (current.placement.kind === 'moving') {
        if (current.placement.to.kind !== destination.kind || source.kind === destination.kind) {
            throw new PluginError({ code: 'placement_conflict' });
        }
    } else {
        current = admitted(await placement.move(site.id, originalRevision, destination, undefined,
            { signal: context.signal, termsAcceptance: input.termsAcceptance }));
    }
    if (current.placement.kind !== 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (destination.kind === 'cloud' && !current.placement.imported) {
        for (const table of SEO_HISTORY_ORDER) {
            let after: string | null = null;
            do {
                const page: { rows: readonly JsonValue[]; nextCursor: string | null } = exportResultSchema.parse(await localAction(context, site.homeMachineId,
                    SEO_ACTION_IDS.historyExport, { siteId: site.id, expectedMachineId: site.homeMachineId, table, after }));
                if (page.rows.length) {
                    const imported = await placement.importCloudPage(site.id, current.revision,
                        page.rows.map(row => growthRowSchema.parse(row)),
                        { signal: context.signal });
                    if (!imported.ok) throw new PluginError({ code: imported.error });
                }
                after = page.nextCursor;
            } while (after);
        }
        const finished = await placement.finishCloudImport(site.id, current.revision, { signal: context.signal });
        if (!finished.ok) throw new PluginError({ code: finished.error });
    }
    if (destination.kind === 'machine' && !current.placement.imported) {
        await localAction(context, site.homeMachineId, SEO_ACTION_IDS.historyImportBegin,
            { siteId: site.id, expectedMachineId: site.homeMachineId });
        for (const kind of growthRowKindSchema.options) {
            let afterId: string | undefined;
            const take = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
            for (;;) {
                const page = await placement.listSiteRows(site.id, kind, { take, ...(afterId ? { afterId } : {}) },
                    { signal: context.signal });
                if (!page.length) break;
                const rows: GrowthRow[] = page.map(row => growthRowSchema.parse(row));
                await localAction(context, site.homeMachineId, SEO_ACTION_IDS.historyImport,
                    { siteId: site.id, expectedMachineId: site.homeMachineId, rows });
                if (rows.length < take) break;
                afterId = rows.at(-1)!.id;
            }
        }
        await localAction(context, site.homeMachineId, SEO_ACTION_IDS.historyImportFinish,
            { siteId: site.id, expectedMachineId: site.homeMachineId });
    }
    const moved = admitted(await placement.move(site.id, originalRevision, destination,
        destination.kind === 'machine' ? { kind: 'machine', revision: originalRevision + 1 } : undefined,
        { signal: context.signal }));
    await localAction(context, site.homeMachineId, SEO_ACTION_IDS.siteSave,
        saveInputForSite(site, site.homeMachineId));
    return moved;
}

export async function readSitePlacement(input: Readonly<{ siteId: string }>, context: PluginAccountActionContext) {
    await readSite(input.siteId, context);
    const placement = context.services.growthPlacement;
    if (!placement) throw new PluginError({ code: 'growth_placement_unavailable' });
    return { placement: await placement.read(input.siteId, { signal: context.signal }) };
}
