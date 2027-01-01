import { PluginError } from '@happier-dev/plugin-sdk';
import { databaseActionOperationClass, databaseActionLocalIdV1, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
    DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CONNECTION_RESOURCE_ID_V1,
    DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1,
    DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_TARGETS_FORGET_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1,
    DatabaseConnectionProvisionReadOnlyInputV1Schema, DatabaseAccessSetInputV1ProtocolSchema, DatabaseTargetsConnectInputV1Schema, DatabaseTargetsForgetInputV1ProtocolSchema, type DatabaseActionIdV1,
} from '@happier-dev/database-protocol';
import {
    DatabaseSourcePlacementResultV1Schema, DatabaseStatementReadSavedQueryInputV1Schema, SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1,
    SavedDatabaseQueryRefV1Schema, type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import {
    DatabaseTargetsListInputV1Schema, DatabaseTargetsListResultV1Schema, DatabaseTargetV1Schema, type DatabaseOperationClassV1, type DatabaseOperationInputV1, type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    projectNativeJsonValueForTransport,
} from '@happier-dev/plugin-sdk/protocol';
import type { AccountDataContext } from './accountDataContext.js';
import {
    SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1,
    SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1,
} from './actionIdsSavedQueries.js';
import { DATABASE_CHECKOUT_SAVED_TARGETS_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_PROVISION_READ_ONLY_ACTION_LOCAL_ID_V1,
    DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_UNSHARE_IN_APP_ACTION_LOCAL_ID_V1 } from './actionIdsDatabaseConnections.js';
import {
    admitConnection, connectionActionContext, connectionOriginMachine, connectionScopeForSave, connectionPlacement, databaseConnectionId, databaseConnections,
    listCheckoutDatabaseConnections, originPlacement, ownedConnection, readConnectionSavedSecretAction, readSavedConnectionPlacement,
} from './connectionRecords.js';
import { isPresentReadOnlySetup, ownedPreparedReadOnlyConnection } from './connectionReadOnlyShare.js';
import { projectDatabaseDescriptor, projectDatabaseTargetsList } from './descriptor.js';
import { databaseOperationActions } from './operationActions.js';
import { listSavedCatalogue, verifySavedDatabaseQueryAction } from './savedCatalogue.js';
import {
    deleteSavedDatabaseQueryAction, deprecateSavedDatabaseQueryAction, listSavedDatabaseQueriesAction, readSavedDatabaseQueryAction,
    readSavedDatabaseQueryAccessRefusal, readSavedDatabaseQueryConnectionRef, resolveSavedDatabaseQueryStatementForRequester, savedDatabaseQueries, saveSavedDatabaseQueryAction, shareSavedDatabaseQueryAction, unshareSavedDatabaseQueryAction,
} from './savedQueries.js';
import { existingLoginReview, saveExistingConnectionLogin } from './shareConnectionLogin.js';
import { shareDatabaseConnectionReadOnlyInAppAction, unshareDatabaseConnectionInAppAction } from './shareConnectionReadOnlyInApp.js';
import { DATABASE_ACCOUNT_STORAGE_ACCESS_ID } from './storageAccess.js';
import { isSavedConnectionTarget } from './targetIdentity.js';

/** Work that reads or changes only what the person saved: the App does it itself. */
const answeredInApp = {
    [DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1]: readConnectionSavedSecretAction,
    [SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1]: readSavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1]: listSavedDatabaseQueriesAction,
    [SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1]: saveSavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1]: shareSavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1]: unshareSavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1]: verifySavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1]: deprecateSavedDatabaseQueryAction,
    [SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1]: deleteSavedDatabaseQueryAction,
};
const targetsList = databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1);
const targetsConnect = databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1);
const targetsForget = databaseActionLocalIdV1(DATABASE_TARGETS_FORGET_ACTION_ID_V1);
const accessSet = databaseActionLocalIdV1(DATABASE_ACCESS_SET_ACTION_ID_V1);
const rowOnly: readonly string[] = [DATABASE_ACCESS_READ_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1].map(databaseActionLocalIdV1);
const operations = new Map<string, DatabaseActionIdV1>(Object.values(databaseOperationActions).map(({ id }) => [databaseActionLocalIdV1(id), id]));
const insightActions = [DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
    DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1].map(databaseActionLocalIdV1);

