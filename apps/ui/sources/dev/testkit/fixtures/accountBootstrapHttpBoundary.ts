import { MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, ManagedMachineSignInOccurrencesV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { managedMachineActionEndpointPathV1, ManagedMachineActionOutputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, AccountApiTokensListActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, AccountDirectoryHomesResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { MachinePoolListOutputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { AccountPetListResponseV1Schema } from '@happier-dev/protocol/pets/accountLibrary';
import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentsListActionInputV1Schema,
    PluginAvailabilityIntentsListActionOutputV1Schema,
    PluginAvailabilityMaterializationsReadActionOutputV1Schema,
} from '@happier-dev/protocol/plugins/availability';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import {
    AccountEncryptionMigrateBlockersResponseSchema,
    AccountEncryptionMigrateCollectionRowInventorySchema,
    AccountEncryptionMigratePluginRecordsSchema,
    AccountEncryptionMigratePrivateLabelInventoryV1Schema,
    AccountEncryptionMigrateSettingsHistoryInventoryPageSchema,
    AccountEncryptionMigrateTodosInventoryResponseSchema,
} from '@happier-dev/protocol/account/encryptionMigrate';
import { DiscussionAccountEncryptionInventoryV1Schema } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { SESSION_FOLLOW_RULES_ROUTE_V1, ListSessionFollowRulesResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { WORKSPACE_EXECUTION_CONFIG_ROUTE_V1, WorkspaceExecutionConfigListResponseV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { PROJECT_TRUST_ROUTE_V1, ProjectTrustListResponseV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, ProfileRowsListResponseV1Schema, ProfileReferenceGuardReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, NotificationChannelCatalogReadResponseV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
    ConnectedPresentationRowReadResponseV1Schema, ConnectedAcknowledgementsRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { AccountSettingsV2HistoryListResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { TaskResourcesListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { FeedResponseSchema } from '@/sync/domains/social/feedTypes';
import type { KvListResponse } from '@/sync/api/account/apiKv';
import { CHANGES_AFTER_CURSOR_HTTP_HEADER, ChangesResponseSchema, CurrentCursorResponseSchema } from '@happier-dev/protocol/changes';
import {
    ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION,
    parseAccountStoredContentCompatibilityHttpHeadersV1,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { HomeGovernanceGetInputV1Schema } from '@happier-dev/protocol/home/governance/actionsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';


/** Explicit empty-Account fixtures only; callers resolve the Home and apply their overrides first. */
export function createEmptyAccountBootstrapHttpResponse(path: string, init?: RequestInit): Response | null {
    const pathname = path.split('?')[0];
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'GET') {
        if (pathname === '/v1/account/saved-secrets/resources/materials') {
            return Response.json(SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [] }));
        }
        if (pathname === '/v1/account/saved-secrets/resources') {
            return Response.json(SharedSavedSecretListOutputV1Schema.parse({ resources: [] }));
        }
        if (pathname === '/v2/cursor') return Response.json(CurrentCursorResponseSchema.parse({ cursor: 0, changesFloor: 0 }));
        if (pathname === '/v2/changes') {
            const headers = new Headers(init?.headers);
            const afterHeader = headers.get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
            const compatibility = parseAccountStoredContentCompatibilityHttpHeadersV1(Object.fromEntries(headers));
            const supportsSessionAccessWitness = compatibility.status === 'valid'
                && compatibility.declaration.protocolVersion >= ACCOUNT_STORED_CONTENT_SESSION_ACCESS_WITNESS_PROTOCOL_VERSION;
            const nextCursor = 0;
            return Response.json(ChangesResponseSchema.parse({
                changes: [],
                nextCursor,
                ...(supportsSessionAccessWitness
                    ? { full: false, sessionAccessWitness: { v: 1, throughCursor: nextCursor, entries: [] } }
                    : {}),
            }), {
                ...(afterHeader === null ? {} : { headers: { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: afterHeader } }),
            });
        }
        if (pathname === '/v1/tasks') return Response.json(TaskResourcesListResponseV1Schema.parse({ tasks: [] }));
        if (pathname === '/v1/kv') return Response.json({ items: [] } satisfies KvListResponse);
        if (pathname === '/v1/machines') return Response.json([] satisfies FetchedMachineRow[]);
        if (pathname === MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1) return Response.json(ManagedMachineSignInOccurrencesV1Schema.parse({ occurrences: [] }));
        if (pathname === '/v3/automations') return Response.json(AutomationDefinitionListResponseSchema.parse({ automations: [], nextCursor: null }));
        if (pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
        if (pathname === '/v1/feed') return Response.json(FeedResponseSchema.parse({ items: [], hasMore: false }));
        if (pathname === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
        if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
            return Response.json(V2SessionListResponseSchema.parse({
                sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
            }));
        }
        if (pathname === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
        if (pathname === '/v2/session-organization') {
            return Response.json(SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
                schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 0,
                pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
            } }));
        }
        if (pathname === '/v1/account/pets') {
            return Response.json(AccountPetListResponseV1Schema.parse({ ok: true, pets: [] }));
        }
    }
    if (method === 'POST') {
        if (pathname === '/v1/home/governance/get') {
            const input = HomeGovernanceGetInputV1Schema.safeParse(typeof init?.body === 'string' ? JSON.parse(init.body) : {});
            if (input.success && input.data.projection === 'session_defaults') {
                return Response.json(HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }));
            }
        }
        // Optional Account material uses the same empty inventory through bulk reads.
        if (pathname === '/v1/kv/bulk') return Response.json({ values: [] });
        // Ordinary Machine input admission reads its managed association; an empty Account has none.
        if (pathname === managedMachineActionEndpointPathV1('machines.managed.list')) {
            return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
        }
        if (pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
            return Response.json(ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', rows: [], coverage: 'complete' }));
        }
        if (pathname === '/v2/sessions/query') {
            return Response.json(SessionListQueryResponseV1Schema.parse({
                sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
            }));
        }
        if (pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            // A Home answers a plugin read by name even when this Account has nothing stored for it.
            const named = PluginAvailabilityIntentsListActionInputV1Schema.parse(JSON.parse(String(init?.body ?? '{}'))).pluginIds ?? [];
            return Response.json(PluginAvailabilityIntentsListActionOutputV1Schema.parse({
                availabilityCursor: 0, pluginIds: [], failedPluginIds: [],
                intentReads: named.map(pluginId => ({ pluginId, response: { availabilityCursor: 0, hostingCapability: { enabled: false },
                    intent: null, release: null, packageAssets: [], uiArtifacts: [] } })),
            }));
        }
        if (pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            return Response.json(PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({ availabilityCursor: 0, snapshots: [] }));
        }
    }
    return null;
}

/** Empty conversion census with initialized empty catalogs; no retained-source initialization is needed. */
export function createEmptyAccountMigrationCensusHttpResponse(path: string, init?: RequestInit): Response | null {
    const pathname = path.split('?')[0];
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && pathname === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) {
        return Response.json(AccountApiTokensListActionOutputV1Schema.parse({ tokens: [] }));
    }
    if (method === 'POST' && pathname === machinePoolActionEndpointPathV1('machines.pools.list')) {
        return Response.json(MachinePoolListOutputV1Schema.parse({ pools: [] }));
    }
    if (method === 'POST' && pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
        return Response.json(ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }));
    }
    if (method === 'POST' && pathname === `${PROJECT_TRUST_ROUTE_V1}/list`) {
        return Response.json(ProjectTrustListResponseV1Schema.parse({ rows: [] }));
    }
    if (method !== 'GET') return null;
    if (pathname === ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1) {
        return Response.json(AccountDirectoryHomesResponseV1Schema.parse({ v: 1, homes: [], preferredHomeServerIdentityId: null }));
    }
    if (pathname === '/v1/account/encryption/migrate/blockers') {
        return Response.json(AccountEncryptionMigrateBlockersResponseSchema.parse({ pets: false, pluginWebhooks: false, linkedArtifactIds: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/plugin-records/inventory') {
        return Response.json(AccountEncryptionMigratePluginRecordsSchema.parse({ settings: [], storage: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/collections/inventory') {
        return Response.json(AccountEncryptionMigrateCollectionRowInventorySchema.parse({ items: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/todos/inventory') {
        return Response.json(AccountEncryptionMigrateTodosInventoryResponseSchema.parse({ items: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/private-labels/inventory') {
        return Response.json(AccountEncryptionMigratePrivateLabelInventoryV1Schema.parse({ items: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/managed-machine-presets/inventory') {
        return Response.json(ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema.parse({ presets: [], snapshots: [] }));
    }
    if (pathname === '/v1/account/encryption/migrate/discussions/inventory') {
        return Response.json(DiscussionAccountEncryptionInventoryV1Schema.parse({ items: [] }));
    }
    if (pathname === SESSION_FOLLOW_RULES_ROUTE_V1) return Response.json(ListSessionFollowRulesResponseV1Schema.parse({ rules: [] }));
    if (pathname === WORKSPACE_EXECUTION_CONFIG_ROUTE_V1) return Response.json(WorkspaceExecutionConfigListResponseV1Schema.parse({ rows: [] }));
    if (pathname === PROFILE_ROWS_ROUTE_V1) return Response.json(ProfileRowsListResponseV1Schema.parse({
        status: 'listed', rows: [], nextCursor: null, complete: true,
        referenceGuardRevision: 'absent', transferControl: { status: 'absent' }, diagnostics: [],
    }));
    if (pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json(ProfileReferenceGuardReadResponseV1Schema.parse({ status: 'ready', revision: 'absent' }));
    if (pathname === PROFILE_TRANSFER_ROUTE_V1) return Response.json(ProfileTransferRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) return Response.json(PromptLibraryRowsListResponseV1Schema.parse({
        status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: null })),
    }));
    if (pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'deleted', revision: 1 }));
    if (pathname === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return Response.json(McpServerCatalogRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations` || pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
        return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'absent' }));
    }
    if (pathname === REMOTE_HOST_ROWS_ROUTE_V1) return Response.json(RemoteHostCatalogRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === NOTIFICATION_CHANNELS_ROUTE_V1) return Response.json(NotificationChannelCatalogReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) return Response.json(ConnectedPresentationRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) return Response.json(ConnectedAcknowledgementsRowReadResponseV1Schema.parse({ status: 'absent' }));
    if (pathname === '/v1/account/encryption/migrate/settings-history/inventory') {
        return Response.json(AccountEncryptionMigrateSettingsHistoryInventoryPageSchema.parse({ items: [], nextBeforeVersion: null }));
    }
    if (pathname === '/v2/account/settings/history') return Response.json(AccountSettingsV2HistoryListResponseSchema.parse({ snapshots: [] }));
    return null;
}
