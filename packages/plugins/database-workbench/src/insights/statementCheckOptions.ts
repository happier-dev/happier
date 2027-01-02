import { PluginError, type DefinePluginInput } from '@happier-dev/plugin-sdk';
import {
    DatabaseOperationResultV1Schema, DatabaseTargetV1Schema, DatabaseTargetsListResultV1Schema,
} from '@happier-dev/plugin-sdk/database';
import { defineProtocolJsonValue, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { databaseActionLocalIdV1, DATABASE_PLUGIN_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol/v1';

import { STATEMENTS_BY_TOTAL_TIME } from './presentation.js';
import { canCheckDatabaseStatement } from './statementCheckSource.js';

const targetType = { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'statement-check-target' } as const;
const statementType = { pluginId: DATABASE_PLUGIN_ID_V1, localId: 'statement-check-statement' } as const;
const targetTitle = { key: 'plugins.database.section.title', fallback: 'Databases' };
const statementTitle = { key: 'plugins.database.insights.statements', fallback: 'Statements' };
const targetOptions = 'statement-check-target-options';
const statementOptions = 'statement-check-statement-options';
const statementKey = defineProtocolString({ minLength: 1 });
const failureDetails = defineProtocolJsonValue();
const statementReading = { op: 'eq', path: 'operation', value: 'statement.mean_time' } as const;

export const statementCheckInputFields = [
    { path: 'target', title: targetTitle, widget: 'select', inputType: targetType, allowCustomValue: true, visibleWhen: statementReading },
    { path: 'statementKey', title: statementTitle, widget: 'select', inputType: statementType, optionsDraftDependencies: ['target'], visibleWhen: statementReading },
] as const;

export const statementCheckInputTypes = {
    [targetType.localId]: { title: targetTitle, semantic: 'databaseStatementCheckTarget', valueSchema: DatabaseTargetV1Schema.jsonSchema, options: { resource: targetOptions } },
    [statementType.localId]: { title: statementTitle, semantic: 'databaseStatementCheckStatement', valueSchema: statementKey.jsonSchema, options: { resource: statementOptions } },
} satisfies NonNullable<DefinePluginInput['inputTypes']>;

type OptionRead = NonNullable<DefinePluginInput['resources']>[string];
type Read = Extract<OptionRead, { source: 'dynamic' }>['runtime']['read'];

function optionsResource(read: Read) {
    return {
        source: 'dynamic', kind: 'config', scope: 'global', execution: { target: 'daemon' }, contentType: 'application/json',
        runtime: { read, observe: () => ({ dispose() {} }) },
    } satisfies OptionRead;
}

async function readDatabaseOptionAction(
    readAction: Parameters<Read>[0]['readAction'],
    action: typeof DATABASE_TARGETS_LIST_ACTION_ID_V1 | typeof DATABASE_STATS_READ_ACTION_ID_V1,
    input: Parameters<typeof readAction>[1],
    signal: AbortSignal,
) {
    const result = await readAction({ pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(action) }, input, { signal });
    if (result.ok) return result.result;
    const details = failureDetails.safeParse(result.details);
    throw new PluginError({ code: result.errorCode, message: result.error, effectAttempted: result.effectAttempted, failureCause: result.failureCause,
        ...(details.success ? { details: details.data } : {}) });
}

export const statementCheckOptionResources = {
    [targetOptions]: optionsResource(async ({ query, signal, readAction }) => {
        const page = DatabaseTargetsListResultV1Schema.parse(await readDatabaseOptionAction(readAction, DATABASE_TARGETS_LIST_ACTION_ID_V1, {
            scope: { kind: 'catalog', ...(query?.cursor ? { cursor: query.cursor } : {}) },
        }, signal));
        return JSON.stringify({
            options: page.targets.filter(({ target }) => canCheckDatabaseStatement(target)).map(({ target, label }) => ({ value: target, label })),
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        });
    }),
    [statementOptions]: optionsResource(async ({ query, signal, readAction }) => {
        const target = DatabaseTargetV1Schema.parse(query?.draftInput?.target);
        const request = STATEMENTS_BY_TOTAL_TIME;
        const offset = query?.cursor === undefined ? (request.selection.page.offset ?? 0) : Number(query.cursor);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new PluginError({ code: 'invalid_payload' });
        const result = DatabaseOperationResultV1Schema.parse(await readDatabaseOptionAction(readAction, DATABASE_STATS_READ_ACTION_ID_V1, {
            operation: 'stats.read',
            target,
            request: { ...request, selection: { ...request.selection, page: { ...request.selection.page, offset } } },
        }, signal));
        if (!result.ok) throw new PluginError({ code: result.code });
        if (result.operation !== 'stats.read' || result.observation.group !== 'statements') throw new PluginError({ code: 'series_unavailable' });
        const { observation } = result;
        if (observation.status === 'unavailable') throw new PluginError({ code: observation.reason });
        const continuation = observation.completeness.complete ? undefined : observation.completeness.continuation;
        return JSON.stringify({
            options: observation.data.map(({ key, shape }) => ({ value: key, label: shape || key })),
            ...(continuation?.kind === 'stats' ? { nextCursor: String(continuation.offset) } : {}),
        });
    }),
} satisfies NonNullable<DefinePluginInput['resources']>;
