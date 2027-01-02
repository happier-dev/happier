import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AutomationDefinitionDetailsRequestSchema, AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { WorkflowDefinitionListResultV1Schema, WorkflowDefinitionGetResultV1Schema, WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { workflowDefinitionPreviewStepsV1 } from '@happier-dev/protocol/workflows';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema, AccountSettingsV2UpdateRequestSchema, AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { parseToken } from '@/utils/auth/parseToken';
import { createPlainAccountEncryptionCurrentnessFixture } from './accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from './featureFixtures';
import { createWorkflowDefinitionFixture } from './workflowRunFixtures';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ChangesResponseSchema, CurrentCursorResponseSchema } from '@happier-dev/protocol/changes';
import { PushTokensResponseSchema, PushTokensRemoteAlertProjectionV2Schema } from '@happier-dev/protocol/push/pushTokenRegistration';
import { createPlainProjectAccountRowListFixture } from './projectAccountRows';
import { FeedResponseSchema } from '@/sync/domains/social/feedTypes';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import { createEmptyAccountBootstrapHttpResponse } from './accountBootstrapHttpBoundary';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, type ArtifactStoreBoundary } from '../harness/artifactStoreBoundary';
import { deriveArtifactKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createPlainMachineReadHttpResponseFixture } from './machineFixtures';
import { V2SessionListResponseSchema, type V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '../harness/sessionReadBatchHttpBoundary';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected fixture object');
    // HTTP fixture JSON is untyped; narrow only its object boundary here.
    return value as Record<string, unknown>;
}