const text = defineProtocolString({ minLength: 1 });
const drop = { policy: 'additive-open/drop' } as const;
const closed = { policy: 'closed' } as const;
const flag = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const inputSchema = defineProtocolObject({
    actionId: text.optional(),
    resourceId: text.optional(),
    /** The request's own input; the Action it belongs to parses it. */
    input: defineProtocolJsonValue(),
    computer: defineProtocolObject({ machineId: text, installationId: text, serverIdentityId: text.optional() }, drop),
    agentCaller: flag.optional(),
    authority: defineProtocolUnion([defineProtocolLiteral('present_user'), defineProtocolLiteral('account_automation')]).optional(),
}, drop);
const resultSchema = defineProtocolUnion([
    defineProtocolObject({
        rows: defineProtocolArray(defineProtocolObject({ collectionId: text, rowId: text, ownerAccountId: text.optional() }, closed)).optional(),
        secrets: defineProtocolArray(text).optional(),
        queries: defineProtocolArray(text).optional(),
    }, closed),
    defineProtocolObject({ result: defineProtocolJsonValue() }, closed),
]);
type Named = ReturnType<typeof resultSchema.parse>;
const nothing: Named = {};
type Computer = ReturnType<typeof inputSchema.parse>['computer'];
type RequestContext = AccountDataContext & Readonly<{ chosenMachine: Computer }>;

/** An own row goes by its id, a row somebody shared by its owner too. */
const address = (collectionId: string, rowId: string, ownerAccountId: string, accountId: string) => (
    { collectionId, rowId, ...(ownerAccountId === accountId ? {} : { ownerAccountId }) });

/** A connection that runs on another computer is refused by the asked one, which then needs no login. */
const runsOn = (placement: Partial<Computer> | undefined, computer: Computer) => (
    placement?.machineId === computer.machineId && placement.installationId === computer.installationId);

async function nameConnection(target: DatabaseTargetV1, accountId: string, context: RequestContext, login: DatabaseOperationClassV1 | undefined) {
    if (!isSavedConnectionTarget(target)) return undefined;
    const connection = connectionActionContext(context);
    // What the connection's rules refuse ends here, so its login never leaves the App.
    const { value, savedSecretRef } = await admitConnection(target, login ?? 'read', connection);
    return { rows: [address(databaseConnections.id, target.connectionId, target.ownerAccountId, accountId)],
        ...(login && value && runsOn(connectionPlacement(value, connection), context.chosenMachine) ? { secrets: [savedSecretRef] } : {}) };
}