/** External HTTP facts only; the real Artifact codec and Action admission run above this transport. */
export function createWorkflowActionHttpTransport(params: Readonly<{
    fixtureResponse: (actionId: string, input: Record<string, unknown>) => Promise<unknown>;
    accountId: () => string;
    automationDefinitions?: (url: URL, init?: RequestInit) => Promise<Response | undefined>;
    automationRuns?: (url: URL, init?: RequestInit) => Promise<Response>;
    machineRows?: () => readonly FetchedMachineRow[];
    sessionRows?: (accountId: string) => readonly V2SessionRecord[];
    /** The Home's Project census; the real row decoder and resolver producer run above it. */
    projectAccountRows?: () => Parameters<typeof createPlainProjectAccountRowListFixture>[0];
}>) {
    const base = createRootLayoutFeaturesResponse();
    const features = FeaturesResponseSchema.parse({ ...base,
        features: { ...base.features, workflows: { enabled: true }, automations: { ...base.features.automations, enabled: true } },
        capabilities: { ...base.capabilities, accountStoredContentCompatibility: { v: 1,
            minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1' } },
    });
    let artifacts: readonly Artifact[] = [];
    const settingsByAccount = new Map<string, ReturnType<typeof AccountSettingsV2GetResponseSchema.parse>>();
    let automations: ReturnType<typeof AutomationDefinitionListResponseSchema.parse> = { automations: [], nextCursor: null };
    const readFixtureResult = (value: unknown) => {
        const response = record(value);
        if (response.ok !== true) throw new Error(String(response.errorCode ?? 'fixture_request_failed'));
        return response.result;
    };
    const reply = async (actionId: string, input: Record<string, unknown>) => readFixtureResult(await params.fixtureResponse(actionId, input));
    const fetch: RuntimeFetch = async (url, init) => {
        const target = new URL(String(url));
        if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
        if (target.pathname === '/v1/features' || target.pathname === '/v1/features/authenticated') return json(features);
        const authorization = new Headers(init?.headers).get('authorization');
        let requestAccountId: string | null = null;
        try { requestAccountId = authorization?.startsWith('Bearer ') ? parseToken(authorization.slice(7)) : null; } catch { /* Invalid bearer remains unauthenticated. */ }
        if (!requestAccountId) return json({ error: 'Not authenticated' }, 401);
        if (params.sessionRows && (init?.method ?? 'GET') === 'GET') {
            const sessions = params.sessionRows(requestAccountId);
            if (target.pathname === '/v2/sessions' || target.pathname === '/v2/sessions/active') {
                return json(V2SessionListResponseSchema.parse({
                    sessions: sessions.filter(session => target.pathname !== '/v2/sessions/active' || session.active)
                        .map(createCompactSessionListRowFixture),
                    nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
                }));
            }
            const sessionMatch = /^\/v2\/sessions\/([^/]+)$/.exec(target.pathname);
            if (sessionMatch && sessionMatch[1] !== 'metadata-upgrades') {
                const session = sessions.find(row => row.id === decodeURIComponent(sessionMatch[1]!));
                return session ? json({ session }) : json({ error: 'not_found' }, 404);
            }
        }
        if (target.pathname === '/v1/account/profile') return json(AccountProfileSchema.parse({ id: requestAccountId }));
        if ((init?.method ?? 'GET') === 'GET' && target.pathname === '/v1/push-tokens') {
            return json(target.searchParams.get('projectionVersion') === '2'
                ? PushTokensRemoteAlertProjectionV2Schema.parse({ v: 2,
                    accountRemoteAlerts: { settingsVersion: settingsByAccount.get(requestAccountId)?.version ?? 1, status: 'disabled' }, tokens: [] })
                : PushTokensResponseSchema.parse({ tokens: [] }));
        }
        if ((init?.method ?? 'GET') === 'GET' && target.pathname === '/v1/feed') {
            return json(FeedResponseSchema.parse({ items: [], hasMore: false }));
        }
        if (target.pathname === '/v1/machines') return json(params.machineRows?.() ?? []);
        if (target.pathname === '/v2/cursor') return json(CurrentCursorResponseSchema.parse({ cursor: 0, changesFloor: 0 }));
        // This fixture advertises an empty Account feed. Its readers receive explicit Workflow
        // changes from the test; an absent route would spuriously force snapshot recovery.
        if (target.pathname === '/v2/changes') return json(ChangesResponseSchema.parse({ changes: [], nextCursor: 0 }));
        if (target.pathname === AUTHORING_MEMORY_ROUTE_V1) return json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
        if (target.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return json(createPlainProjectAccountRowListFixture(params.projectAccountRows?.()));
        if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
        if (target.pathname === '/v2/account/settings') {
            let settings = settingsByAccount.get(requestAccountId);
            if (!settings) {
                settings = AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {} }, version: 1 });
                settingsByAccount.set(requestAccountId, settings);
            }
            if (init?.method !== 'POST') return json(settings);
            const update = AccountSettingsV2UpdateRequestSchema.safeParse(JSON.parse(String(init.body)));
            if (!update.success || update.data.content?.t !== 'plain') return json({}, 400);
            if (update.data.expectedVersion !== settings.version) return json(AccountSettingsV2UpdateResponseSchema.parse({
                success: false, error: 'version-mismatch', currentVersion: settings.version, currentContent: settings.content,
            }));
            settings = { content: update.data.content, version: settings.version + 1 };
            settingsByAccount.set(requestAccountId, settings);
            return json(AccountSettingsV2UpdateResponseSchema.parse({ success: true, version: settings.version }));
        }
        if (target.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 0 }));
        // The Account's own Machines carry Full access, as their Home answers an access-class read.
        const machineRead = createPlainMachineReadHttpResponseFixture(target.pathname, init, requestAccountId, { accessClass: 'full' });
        if (machineRead) return machineRead;
        if (target.pathname === '/v1/artifacts') {
            // Sync's header census reads the fixture's current storage snapshot.
            // 90558ca59e selects exact indexed kinds before opening bodies;
            // only Workflow membership reads consume the scripted Workflow page.
            const kinds: unknown = JSON.parse(target.searchParams.get('kinds') ?? '[]');
            const selectsWorkflows = target.searchParams.get('kind') === 'other'
                || (Array.isArray(kinds) && kinds.includes('workflow-definition.v1'));
            if (target.searchParams.get('includeBody') !== 'true' && !selectsWorkflows) {
                return createArtifactListHttpResponse(target, artifacts);
            }
            const page = WorkflowDefinitionListResultV1Schema.parse(await reply('workflow.definition.list', {}));
            if (page.nextCursor || page.pluginWorkflows?.length) throw new Error('HTTP fixture requires real Artifact pagination/plugin transport');
            const seed = createWorkflowDefinitionFixture({ defaults: { agentTarget: {
                kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' },
            } } });
            const workflows = page.definitions.map((item, index) => {
                if (item.access === 'comment') throw new Error('Workflow HTTP fixture requires Artifact list access');
                const definition = createWorkflowDefinitionFixture({ ...seed, blocks: Array.from(
                    { length: item.contentStatus === 'available' ? item.stepCount : 1 },
                    (_, ordinal) => ({ ...seed.blocks[0]!, id: `fixture-step-${ordinal}` }),
                ) });
                return {
                    ...deriveArtifactKindV1({ kind: item.kind }),
                    id: item.definitionId, ownerAccountId: item.ownerAccountId ?? requestAccountId, access: item.access ?? 'owner', encryptionMode: 'plain', publicAudience: 'none',
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encodePlainArtifactStoredContent('contentUnavailableReason' in item && item.contentUnavailableReason === 'invalid_header'
                        ? { kind: item.kind } : { kind: item.kind, definitionId: item.definitionId,
                            revision: item.revision, metadata: item.metadata,
                            ...('purpose' in item && item.purpose !== undefined ? { purpose: item.purpose } : {}),
                            ...(item.previewReviewScopes === undefined ? {} : { previewReviewScopes: item.previewReviewScopes }),
                            // A current writer's header carries its step labels; an unavailable fixture row keeps a
                            // legacy header so the library opens its unreadable body and reports why.
                            ...(item.contentStatus === 'available' ? { previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) } : {}) }),
                    body: encodePlainArtifactStoredContent({ body: item.contentStatus === 'available'
                        ? JSON.stringify({ kind: 'workflow-definition.v1', definition }) : 'invalid stored body' }),
                    headerVersion: item.revision?.headerVersion ?? 1, bodyVersion: item.revision?.bodyVersion ?? 1,
                    seq: 1, createdAt: 1, updatedAt: page.definitions.length - index,
                } satisfies Artifact;
            });
            artifacts = [...artifacts.filter(artifact => artifact.kindHint !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1), ...workflows];
            automations = AutomationDefinitionListResponseSchema.parse({ automations: page.definitions.filter(item => item.triggers.length).map(item => ({
                id: `automation-${item.definitionId}`, name: 'Fixture triggers', description: null, enabled: true,
                workflowDefinitionId: item.definitionId, scopeSessionId: null, targetType: null, existingSessionId: null,
                templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
                triggers: item.triggers.map((trigger, index) => ({ ...trigger, id: `trigger-${index}`, enabled: true,
                    revision: 0, createdAt: 1, updatedAt: 1, nextRunAt: item.nextRunAt })),
            })), nextCursor: null });
            return createArtifactListHttpResponse(target, artifacts);
        }
        if (target.pathname === '/v1/artifacts/read') {
            return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => {
                const artifact = artifacts.find(row => row.id === artifactId);
                return artifact ? { artifactId, ok: true, artifact, recipientCensus: null }
                    : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
            });
        }
        const artifactId = /^\/v1\/artifacts\/([^/]+)(?:\/revision\/\d+\/\d+)?$/.exec(target.pathname)?.[1];
        if (artifactId) {
            const id = decodeURIComponent(artifactId);
            if (init?.method === 'DELETE') {
                const response = record(await params.fixtureResponse('workflow.definition.delete', { definitionId: id }));
                if (response.ok !== true) return json({ error: response.error ?? 'Artifact not found' }, 404);
                artifacts = artifacts.filter(row => row.id !== id);
                return json({ success: true });
            }
            const artifact = artifacts.find(row => row.id === id);
            if (artifact) return json(artifact);
            // A direct editor URL reads its Artifact without first listing the library.
            const response = record(await params.fixtureResponse('workflow.definition.get', { definitionId: id }));
            if (response.ok !== true) return json({ error: 'Artifact not found' }, 404);
            const saved = WorkflowDefinitionGetResultV1Schema.parse(response.result);
            const directArtifact = {
                ...deriveArtifactKindV1({ kind: 'workflow-definition.v1' }),
                id, ownerAccountId: requestAccountId, access: saved.access, encryptionMode: 'plain', publicAudience: 'none',
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: id,
                    revision: saved.revision, metadata: saved.metadata, previewSteps: [] }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: saved.definition }) }),
                headerVersion: saved.revision.headerVersion, bodyVersion: saved.revision.bodyVersion,
                seq: 1, createdAt: 1, updatedAt: 1,
            } satisfies Artifact;
            artifacts = [...artifacts, directArtifact];
            return json(directArtifact);
        }
        if (target.pathname === '/v3/automations' || /^\/v3\/automations\/[^/]+$/.test(target.pathname)) {
            const custom = await params.automationDefinitions?.(target, init);
            if (custom) return custom;
        }
        if (target.pathname === '/v3/automations') return json(automations);
        if (target.pathname === '/v3/automations/query' && init?.method === 'POST') {
            const input: unknown = JSON.parse(String(init.body));
            const details = input !== null && typeof input === 'object' && 'details' in input && input.details === true;
            const query = details ? AutomationDefinitionDetailsRequestSchema.parse(input) : AutomationDefinitionListRequestSchema.parse(input);
            // This fixture generates saved-definition triggers only; inline and managed definitions
            // are supplied through automationDefinitions when a case needs them.
            if (query.scope === 'account_inline' || query.managedTarget !== undefined || query.managedTargetUnindexed !== undefined) {
                return json({ automations: [], nextCursor: null });
            }
            return json({ automations: automations.automations.filter(row => row.workflowDefinitionId != null
                && (query.workflowDefinitionId === undefined || query.workflowDefinitionId === row.workflowDefinitionId)
                && (query.workflowDefinitionIds === undefined || query.workflowDefinitionIds.includes(row.workflowDefinitionId))
                && (query.scopeSessionId === undefined || query.scopeSessionId === row.scopeSessionId)), nextCursor: null });
        }
        if (target.pathname === '/v3/automations/runs' && params.automationRuns) return params.automationRuns(target, init);
        if (target.pathname === '/v3/automations/runs/workflow-storage') {
            const operation = record(JSON.parse(String(init?.body)));
            if (operation.operation === 'cancel') {
                const { operation: _operation, ...control } = operation;
                const response = await params.fixtureResponse('workflow.run.cancel', control);
                if (response instanceof Response) return response;
                return json(readFixtureResult(response));
            }
            const input = record(operation.request);
            if (operation.operation === 'summaries') return json(await reply('workflow.run.summaries', input));
            if (operation.operation !== 'list') throw new Error(`Unexpected Run storage operation ${operation.operation}`);
            const response = await params.fixtureResponse('workflow.run.list', input);
            if (response instanceof Response) return response;
            const page = WorkflowRunListResultV1Schema.parse(readFixtureResult(response));
            const displayEnvelopesByRunId: Record<string, string | null> = {};
            const keyCensusByRunId: Record<string, unknown> = {};
            for (const run of page.runs) {
                const metadata = page.metadataByRunId?.[run.id];
                const callerAccess = page.callerAccessByRunId?.[run.id];
                const ownerAccountId = callerAccess === undefined ? requestAccountId : run.ownerAccountId;
                if (page.projection === 'activity' && metadata === undefined) continue;
                const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition: createWorkflowDefinitionFixture({
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                }), admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
                    context: { source: run.sourceArtifactId && run.sourceSavedBy
                        ? { kind: 'saved', definitionId: run.sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: run.sourceSavedBy }
                        : { kind: 'inline' }, inputs: {}, machineId: run.machineId ?? 'machine-1',
                        executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
                        workspaceTarget: { project: { machineId: run.machineId ?? 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } } },
                });
                if (!materialized.ok) throw new Error(`Invalid accepted fixture: ${materialized.error.code}`);
                const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ ...materialized.snapshot,
                    ...(run.startedBy ? { startedBy: run.startedBy } : {}),
                    ...(metadata?.kind === 'available' ? { metadata: metadata.value } : {}),
                });
                // The Home leaves the content out, instead of answering null, for a Run its computer hasn't taken on yet.
                if (metadata || run.workflowCustodyState !== 'pending') displayEnvelopesByRunId[run.id] = metadata?.kind === 'unavailable' ? null
                    : sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain',
                        accountId: ownerAccountId, runId: run.id, acceptedSnapshot: accepted }).displayEnvelope;
                keyCensusByRunId[run.id] = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: run.id, ownerAccountId,
                    access: callerAccess === undefined || ownerAccountId === requestAccountId ? 'owner' : callerAccess.canEdit ? 'edit' : 'view',
                    encryptionMode: 'plain', visibleTeamId: callerAccess === undefined ? null : run.visibleTeamId,
                    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
                    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
            }
            return json({ ...(page.projection ? { projection: page.projection } : {}),
                runs: page.runs.map(run => page.callerAccessByRunId?.[run.id] === undefined ? { ...run, ownerAccountId: requestAccountId } : run),
                ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}), displayEnvelopesByRunId, keyCensusByRunId });
        }
        const bootstrap = createEmptyAccountBootstrapHttpResponse(target.pathname, init);
        if (bootstrap) return bootstrap;
        // An unimplemented API route still answers from a reachable Home, just
        // like the server's not-found handler and the Account connection harness.
        // Required routes must prove their successful domain outcome above it.
        return json({ error: 'Not found', path: target.pathname, method: init?.method ?? 'GET' }, 404);
    };
    // Tests that publish an external Artifact change must commit that change to this HTTP
    // boundary first. A list fixture callback alone does not mutate an already served row.
    const artifactRows: Pick<ArtifactStoreBoundary, 'read' | 'replaceStoredRow'> = {
        read: artifactId => artifacts.find(row => row.id === artifactId) ?? null,
        replaceStoredRow: artifact => {
            artifacts = [...artifacts.filter(row => row.id !== artifact.id), artifact];
        },
    };
    return {
        fetch: params.sessionRows ? createSessionReadBatchFetchBoundary(fetch) : fetch,
        features, artifacts: artifactRows,
    };
}