async function nameRequestData({ actionId, resourceId, input, computer, agentCaller, authority }: ReturnType<typeof inputSchema.parse>,
    { accountScope, services: { storage }, signal, invokedAtMs }: PluginAccountActionContext): Promise<Named> {
    const accountId = accountScope?.accountId;
    if (!accountId) return nothing;
    const context: RequestContext = { requesterAccount: { accountId }, chosenMachine: computer, signal, invokedAtMs, services: { storage },
        ...(agentCaller === undefined ? {} : { agentCaller }), ...(authority ? { authority } : {}) };
    // What an input schema refuses, the computer refuses in its own words.
    const answered = actionId === undefined ? undefined : answeredInApp[actionId as keyof typeof answeredInApp];
    if (answered) {
        const admitted = answered.inputSchema.safeParse(input);
        return admitted.success ? { result: projectNativeJsonValueForTransport(
            await answered.run(projectNativeJsonValueForTransport(admitted.data), context)) } : nothing;
    }
    if (actionId === DATABASE_CONNECTION_PROVISION_READ_ONLY_ACTION_LOCAL_ID_V1) {
        if (!isPresentReadOnlySetup(context)) return nothing;
        const provision = DatabaseConnectionProvisionReadOnlyInputV1Schema.safeParse(input);
        if (!provision.success) return nothing;
        const { row } = await ownedPreparedReadOnlyConnection(provision.data, context);
        return { rows: [{ collectionId: databaseConnections.id, rowId: row.rowId }],
            secrets: [row.value.savedSecretRef, provision.data.savedSecretRef] };
    }
    if (actionId === targetsList) {
        const listed = DatabaseTargetsListInputV1Schema.safeParse(input);
        if (!listed.success) return nothing;
        const { scope } = listed.data;
        if (scope.kind === 'connection') return await nameConnection(scope, accountId, context, undefined) ?? nothing;
        if (scope.kind === 'session') return { queries: [databaseConnections.id] };
        if (scope.kind === 'catalog') {
            if (scope.content === 'savedQueries') return { queries: [savedDatabaseQueries.id] };
            if (scope.teamId || scope.projectKey || scope.cursor) return { queries: [databaseConnections.id] };
        }
        // Another person's computer never lists the asker's linked Environments; the page says so as before.
        return scope.kind === 'catalog' ? { result: projectDatabaseTargetsList(await listSavedCatalogue(scope, accountId, context,
            async () => ({ targets: [], completeness: { complete: false, reason: 'transport_unproven' } }))) } : nothing;
    }
    if (actionId === targetsConnect) {
        const connect = DatabaseTargetsConnectInputV1Schema.safeParse(input);
        if (!connect.success) return nothing;
        const { savedSecretRef, target } = connect.data;
        const scope = connectionScopeForSave(connect.data.scope, computer.serverIdentityId);
        const originMachine = connectionOriginMachine(scope, computer);
        const rowId = databaseConnectionId(scope, savedSecretRef, target, originMachine);
        return { rows: [{ collectionId: databaseConnections.id, rowId }],
            ...(runsOn(originPlacement(scope, originMachine), computer) ? { secrets: [savedSecretRef] } : {}) };
    }
    if (actionId === accessSet || actionId === targetsForget) {
        const administration = (actionId === accessSet ? DatabaseAccessSetInputV1ProtocolSchema : DatabaseTargetsForgetInputV1ProtocolSchema).safeParse(input);
        if (!administration.success) return nothing;
        const { target } = administration.data;
        if (target.kind !== 'connection') return nothing;
        const { row: { value } } = await ownedConnection(target, context);
        const rows = [{ collectionId: databaseConnections.id, rowId: target.connectionId }];
        // Forget needs both logins only if it can retire a Team login here.
        return actionId === targetsForget && value.teamReadSecretRef && runsOn(connectionPlacement(value, context), computer)
            ? { rows, secrets: [value.savedSecretRef, value.teamReadSecretRef] } : { rows };
    }
    const saved = DatabaseStatementReadSavedQueryInputV1Schema.safeParse(input);
    if (saved.success) {
        const { savedQuery } = saved.data;
        try {
            const { connectionRef } = await resolveSavedDatabaseQueryStatementForRequester(saved.data, context);
            const named = await nameConnection({ kind: 'connection', ...connectionRef }, accountId, context,
                saved.data.subscriptionId ? undefined : 'read');
            return { ...named, rows: [address(savedDatabaseQueries.id, savedQuery.rowId, savedQuery.ownerAccountId, accountId), ...named?.rows ?? []] };
        } catch (error) {
            if (actionId === SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_LOCAL_ID_V1) {
                const refusal = readSavedDatabaseQueryAccessRefusal(error);
                if (refusal) return { result: refusal };
            }
            throw error;
        }
    }
    const fields = typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Readonly<Record<string, unknown>> : {};
    const target = DatabaseTargetV1Schema.safeParse(fields.target);
    if (!target.success || target.data.kind !== 'connection') return nothing;
    const operation = actionId === undefined ? undefined : operations.get(actionId);
    const access = operation ? databaseActionOperationClass(operation, input as DatabaseOperationInputV1) : 'read';
    // An open page holds its connection there; only a new one needs the login again.
    if (operation && fields.subscriptionId !== undefined && access === 'read') {
        return target.data.ownerAccountId === accountId ? nothing : await nameConnection(target.data, accountId, context, undefined) ?? nothing;
    }
    return await nameConnection(target.data, accountId, context, resourceId === undefined && rowOnly.includes(actionId!) ? undefined : access) ?? nothing;
}

/** For a computer that can't open the person's Account: what a request needs of their connections and saved queries. */
export const databaseRequestDataActions = {
    [SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1.localId]: {
        title: { key: 'plugins.database.actions.queries.connection-placement', fallback: 'Read saved query connection placement' },
        dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
        scopes: ['global'], surfaces: ['ui', 'agent', 'mcp', 'plugin'],
        hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
        execution: { target: 'account', account: { artifactId: 'database-account-runtime', exportName: 'activate' }, invokingUi: true },
        inputSchema: SavedDatabaseQueryRefV1Schema,
        resultSchema: DatabaseSourcePlacementResultV1Schema,
        async run(ref: SavedDatabaseQueryRefV1, { accountScope, services: { storage }, signal, invokedAtMs }: PluginAccountActionContext) {
            if (!accountScope) throw new PluginError({ code: 'database_target_unavailable' });
            const context: AccountDataContext = { requesterAccount: { accountId: accountScope.accountId }, services: { storage }, signal, invokedAtMs };
            const connectionRef = await readSavedDatabaseQueryConnectionRef(ref, context);
            return readSavedConnectionPlacement(connectionRef, context);
        },
    },
    [DATABASE_CONNECTION_SHARE_READ_ONLY_IN_APP_ACTION_LOCAL_ID_V1]: shareDatabaseConnectionReadOnlyInAppAction,
    [DATABASE_CONNECTION_UNSHARE_IN_APP_ACTION_LOCAL_ID_V1]: unshareDatabaseConnectionInAppAction,
    [DATABASE_CONNECTION_SHARE_LOGIN_IN_APP_ACTION_LOCAL_ID_V1]: {
        ...existingLoginReview,
        changesAccount: true,
        surfaces: ['ui', 'plugin'],
        scopes: ['global'],
        personOnly: true,
        hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
        execution: { target: 'account', account: { artifactId: 'database-account-runtime', exportName: 'activate' }, invokingUi: true },
        async run(input: ReturnType<typeof existingLoginReview.inputSchema.parse>, context: PluginAccountActionContext) {
            if (!context.ui || context.accountScope?.accountId !== input.target.ownerAccountId) {
                throw new PluginError({ code: 'database_target_unavailable' });
            }
            return saveExistingConnectionLogin(input, { services: context.services, signal: context.signal, invokedAtMs: context.invokedAtMs });
        },
    },
    [DATABASE_CHECKOUT_SAVED_TARGETS_ACTION_LOCAL_ID_V1]: {
        title: { key: 'plugins.database.catalogue.title', fallback: 'Databases' },
        surfaces: ['ui', 'plugin'],
        scopes: ['global'],
        personOnly: true,
        dangerLevel: 'safe',
        readOnly: true,
        hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
        execution: { target: 'account', account: { artifactId: 'database-account-runtime', exportName: 'activate' }, invokingUi: true },
        inputSchema: DatabaseTargetsListInputV1Schema,
        resultSchema: DatabaseTargetsListResultV1Schema,
        async run({ scope }: ReturnType<typeof DatabaseTargetsListInputV1Schema.parse>, context: PluginAccountActionContext) {
            // Account Actions may run on a Machine. Only the invoking App receives the saved list.
            if (!context.ui) return { targets: [], completeness: { complete: false as const, reason: 'transport_unproven' as const } };
            const accountId = context.accountScope?.accountId;
            if (scope.kind !== 'worktree' || !accountId || scope.accountId !== accountId) {
                throw new PluginError({ code: 'database_target_unavailable' });
            }
            const saved = await listCheckoutDatabaseConnections(scope, {
                requesterAccount: { accountId }, agentCaller: false, authority: 'present_user',
                services: { storage: context.services.storage }, signal: context.signal, invokedAtMs: context.invokedAtMs,
            });
            return { targets: saved.targets.map(projectDatabaseDescriptor), completeness: saved.completeness };
        },
    },
    'request-data': {
        title: 'Name the saved connections and queries a request needs',
        description: 'The App runs this itself before a request to another computer.',
        surfaces: ['plugin'],
        scopes: ['global'],
        dangerLevel: 'safe',
        hostAccess: [DATABASE_ACCOUNT_STORAGE_ACCESS_ID],
        execution: { target: 'account', account: { artifactId: 'database-account-runtime', exportName: 'activate' }, invokingUi: true, requestDataFor: {
            actions: [...Object.keys(answeredInApp), SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_PROVISION_READ_ONLY_ACTION_LOCAL_ID_V1, targetsList, targetsConnect, targetsForget, accessSet, ...rowOnly, ...operations.keys(), ...insightActions],
            resources: [DATABASE_CONNECTION_RESOURCE_ID_V1],
        } },
        inputSchema,
        resultSchema,
        run: nameRequestData,
    },
} as const;
