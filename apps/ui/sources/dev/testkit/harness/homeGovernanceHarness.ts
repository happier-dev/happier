import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { readServerEnabledBit, tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { vi } from 'vitest';
import { HomeGovernanceEligibilityV1Schema } from '@happier-dev/protocol/home/governance/projection';
import type { ActionSurfaceKey } from '@happier-dev/protocol/actions/actionSettings';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import {
    adoptHomeProfile,
    areServerProfileIdentifiersEquivalent,
    getActiveServerSnapshot,
    getServerProfileById,
    removeServerProfile,
    resolveServerProfileScopeIdForIdentifier,
    setActiveServerId,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import {
    ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1,
    AccountErasurePreviewResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasureReview';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '../fixtures/projectAccountRows';
import { createArtifactStoreBoundary, projectArtifactBoundaryReadRow, type ArtifactStoreBoundary } from './artifactStoreBoundary';
import { DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '../fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '../fixtures/accountToken';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { answerOtherComputerSignInForTests } from '../fixtures/otherComputerSignIn';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { parseToken } from '@/utils/auth/parseToken';
import type { Settings } from '@/sync/domains/settings/settings';
import { waitForNetworkResponseForTests } from '../mocks/runtimeFetch';
import { resolveRunnerTestTimeoutMs } from '../runnerTestTimeout';
import { loadSyncSingletonForTests } from './syncSingletonLoader';
import { setSocketInitialCurrentnessBoundary } from './serverAccountConnectionHarness';
import { testResetsForTests } from '@/dev/vitestTestResets';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema,
    AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema,
    AutomationDefinitionListResponseSchema, type AutomationDefinitionListResponse } from '@happier-dev/protocol/automations/automationApiV3';
import { createCompactSessionListFetchBoundary } from './sessionReadBatchHttpBoundary';
import { createUsageQueryBatchHttpBoundary } from './usageQueryBatchHttpBoundary';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1,
    type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { UiAccountActionExecute } from '@/sync/ops/actions/accountActionTransport';
import { DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, DiscussionPostRequestV1Schema,
    type DiscussionCreateResponseV1 } from '@happier-dev/protocol/discussions/api';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema,
    TeamCredentialResourceDiscoveryPageV1Schema, type TeamCredentialResourceDiscoverInputV1,
    type TeamCredentialResourceDiscoveryPageV1 } from '@happier-dev/protocol/teams';

/** The batched recipient catalog HTTP leaf; directory, eligibility and projection stay real. */
export function answerTeamCredentialDiscoveryForTests(homes: HomeGovernanceHarness, serverId: string,
    read: (input: TeamCredentialResourceDiscoverInputV1) => TeamCredentialResourceDiscoveryPageV1): void {
    homes.answer(serverId, `POST ${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, {
        select: input => ({ body: TeamCredentialResourceDiscoveryPageV1Schema.parse(
            read(TeamCredentialResourceDiscoverInputV1Schema.parse(input)),
        ) }),
    });
}

/** Stateful HTTP boundary; the real Discussion adapter owns sealing, opening and mutation intent. */
export function answerDiscussionThreadForTests(homes: HomeGovernanceHarness, serverId: string,
    options: Readonly<{ discussionId?: string; accountId?: string; mode?: 'plain' | 'e2ee'; loseCreate?: boolean; loseFirstRejoin?: boolean; losePost?: boolean | 'before-commit'; encryptedRecipients?: (stored: DiscussionCreateResponseV1) => HomeDomainAnswer }> = {}) {
    const accountId = options.accountId ?? 'alice';
    const threadId = options.discussionId ?? (options.mode === 'e2ee' ? null : 'committed-thread');
    let stored: DiscussionCreateResponseV1 | null = null;
    let loseResponse = options.loseCreate ?? true;
    let loseFirstRejoin = options.loseFirstRejoin ?? true;
    let losePost = options.losePost ?? false;
    let readDenied = false;
    const messages: DiscussionCreateResponseV1['firstMessage'][] = [];
    homes.answer(serverId, 'GET /v1/discussions', { select: (_input, request) => {
        if (loseFirstRejoin) { loseFirstRejoin = false; return { dispatchThenFail: true }; }
        const url = new URL(request.url);
        const docArtifactId = url.searchParams.get('anchorDocArtifactId');
        return { body: { discussions: stored && url.searchParams.get('state') !== 'archived'
            && (!url.searchParams.has('publicReviewArtifactId') || stored.discussion.publicReviewLinkV1?.artifactId === url.searchParams.get('publicReviewArtifactId'))
            && (!url.searchParams.get('creationLocalId') || url.searchParams.get('creationLocalId') === stored.discussion.creationLocalId)
            && (!docArtifactId || (stored.discussion.anchor?.kind === 'doc'
                && stored.discussion.anchor.doc.ref.artifactId === docArtifactId))
            ? [docArtifactId ? { ...stored.discussion, firstMessage: stored.firstMessage } : stored.discussion]
            : [], nextCursor: null } };
    } });
    homes.answer(serverId, 'POST /v1/discussions', { select: input => {
        const request = DiscussionCreateRequestV1Schema.parse(input);
        if (!stored) {
            const discussionId = threadId ?? deriveDiscussionIdV1({ createdByAccountId: accountId, creationLocalId: request.creationLocalId, anchor: request.anchor })!;
            const firstMessage = { id: 'committed-root', discussionId, localId: request.firstMessage.localId,
                seq: 1, authorAccountId: accountId, accountActor: { v: 1, accountId, profile: null }, producerV1: null,
                content: request.firstMessage.content, replyTarget: request.firstMessage.replyTarget,
                mentionedAccountIds: request.firstMessage.mentionedAccountIds, createdAt: 1,
                ...(request.firstMessage.docEditProposal ? { docEditProposalDispositionV1: { state: 'open' as const } } : {}) };
            const { discussionId: _discussionId, content: _content, replyTarget: _target,
                mentionedAccountIds: _mentions, docEditProposalDispositionV1: _disposition, ...latestMessage } = firstMessage;
            stored = DiscussionCreateResponseV1Schema.parse({ discussion: {
                id: discussionId, ownerAccountId: accountId, encryptionMode: options.mode ?? 'plain', anchor: request.anchor ?? null, access: 'owner',
                keyReadiness: true, dataEncryptionKey: request.dataEncryptionKey ?? null, creationLocalId: request.creationLocalId,
                titleContent: request.titleContent, latestMessage, messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0,
                // Mirror the server's write-time Doc-root fact, including E2EE
                // roots whose public reply target carries the admitted source.
                openCommentCount: request.anchor?.kind === 'doc'
                    ? request.firstMessage.replyTarget?.kind === 'doc_passage'
                        && request.firstMessage.replyTarget.doc.ref.artifactId === request.anchor.doc.ref.artifactId ? 1 : 0
                    : null,
                recentAuthorAccountIds: [accountId], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
            }, firstMessage });
            messages.push(stored.firstMessage);
            if (!threadId) serveThread(discussionId);
        }
        if (loseResponse) { loseResponse = false; return { dispatchThenFail: true }; }
        return { body: stored };
    } });
    // The Home derives the id of an encrypted thread from its creation, so those routes exist from then on.
    const serveThread = (discussionId: string) => {
        homes.answer(serverId, `/v1/discussions/${discussionId}`, { select: () => readDenied
            ? { status: 409, body: { error: 'discussion_content_unavailable' } } : { body: { discussion: stored?.discussion } } });
        homes.answer(serverId, `GET /v1/discussions/${discussionId}/messages`, { select: () => readDenied
            ? { status: 409, body: { error: 'discussion_content_unavailable' } }
            : { body: { messages, hasMoreOlder: false, messageSeq: messages.length } } });
        homes.answer(serverId, `POST /v1/discussions/${discussionId}/messages`, { select: input => {
            const request = DiscussionPostRequestV1Schema.parse(input);
            if (!stored) throw new Error('No committed root');
            if (losePost === 'before-commit') { losePost = false; return { dispatchThenFail: true }; }
            let message = messages.find(row => row.localId === request.localId);
            if (!message) {
                const { docEditProposalDispositionV1: _disposition, ...prototype } = stored.firstMessage;
                message = { ...prototype, id: `committed-${messages.length + 1}`, seq: messages.length + 1,
                    localId: request.localId, content: request.content, replyTarget: request.replyTarget,
                    mentionedAccountIds: request.mentionedAccountIds,
                    ...(request.docEditProposal ? { docEditProposalDispositionV1: { state: 'open' as const } } : {}) };
                messages.push(message);
                if (stored.discussion.anchor?.kind === 'doc' && request.replyTarget?.kind === 'doc_passage'
                    && request.replyTarget.doc.ref.artifactId === stored.discussion.anchor.doc.ref.artifactId) {
                    stored.discussion.openCommentCount = (stored.discussion.openCommentCount ?? 0) + 1;
                }
            }
            if (losePost) { losePost = false; return { dispatchThenFail: true }; }
            return { body: { message, messageSeq: messages.length } };
        } });
        if (options.mode !== 'e2ee') return;
        homes.answer(serverId, `GET /v1/discussions/${discussionId}/data-key/recipients`, { select: () => stored
            ? options.encryptedRecipients?.(stored) ?? { body: { discussionId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
                dataEncryptionKey: stored.discussion.dataEncryptionKey, callerDataEncryptionKey: stored.discussion.dataEncryptionKey, recipients: [] } }
            : { status: 404, body: { error: 'not_found' } } });
    };
    if (threadId) serveThread(threadId);
    return { messages, deny: () => { readDenied = true; }, stored: () => stored };
}

/** Keep the real Account transport in its UI program during cross-program tests. */
export async function loadAccountActionTransportForTests() {
    const transportSource = '@/sync/ops/actions/accountActionTransport';
    return vi.importActual<{ createUiAccountActionTransport(params: Readonly<{
        account: Readonly<{ serverId: string; accountId: string; assertCurrent(): void }>;
        resolveFallbackMachineId(): string | null;
        transport(input: Readonly<{ machineId: string; method: string; payload: unknown;
            target: Extract<NonNullable<ActionExecutorContext['externalActionTarget']>, { kind: 'machine' }>;
            signal?: AbortSignal; operationTimeoutMs?: null }>): Promise<unknown>;
    }>): UiAccountActionExecute }>(transportSource);
}

/** Cross-program compositions load UI owners in Vitest, under the UI resolver. */
export async function loadScopedHomeActionExecutorForTests() {
    const scopedExecutorSource = '@/sync/ops/actions/scopedHomeActionExecutor';
    return vi.importActual<{ resetScopedHomeActionExecutorsForTests(): void }>(scopedExecutorSource);
}

/** Cross-program compositions load UI owners in Vitest, under the UI resolver. */
export async function loadManagedProvisionerCatalogForTests() {
    // Nonliteral specifiers keep the caller's compiler from rooting UI owners
    // in a different program. These are real modules, not substituted behavior.
    const provisionerClientSource = '@/components/settings/machines/managed/managedProvisionerClient';
    const [scoped, client] = await Promise.all([
        loadScopedHomeActionExecutorForTests(),
        vi.importActual<{ createManagedProvisionerClient(scope: Readonly<{ serverId: string; accountId: string }>, homeId: string): {
            read(actionId: 'machines.provisioners.list', input: ManagedMachineActionInputV1<'machines.provisioners.list'>): Promise<unknown>;
        } }>(provisionerClientSource),
    ]);
    return {
        reset: scoped.resetScopedHomeActionExecutorsForTests,
        read: (scope: Readonly<{ serverId: string; accountId: string }>, input: ManagedMachineActionInputV1<'machines.provisioners.list'>) =>
            client.createManagedProvisionerClient(scope, input.homeId).read('machines.provisioners.list', input),
    };
}

/**
 * One or more Homes, each answering for itself.
 *
 * Home Administration surfaces are only worth testing through the path they
 * actually take: the real credential binding, the real scoped request authority,
 * the real strict schemas and the real status classification. So this harness
 * stops at the two places that genuinely leave the process — the network and the
 * device credential store — and leaves everything above them running.
 *
 * That is what lets these tests fail for the right reasons. A moved feature bit,
 * a schema that stopped accepting a Home's answer, a status that stopped being
 * classified, or a request addressed to the wrong Home all surface here instead
 * of being mocked away.
 */

export type HomeDomainAnswer = Readonly<{
    /**
     * One path serving several reads told apart by their body (the active and the archived Team
     * list): return the answer for this request, or `undefined` for this answer's own fields.
     */
    select?: (input: unknown, request: Readonly<{
        signal?: AbortSignal | null;
        /** Original HTTP request, for canonical wire-boundary adapters. */
        url: string;
        init: RequestInit | undefined;
    }>) => HomeDomainAnswer | undefined | Promise<HomeDomainAnswer | undefined>;
    status?: number;
    headers?: HeadersInit;
    /** Sent as the JSON body. Omit for an empty body. */
    body?: unknown;
    /** Holds this genuine network boundary open until the test releases it. */
    respondAfter?: PromiseLike<void>;
    /** Delivers headers immediately while holding the JSON response body. */
    bodyAfter?: PromiseLike<void>;
    /**
     * The request reaches the network and then no answer comes back.
     *
     * This is the one real failure a client cannot resolve on its own: the Home
     * may or may not have committed the mutation. The boundary records the
     * request first, exactly as a dispatched request is recorded, and then
     * fails, so the production classification decides between "not dispatched"
     * and "outcome unknown" instead of a test asserting the outcome directly.
     */
    dispatchThenFail?: boolean;
}>;

export type RecordedHomeRequest = Readonly<{
    serverId: string;
    serverUrl: string;
    path: string;
    method: string;
    input: unknown;
    /** The bearer the scoped authority actually attached, for authority checks. */
    token: string | null;
}>;

export type AddHomeOptions = Readonly<{
    name: string;
    serverUrl: string;
    /** Seeds the Home-published public HTTPS projection when the surface requires it. */
    publicServerUrl?: string | null;
    /**
     * The Home's stable portable identity, as a Home publishes it. A surface
     * that stamps or resolves that identity (approval origins, portable links)
     * needs it; omission models a manually added Home that published none.
     */
    serverIdentityId?: string;
    /** The Account this device holds there. `null` means signed out of it. */
    accountId?: string | null;
    /** Explicit genuine encryption material for encrypted Account fixtures. Plain defaults are token-only. */
    credentials?: AuthCredentials;
    /** False lets a cold-restore fixture seed the vault without an in-process credential event. */
    persistCredentials?: boolean;
    /** Seeds the canonical hosted Voice feature decision for that Home. */
    hostedVoiceEnabled?: boolean;
    /** Seeds the canonical `teams` feature decision for that Home. */
    teamsEnabled?: boolean;
    /**
     * Seeds the canonical `teams.credentialResources` decision for that Home.
     *
     * It is separate from `teamsEnabled` because the catalog makes it a child
     * feature: a Home may have Teams and not shared credentials, and a suite
     * about the credential destination has to be able to say which.
     */
    credentialResourcesEnabled?: boolean;
    /** Seeds the separately gated public broker ingress surface. */
    credentialResourcesExternalApiEnabled?: boolean;
    /** Explicit operation-scoped deployment projection; omission models an older Home. */
    credentialResourcesExternalApiAvailability?: unknown;
    /** Seeds the canonical personal Machine Pool decision for that Home. */
    machinePoolsEnabled?: boolean;
    /** Seeds the canonical Bot template admission decision for that Home. */
    botsEnabled?: boolean;
    /** Seeds the canonical `plans` decision (a Home with plan limits and use to show) for that Home. */
    plansEnabled?: boolean;
    /** Seeds the canonical `plans.paid` decision (a Home that sells a paid plan or Team seats) for that Home. */
    paidPlansEnabled?: boolean;
    supporterEnabled?: boolean;
    /** Seeds the canonical `localServices` decision for that Home (the fixture default is off). */
    localServicesEnabled?: boolean;
    /** Seeds the canonical `sessions.following` decision for that Home (new Follow work needs it; the fixture default is off). */
    followingEnabled?: boolean;
    /** Released Homes publish Discussions; new ones are refused without this bit. */
    conversationsEnabled?: boolean;
    /** Seeds the canonical `terminal.transport.byteStream` decision, with the embedded PTY it depends on (a shell needs both; the fixture default is off). */
    terminalByteStreamEnabled?: boolean;
    /** Seeds `workflows.hostedEscrow` (this Home has a storage keyring); omission models a Home that publishes no such bit. */
    hostedEscrowEnabled?: boolean;
    /** Whether this Home becomes the active one. Defaults to true. */
    active?: boolean;
    /**
     * The Account mode this Home reports to the shared Action front door, which
     * reads it before it dispatches anything.
     *
     * `plain` is the default because it is a real supported Account mode and it
     * keeps a governance suite about governance: an E2EE Account would pull
     * real key material into every Team assertion. A suite that is genuinely
     * about encryption sets `e2ee` and supplies that material itself.
     */
    accountEncryptionMode?: 'plain' | 'e2ee';
    /** Current signed ordinary-Account claims for native Action ingress; omitted remains legacy. */
    currentAccount?: boolean;
}>;

const ACCOUNT_ENCRYPTION_PATH = '/v1/account/encryption';
const ACCOUNT_SETTINGS_V2_PATH = '/v2/account/settings';
const ARTIFACT_CREATE_PATH = '/v1/artifacts';

async function sealAccountSettingsForTests(secret: string, settings: unknown) {
    const { decodeBase64 } = await import('@/encryption/base64');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const encryption = await Encryption.create(decodeBase64(secret, 'base64url'));
    return { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: 'account_settings', material: { type: 'dataKey', machineKey: encryption.getContentPrivateKey() }, payload: settings,
        // Synthetic boundary fixture only; no production keys or private data are used.
        randomBytes: length => new Uint8Array(length).fill(17),
    }) };
}

type HomeRecord = {
    serverId: string;
    serverUrl: string;
    /** The Account this device holds there, for Account-scoped policy writes. */
    accountId: string | null;
    token: string | null;
    /** The switched-in Account's legacy secret, when a case supplied one; E2EE settings are sealed with it. */
    secret?: string;
    answers: Map<string, HomeDomainAnswer>;
    /** This Home's Artifact rows for its Account; an explicit `answer` for a path wins. */
    artifacts: ArtifactStoreBoundary;
};

export type HomeGovernanceHarness = Readonly<{
    /** Every request that reached the network boundary, in order. */
    requests: RecordedHomeRequest[];
    /** The same Home answers at the external fetch boundary for real Sync/request consumers. */
    request: RuntimeFetch;
    /** Saves a Home on this device and returns the id every path is keyed by. */
    addHome(options: AddHomeOptions): Promise<string>;
    /**
     * What one Home answers for one path. A later call replaces an earlier one.
     * A route that serves several methods on one path (a read and a create of
     * the same resource) is answered per method by prefixing it: `'POST /v1/x'`.
     * A method-prefixed answer wins over the bare path for that method.
     * Exact query answers take precedence over route defaults without a query.
     */
    answer(serverId: string, path: string, answer: HomeDomainAnswer): void;
    /**
     * Makes the named Actions explicitly approval-required for this Home's
     * Account, through the real persisted Actions policy the shared Action front
     * door reads. An ordinary UI invocation then waits for its native confirmation;
     * explicit approval proposals create Inbox Artifacts through the approval Action.
     * Both paths exercise the shipped policy rather than a stub.
     *
     * The harness owns this write because it also owns undoing it: the policy
     * lives in the shared Account settings baseline, which no other reset owner
     * clears, and a leftover requirement silently prompts the *next* test's
     * invocation. `reset` therefore removes exactly what this seeded.
     */
    requireUiApproval(serverId: string, actionId: string | readonly string[]): Promise<void>;
    /** Seed the same persisted policy for another real invocation surface. */
    requireActionApproval(serverId: string, actionId: string | readonly string[], surface: ActionSurfaceKey): Promise<void>;
    setActionPolicy(serverId: string, actionId: string | readonly string[], surface: ActionSurfaceKey, mode: 'off' | 'ask' | 'allowed'): Promise<void>;
    /** Requests recorded for one path, for asserting what was asked and where. */
    requestsFor(path: string): RecordedHomeRequest[];
    /** Observe physical Home request admission and response settlement. */
    subscribe(listener: () => void): () => void;
    /**
     * The Artifact rows this Home persists for its Account. Every Home serves
     * its Artifact routes statefully, with the Home's versioned
     * compare-and-set, so approval requests are created, read, claimed and
     * settled through the real client writer and codec.
     */
    artifacts(serverId: string): ArtifactStoreBoundary;
    /**
     * Puts several saved Homes into the exact set the user is looking at, using
     * the real Home-view selection owner rather than a stubbed selection hook.
     */
    selectHomes(serverIds: readonly string[]): Promise<void>;
    /**
     * Someone else signs in on one saved Home: its credential now belongs to `accountId`, written
     * through the real credential store so every credential-lifetime observer sees the change.
     */
    switchAccount(serverId: string, accountId: string, options?: AuthCredentials | Readonly<{ currentAccount?: boolean }>): Promise<void>;
    /** Used by the installed boundaries; tests address Homes by id. */
    findByServerUrl(serverUrl: string): HomeRecord | null;
    reset(): Promise<void>;
}>;

const installed = vi.hoisted(() => ({ current: null as HomeGovernanceHarness | null }));

function bindHomeGovernanceHttpBoundary(harness: HomeGovernanceHarness): void {
    installed.current = harness;
    setRuntimeFetch((input, init) => requireHarness().request(input, init));
    setSocketInitialCurrentnessBoundary((serverUrl, token) => {
        const home = harness.findByServerUrl(serverUrl);
        return home?.token === token ? home.answers.get('/v1/account/encryption/currentness')?.body : undefined;
    });
}

// The global test cleanup clears runtimeFetch after every case. Reclaim the
// installed HTTP boundary before the next case without clearing its fixtures.
testResetsForTests.set('homeGovernanceHttpBoundary', () => {
    if (installed.current) bindHomeGovernanceHttpBoundary(installed.current);
});

export { createAccountTokenForTests } from '../fixtures/accountToken';

export function createHomeGovernanceHarness(): HomeGovernanceHarness {
    const homesByServerId = new Map<string, HomeRecord>();
    const homesByServerUrl = new Map<string, HomeRecord>();
    const requests: RecordedHomeRequest[] = [];
    const requestListeners = new Set<() => void>();
    /** Whether this harness wrote an explicit approval requirement to undo. */
    let seededApprovalRequirement: Readonly<{ serverId: string; accountId: string; policy: Settings['actionsSettingsV1'] }> | null = null;
    const credentialWrites: Array<NonNullable<Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>>>> = [];
    const installedLocks: Array<ReturnType<typeof installWebLockManagerMock>> = [];

    const findHomeRecord = (serverId: string) => homesByServerId.get(serverId)
        ?? homesByServerUrl.get(getServerProfileById(serverId)?.serverUrl ?? '');
    let harness: HomeGovernanceHarness;
    harness = Object.freeze({
        requests,
        subscribe(listener: () => void) {
            requestListeners.add(listener);
            return () => { requestListeners.delete(listener); };
        },
        request: async (input: Parameters<RuntimeFetch>[0], init: Parameters<RuntimeFetch>[1]) => {
            const url = input instanceof Request ? input.url : String(input);
            const authorization = new Headers(init?.headers).get('Authorization');
            return await answerForEndpoint(harness, new URL(url).origin, url, init,
                authorization?.startsWith('Bearer ') ? authorization.slice(7) : null);
        },
        async addHome(options: AddHomeOptions): Promise<string> {
            if (typeof globalThis.navigator?.locks?.request !== 'function') installedLocks.push(installWebLockManagerMock());
            const profile = options.publicServerUrl === undefined && options.serverIdentityId === undefined
                ? await upsertServerProfile({ serverUrl: options.serverUrl, name: options.name })
                : await adoptHomeProfile({
                    descriptor: {
                        serverUrl: options.serverUrl,
                        ...(options.publicServerUrl === undefined ? {} : { publicServerUrl: options.publicServerUrl }),
                        ...(options.serverIdentityId === undefined ? {} : { homeServerIdentityId: options.serverIdentityId }),
                        displayName: options.name,
                    },
                    source: 'manual',
                    suggestedName: options.name,
                });
            const serverId = profile.id;
            const storedServerUrl = getServerProfileById(serverId)?.serverUrl ?? options.serverUrl;
            const accountId = options.accountId === null
                ? null
                : options.accountId ?? `account-${serverId}`;
            const record: HomeRecord = {
                serverId,
                serverUrl: storedServerUrl,
                accountId,
                token: accountId === null ? null : options.credentials?.token ?? createAccountTokenForTests(accountId, { currentAccount: options.currentAccount }),
                answers: new Map(),
                artifacts: createArtifactStoreBoundary({
                    ownerAccountId: () => record.accountId,
                    encryptionMode: options.accountEncryptionMode ?? 'plain',
                }),
            };
            homesByServerId.set(serverId, record);
            homesByServerUrl.set(storedServerUrl, record);

            // The Action front door captures the Account context before every
            // dispatch: it reads the Account mode, then the settings baseline.
            // A Home answers both by default — unanswered, the 404 for settings
            // reads as "server too old for v2", which a Plain Account treats as
            // fatal and which would fail every Action for the wrong reason. A
            // case may still replace either answer.
            record.answers.set(ACCOUNT_ENCRYPTION_PATH, {
                body: { mode: options.accountEncryptionMode ?? 'plain', updatedAt: 0 },
            });
            record.answers.set(ACCOUNT_SETTINGS_V2_PATH, { body: { content: null, version: 0 } });
            record.answers.set('/health', { body: {} });
            record.answers.set('/v1/auth/ping', { body: {} });
            // Explicit Machine execution resolves its managed association before
            // dispatch. An unseeded Home has no managed Machines; cases may override it.
            record.answers.set(managedMachineActionEndpointPathV1('machines.managed.list'), {
                body: ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }),
            });
            // Artifact persistence also answers the Account cursor/change feed,
            // including the managed Socket's authenticated cursor probe.
            if ((options.accountEncryptionMode ?? 'plain') === 'plain') {
                record.answers.set('/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
            }
            record.answers.set(`GET ${AUTHORING_MEMORY_ROUTE_V1}`, { body: AuthoringMemoryListResponseV1Schema.parse({ rows: [] }) });
            record.answers.set(`GET ${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}`, {
                body: AccountErasurePreviewResponseV1Schema.parse({ sharedEnvironments: [] }),
            });
            // Workflow library summaries ask only for one structural page's
            // definition ids; an unseeded Home has no Automation rows.
            record.answers.set('POST /v3/automations/query', { select: async (input, request) => {
                if (!input || typeof input !== 'object' || !('details' in input) || input.details !== true) {
                    return { body: { automations: [], nextCursor: null } };
                }
                const { details: _details, ...selection } = AutomationDefinitionDetailsRequestSchema.parse(input);
                // Compose one physical private-page response from the existing HTTP row fixtures.
                // Resolving fixture parts below does not issue synthetic network requests.
                const search = new URLSearchParams(Object.entries(selection).map(([key, value]) => [key, String(value)]));
                const path = `/v3/automations?${search}`;
                const seed = await selectHomeDomainAnswer(record, path, 'GET', null, new URL(path, request.url).href, request.init);
                if (!seed) return { body: { automations: [], nextCursor: null } };
                const response = await renderHomeDomainAnswer(seed, path, 'GET', null, request.signal);
                if (!response.ok) return { status: response.status, body: await response.json() };
                return await composeAutomationDetailsPage(record, AutomationDefinitionListResponseSchema.parse(await response.json()), request);
            } });
            if ((options.accountEncryptionMode ?? 'plain') === 'plain') {
                record.answers.set(`POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture() });
            }

            const features = createRootLayoutFeaturesResponse({
                ...(options.supporterEnabled === undefined ? {} : { features: { supporter: { enabled: options.supporterEnabled } } }),
                capabilities: {
                    serverIdentity: { serverIdentityId: options.serverIdentityId ?? null },
                    // Real Homes always advertise their guest artifact family. The
                    // general harness models a release Home; source-payload and
                    // missing-identity cases replace this HTTP response explicitly.
                    guestCli: { source: 'public-release', line: '0.3', channel: 'stable' },
                },
            });
            if (options.hostedVoiceEnabled !== undefined
                || options.teamsEnabled !== undefined
                || options.credentialResourcesEnabled !== undefined
                || options.credentialResourcesExternalApiEnabled !== undefined
                || options.credentialResourcesExternalApiAvailability !== undefined
                || options.machinePoolsEnabled !== undefined
                || options.botsEnabled !== undefined
                || options.plansEnabled !== undefined
                || options.paidPlansEnabled !== undefined
                || options.localServicesEnabled !== undefined
                || options.terminalByteStreamEnabled !== undefined
                || options.followingEnabled !== undefined
                || options.conversationsEnabled !== undefined
                || options.hostedEscrowEnabled !== undefined) {
                if (options.hostedVoiceEnabled !== undefined
                    && (!tryWriteServerEnabledBitInPlace(features, 'voice', true)
                        || !tryWriteServerEnabledBitInPlace(features, 'voice.happierVoice', options.hostedVoiceEnabled))) {
                    throw new Error('The hosted Voice feature bits could not be written by their own writer');
                }
                if (options.localServicesEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'localServices', options.localServicesEnabled)) {
                    throw new Error('The localServices feature bit could not be written by its own writer');
                }
                if (options.terminalByteStreamEnabled !== undefined
                    && (!tryWriteServerEnabledBitInPlace(features, 'terminal.embeddedPty', options.terminalByteStreamEnabled)
                        || !tryWriteServerEnabledBitInPlace(features, 'terminal.transport.byteStream', options.terminalByteStreamEnabled))) {
                    throw new Error('The terminal feature bits could not be written by their own writer');
                }
                if (options.followingEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'sessions.following', options.followingEnabled)) {
                    throw new Error('The sessions.following feature bit could not be written by its own writer');
                }
                if (options.conversationsEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', options.conversationsEnabled)) {
                    throw new Error('The sessions.conversations feature bit could not be written by its own writer');
                }
                // A Home that publishes this bit runs Workflows; the root-layout fixture has no Workflows gate to overwrite.
                if (options.hostedEscrowEnabled !== undefined) {
                    Reflect.set(features.features, 'workflows', { enabled: true, hostedEscrow: { enabled: options.hostedEscrowEnabled } });
                }
                if (options.botsEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'bots', options.botsEnabled)) {
                    throw new Error('The bots feature bit could not be written by its own writer');
                }
                if (options.plansEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'plans', options.plansEnabled)) {
                    throw new Error('The plans feature bit could not be written by its own writer');
                }
                if (options.paidPlansEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'plans.paid', options.paidPlansEnabled)) {
                    throw new Error('The plans.paid feature bit could not be written by its own writer');
                }
                if (options.teamsEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(features, 'teams', options.teamsEnabled)) {
                    throw new Error('The teams feature bit could not be written by its own writer');
                }
                if (options.credentialResourcesEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(
                        features,
                        'teams.credentialResources',
                        options.credentialResourcesEnabled,
                    )) {
                    throw new Error('The teams.credentialResources feature bit could not be written by its own writer');
                }
                if (options.credentialResourcesExternalApiEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(
                        features,
                        'teams.credentialResources.externalApi',
                        options.credentialResourcesExternalApiEnabled,
                    )) {
                    throw new Error('The teams.credentialResources.externalApi feature bit could not be written by its own writer');
                }
                if (options.machinePoolsEnabled !== undefined
                    && !tryWriteServerEnabledBitInPlace(
                        features,
                        'machines.pools',
                        options.machinePoolsEnabled,
                    )) {
                    throw new Error('The machines.pools feature bit could not be written by its own writer');
                }
                if (options.credentialResourcesExternalApiAvailability) {
                    Reflect.set(features.capabilities, 'teams', {
                        credentialResources: {
                            externalApi: options.credentialResourcesExternalApiAvailability,
                        },
                    });
                }
                // Imported here for the same reason as the storage graph below:
                // this module binds the real `@/sync/http/client` leaves at
                // evaluation, and the boundaries are installed with `vi.doMock`,
                // which only affects later imports. Pulling it in at testkit
                // evaluation resolves the real transport first and every Home
                // request then leaves the harness.
                const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
                primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
            }
            // The Action front door may force-refresh capabilities for approval and
            // stored-content compatibility. Keep that real network boundary aligned
            // with the primed snapshot instead of letting a 404 masquerade as an
            // old Home during mutation tests.
            record.answers.set('/v1/features', { body: features });
            record.answers.set('/v1/features/authenticated', { body: features });
            if (readServerEnabledBit(features, 'workflows') === true) {
                record.answers.set(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
            }

            if (options.persistCredentials !== false) {
                if (record.token) {
                    const write = await TokenStorage.setCredentialsForServerUrlWithRollback(
                        storedServerUrl, { serverId }, options.credentials ?? { token: record.token },
                    );
                    if (!write) throw new Error(`The credential store refused Home ${serverId}`);
                    credentialWrites.push(write);
                } else if (options.accountId === null) {
                    const removed = await TokenStorage.removeCredentialsForServerUrl(storedServerUrl, { serverId });
                    if (!removed) throw new Error(`The credential store refused sign-out for Home ${serverId}`);
                }
            }

            if (options.active !== false) await setActiveServerId(serverId, { scope: 'device' });
            return serverId;
        },
        answer(serverId: string, path: string, answer: HomeDomainAnswer): void {
            // Restoring current Account authority can promote a local URL id
            // to the Home's published identity; it is still the same HTTP boundary.
            const record = findHomeRecord(serverId);
            if (!record) throw new Error(`No Home saved for ${serverId}`);
            record.answers.set(path, answer);
        },
        async requireUiApproval(serverId: string, actionId: string | readonly string[]): Promise<void> {
            await this.requireActionApproval(serverId, actionId, 'ui');
        },
        async requireActionApproval(serverId: string, actionId: string | readonly string[], surface: ActionSurfaceKey): Promise<void> {
            await this.setActionPolicy(serverId, actionId, surface, 'ask');
        },
        async setActionPolicy(serverId: string, actionId: string | readonly string[], surface: ActionSurfaceKey, mode: 'off' | 'ask' | 'allowed'): Promise<void> {
            const record = findHomeRecord(serverId);
            if (!record) throw new Error(`No Home saved for ${serverId}`);
            if (!record.accountId) {
                throw new Error(`Home ${serverId} holds no Account to require approval for`);
            }
            const { storage } = await import('@/sync/domains/state/storage');
            const { loadAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
            const { normalizeActionsSettingsV1, normalizeActionSettingsActionId, setActionApprovalOverride } = await import('@happier-dev/protocol/actions/actionSettings');
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { areAccountSettingsScopesEqual } = await import('@/sync/domains/settings/scope/accountSettingsScope');
            const targetScope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: record.accountId };
            // Action admission reads the live settings whenever their scope is this Account,
            // including before the applied runtime has published that Account as active.
            const activeScope = getActiveServerAccountScope();
            const liveSettingsScope = storage.getState().settingsScope;
            const scope = areAccountSettingsScopesEqual(activeScope, targetScope) ? activeScope
                : areAccountSettingsScopesEqual(liveSettingsScope, targetScope) ? liveSettingsScope : null;
            const isAppliedAccount = scope !== null;
            const { settingsParse } = await import('@/sync/domains/settings/settings');
            const persisted = loadAccountSettings(targetScope);
            const current = isAppliedAccount ? storage.getState().settings : settingsParse(persisted.settings ?? {});
            const homeSnapshot = AccountSettingsV2GetResponseSchema.safeParse(
                record.answers.get(`GET ${ACCOUNT_SETTINGS_V2_PATH}`)?.body
                    ?? record.answers.get(ACCOUNT_SETTINGS_V2_PATH)?.body,
            );
            const homeSettings = homeSnapshot.success && homeSnapshot.data.content?.t === 'plain'
                ? settingsParse(homeSnapshot.data.content.v)
                : current;
            const version = Math.max(
                homeSnapshot.success ? homeSnapshot.data.version : 0,
                persisted.version ?? 0,
                areAccountSettingsScopesEqual(liveSettingsScope, targetScope) ? storage.getState().settingsVersion ?? 0 : 0,
            ) + 1;
            let policy = normalizeActionsSettingsV1({ ...homeSettings.actionsSettingsV1,
                actions: { ...homeSettings.actionsSettingsV1.actions, ...current.actionsSettingsV1.actions } });
            for (const rawId of typeof actionId === 'string' ? [actionId] : actionId) {
                const id = normalizeActionSettingsActionId(rawId);
                if (!id) throw new Error('Unknown Action policy fixture');
                policy = setActionApprovalOverride({ settings: policy, actionId: id, surface,
                    approvalRequired: mode === 'ask' ? true : mode === 'allowed' ? false : null });
                const prior = policy.actions[id];
                policy = normalizeActionsSettingsV1({ ...policy, actions: { ...policy.actions,
                    [id]: { ...prior, disabledSurfaces: [...(prior?.disabledSurfaces ?? []).filter(value => value !== surface),
                        ...(mode === 'off' ? [surface] : [])] } } });
            }
            const settings = settingsParse({ ...current, actionsSettingsV1: policy });
            // A local settings publication can only belong to an actually
            // restored Account. Persisted target policy below also serves a
            // saved/nonfocused Home without forging a focused Account scope.
            if (isAppliedAccount && scope) {
                seededApprovalRequirement ??= { ...scope, policy: current.actionsSettingsV1 };
                storage.getState().applySettingsForScope(scope, settings, version);
            } else {
                // A later activation of this Account starts from its persisted settings.
                const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
                saveAccountSettings(targetScope, settings, version);
            }
            // The Action front door may capture the exact Home while another
            // surface changes the device's live settings scope. Persist the same
            // policy at this Home's real settings boundary so the request still
            // observes the Account-owned decision instead of falling back to the
            // harness's empty baseline.
            // An E2EE Home stores Account settings sealed; the settings reader refuses a Plain body there.
            const homeMode = (record.answers.get(ACCOUNT_ENCRYPTION_PATH)?.body as { mode?: unknown } | undefined)?.mode;
            const content = homeMode === 'e2ee' && record.secret
                ? await sealAccountSettingsForTests(record.secret, settings)
                : { t: 'plain' as const, v: settings };
            record.answers.set(ACCOUNT_SETTINGS_V2_PATH, { body: { content, version } });
            // The approval request itself crosses the Artifact write boundary,
            // which every Home already answers statefully (`artifacts`).
        },
        requestsFor(path: string): RecordedHomeRequest[] {
            // Optional facts a Discussion reader asks for never make it another route.
            return requests.filter((request) => request.path.replace(/\?(?:inviters|responderSlots|slotNotice)=1$/, '') === path || request.path === path);
        },
        artifacts(serverId: string): ArtifactStoreBoundary {
            const record = findHomeRecord(serverId);
            if (!record) throw new Error(`No Home saved for ${serverId}`);
            return record.artifacts;
        },
        async switchAccount(serverId: string, accountId: string, options?: AuthCredentials | Readonly<{ currentAccount?: boolean }>): Promise<void> {
            const record = findHomeRecord(serverId);
            if (!record) throw new Error(`No saved Home ${serverId}`);
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const active = getActiveServerAccountScope();
            const isAppliedHome = active?.serverId === resolveServerProfileScopeIdForIdentifier(serverId);
            if (isAppliedHome && seededApprovalRequirement && active?.serverId === seededApprovalRequirement.serverId
                && active.accountId === seededApprovalRequirement.accountId) {
                const { storage } = await import('@/sync/domains/state/storage');
                storage.getState().applySettingsLocal({ actionsSettingsV1: seededApprovalRequirement.policy });
                seededApprovalRequirement = null;
            }
            const nextCredentials = options && 'token' in options ? options : { token: createAccountTokenForTests(accountId, options) };
            const write = await TokenStorage.setCredentialsForServerUrlWithRollback(
                record.serverUrl,
                { serverId },
                nextCredentials,
            );
            if (!write) throw new Error(`The credential store refused the switch on ${serverId}`);
            credentialWrites.push(write);
            record.accountId = accountId;
            record.token = nextCredentials.token;
            record.secret = 'secret' in nextCredentials && typeof nextCredentials.secret === 'string' ? nextCredentials.secret : undefined;
            if (isAppliedHome && areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, record.serverId)) {
                await loadSyncSingletonForTests();
                const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
                await switchConnectionToActiveServer();
            }
        },
        async selectHomes(serverIds: readonly string[]): Promise<void> {
            const groupId = 'home-governance-test-group';
            await updateEffectiveHomeViewState((current) => ({
                ...current,
                groups: [{ id: groupId, name: 'Test group', serverIds: [...serverIds] }],
                activeTargetKind: 'group',
                activeTargetId: groupId,
            }), { scope: 'device' });
        },
        findByServerUrl(serverUrl: string): HomeRecord | null {
            return homesByServerUrl.get(serverUrl) ?? null;
        },
        async reset(): Promise<void> {
            compactSessionLists.delete(harness);
            // Vitest may collect several Home-governance suites in one worker.
            // Each suite installs its own harness at module evaluation, so the
            // last collected suite would otherwise own every shared boundary.
            // `beforeEach` always resets the suite-local harness; reclaim the
            // boundary here so execution order cannot redirect its requests.
            bindHomeGovernanceHttpBoundary(harness);
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const active = getActiveServerAccountScope();
            if (seededApprovalRequirement && active?.serverId === seededApprovalRequirement.serverId
                && active.accountId === seededApprovalRequirement.accountId) {
                const { storage } = await import('@/sync/domains/state/storage');
                storage.getState().applySettingsLocal({ actionsSettingsV1: seededApprovalRequirement.policy });
            }
            seededApprovalRequirement = null;
            if (active && [...homesByServerId.keys()].some(id => resolveServerProfileScopeIdForIdentifier(id) === active.serverId)) {
                await loadSyncSingletonForTests();
                const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
                await disconnectActiveServerConnection();
            }
            for (const write of credentialWrites.splice(0).reverse()) await write.rollback();
            // The Homes were saved through the real profile owner, so they are
            // removed through it too: a leftover Home would silently rejoin the
            // next test's selection. Standard cleanup may already have dropped
            // the underlying storage, so only a Home still present is removed.
            for (const serverId of homesByServerId.keys()) {
                if (getServerProfileById(serverId)) await removeServerProfile(serverId);
            }
            homesByServerId.clear();
            homesByServerUrl.clear();
            for (const locks of installedLocks.splice(0).reverse()) locks.restore();
            requests.length = 0;
        },
    });
    homeRequestListeners.set(harness, requestListeners);
    return harness;
}

const homeRequestListeners = new WeakMap<HomeGovernanceHarness, Set<() => void>>();
function notifyHomeRequests(harness: HomeGovernanceHarness) {
    for (const listener of homeRequestListeners.get(harness) ?? []) listener();
}

function requireHarness(): HomeGovernanceHarness {
    const current = installed.current;
    if (!current) throw new Error('The Home governance harness is not installed');
    return current;
}

async function selectHomeDomainAnswer(record: HomeRecord | null, path: string, method: string, input: unknown,
    url: string, init: RequestInit | undefined): Promise<HomeDomainAnswer | undefined> {
    const route = new URL(path, url).pathname;
    const seed = record?.answers.get(`${method} ${path}`) ?? record?.answers.get(path)
        ?? record?.answers.get(`${method} ${route}`) ?? record?.answers.get(route);
    return await seed?.select?.(input, { signal: init?.signal, url, init }) ?? seed;
}

async function renderHomeDomainAnswer(answer: HomeDomainAnswer, path: string, method: string, input: unknown,
    signal: AbortSignal | null | undefined): Promise<Response> {
    if (answer.respondAfter) await waitForNetworkResponseForTests(answer.respondAfter, signal);
    // A lost response retains its original whole-request failure semantics.
    if (answer.dispatchThenFail) throw new TypeError('Failed to fetch');
    const responseBody = path === ARTIFACT_CREATE_PATH
        && method === 'POST'
        && (answer.status ?? 200) >= 200 && (answer.status ?? 200) < 300
        && input && typeof input === 'object'
        && !Array.isArray(input)
        && answer.body && typeof answer.body === 'object'
        && !Array.isArray(answer.body)
        ? { ...(answer.body as Record<string, unknown>), id: (input as { id?: unknown }).id }
        : answer.body;
    const serialized = responseBody === undefined ? '' : JSON.stringify(responseBody);
    const bodyAfter = answer.bodyAfter;
    const body = answer.status === 204 ? null : bodyAfter ? new ReadableStream<Uint8Array>({
        start(controller) {
            void waitForNetworkResponseForTests(bodyAfter, signal).then(() => {
                controller.enqueue(new TextEncoder().encode(serialized));
                controller.close();
            }, error => controller.error(error));
        },
    }) : serialized;
    const headers = new Headers(answer.headers);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    return new Response(body, { status: answer.status ?? 200, headers });
}

/**
 * Answers one request from whichever Home the endpoint belongs to.
 *
 * Shared by both network boundaries so a Home has exactly one set of answers no
 * matter which transport a path arrives on.
 */
const compactSessionLists = new WeakMap<HomeGovernanceHarness, RuntimeFetch>();

async function answerForEndpoint(
    current: HomeGovernanceHarness,
    _serverUrl: string,
    url: string,
    init: RequestInit | undefined,
    _token: string | null,
): Promise<Response> {
    let request = compactSessionLists.get(current);
    if (!request) {
        request = createCompactSessionListFetchBoundary(async (path, requestInit) => {
            const origin = new URL(path).origin;
            const bearer = new Headers(requestInit.headers).get('authorization');
            return answerForEndpointBody(current, origin, path, requestInit, bearer?.replace(/^Bearer /, '') ?? null);
        }, { preferExactSnapshot: true });
        compactSessionLists.set(current, request);
    }
    try { return await request(url, init ?? {}); }
    finally { notifyHomeRequests(current); }
}

/** A private details page over a seeded list page: each row comes from that Automation's own answer. */
async function composeAutomationDetailsPage(record: HomeRecord, page: Pick<AutomationDefinitionListResponse, 'automations' | 'nextCursor'>,
    request: Readonly<{ url: string; init: RequestInit | undefined; signal?: AbortSignal | null }>): Promise<HomeDomainAnswer> {
    const rows = [];
    for (const row of page.automations) {
        const exactPath = `/v3/automations/${encodeURIComponent(row.id)}`;
        const detail = await selectHomeDomainAnswer(record, exactPath, 'GET', null, new URL(exactPath, request.url).href, request.init);
        if (!detail) return { status: 404, body: { error: 'automation_not_found' } };
        const result = await renderHomeDomainAnswer(detail, exactPath, 'GET', null, request.signal);
        if (!result.ok) return { status: result.status, body: await result.json() };
        rows.push(await result.json());
    }
    return { body: AutomationDefinitionDetailsResponseSchema.parse({ automations: rows, nextCursor: page.nextCursor }) };
}

async function answerForEndpointBody(
    current: HomeGovernanceHarness,
    serverUrl: string,
    url: string,
    init: RequestInit | undefined,
    token: string | null,
): Promise<Response | undefined> {
    const body = init?.body;
    const record = current.findByServerUrl(serverUrl);
    const path = url.startsWith(serverUrl) ? url.slice(serverUrl.length) : url;

    let input: unknown = null;
    try {
        input = typeof body === 'string' ? JSON.parse(body) : null;
    } catch {
        input = null;
    }
    const method = (init?.method ?? 'GET').toUpperCase();
    current.requests.push(Object.freeze({
        serverId: record?.serverId ?? '',
        serverUrl,
        path,
        method,
        input,
        token,
    }));
    notifyHomeRequests(current);

    const route = new URL(path, serverUrl).pathname;
    let answer = await selectHomeDomainAnswer(record, path, method, input, url, init);
    if (answer && answer.status === undefined && method === 'POST' && route === '/v3/automations/query') {
        // Rows seeded for this route say nothing about an Event's declaration; a Home without one answers so.
        const events = AutomationTriggerEventDeclarationsRequestSchema.safeParse(input);
        if (events.success && !AutomationTriggerEventDeclarationsResponseSchema.safeParse(answer.body).success) answer = { body: {
            triggerEvents: events.data.triggerEventDeclarations.map(({ eventRef }) => ({ event: eventRef, payloadSchema: null })) } };
    }
    if (answer && record && method === 'POST' && route === '/v3/automations/query'
        && input && typeof input === 'object' && 'details' in input && input.details === true
        && !AutomationDefinitionDetailsResponseSchema.safeParse(answer.body).success) {
        // One seeded list page also answers the private read of the same rows, as a Home does.
        const page = AutomationDefinitionListResponseSchema.safeParse(answer.body);
        if (page.success) answer = { ...answer, ...await composeAutomationDetailsPage(record, page.data, { url, init, signal: init?.signal }) };
    }
    if (answer && record && method === 'GET' && route === '/v1/deployments/environments'
        && new URL(url).searchParams.get('includeArtifacts') === 'true') {
        const page = DeploymentEnvironmentListResultV1Schema.safeParse(answer.body);
        if (page.success && page.data.ok) {
            const { items, currentDeployments, servingDeployments, liveAddressDomains } = page.data;
            const exact = new URL(url).searchParams.has('environmentIds');
            const addresses = new Set((servingDeployments ?? []).map(receipt => receipt.environmentId));
            const ids = new Set([
                ...items.filter(row => !row.contentRedacted).map(row => row.contentArtifactId),
                ...(exact ? [] : [...currentDeployments ?? [], ...servingDeployments ?? [],
                    ...(liveAddressDomains ?? []).filter(row => addresses.has(row.environmentId))].map(row => row.contentArtifactId)),
            ]);
            const artifacts = [...ids].flatMap(id => {
                const stored = id === null ? null : record.artifacts.read(id);
                return stored ? [projectArtifactBoundaryReadRow(stored)] : [];
            });
            return renderHomeDomainAnswer({ ...answer, body: { ...page.data, artifacts } }, path, method, input, init?.signal);
        }
    }
    if (!answer && record && method === 'POST' && route === '/v2/usage/query-batch') {
        const batch = createUsageQueryBatchHttpBoundary(async request => {
            if (request.path === '/v2/usage/query-batch') return undefined;
            const selected = await selectHomeDomainAnswer(record, request.path, request.method, request.body,
                request.url.href, init);
            return selected ? renderHomeDomainAnswer(selected, request.path, request.method, request.body, request.signal) : undefined;
        }, []);
        return batch({ home: record.serverId, method, path: route, url: new URL(url), accountId: record.accountId,
            headers: new Headers(init?.headers), body: input, signal: init?.signal });
    }
    if (!answer && record && method === 'POST' && route === '/v1/machines/read-batch') {
        const demand = MachineReadBatchRequestV1Schema.parse(input);
        const results: unknown[] = [];
        for (const machineId of demand.machineIds) {
            const exactPath = `/v1/machines/${encodeURIComponent(machineId)}`;
            const exactUrl = new URL(exactPath, serverUrl).href;
            const exactInit = { ...init, method: 'GET', body: undefined };
            const selected = await selectHomeDomainAnswer(record, exactPath, 'GET', null, exactUrl, exactInit);
            if (!selected) { results.push({ machineId, status: 'not_found' }); continue; }
            const response = await renderHomeDomainAnswer(selected, exactPath, 'GET', null, init?.signal);
            if (response.status === 404) { results.push({ machineId, status: 'not_found' }); continue; }
            if (!response.ok) return response;
            const body: unknown = await response.json();
            const machine: unknown = body && typeof body === 'object' ? Reflect.get(body, 'machine') : undefined;
            if (machine === null) results.push({ machineId, status: 'not_found' });
            else results.push({ machineId, status: 'found', machine });
        }
        // Do not repair sparse fixtures or invent authority: validate the actual wire rows once.
        return Response.json(MachineReadBatchResponseV1Schema.parse({ results }));
    }
    if (!answer && record && method === 'POST' && route === '/v2/sessions/read-batch') {
        return undefined;
    }
    if (!answer && method === 'GET' && route === '/v1/account/profile') {
        let accountId: string | null = null;
        try { accountId = token ? parseToken(token) : null; } catch { /* Invalid external bearer stays unauthenticated. */ }
        return accountId ? Response.json(AccountProfileSchema.parse({ id: accountId }))
            : Response.json({ error: 'Not authenticated' }, { status: 401 });
    }
    if (!answer) {
        const artifactResponse = record?.artifacts.handle(path, init);
        if (artifactResponse) return await artifactResponse;
    }
    if (!answer && /^\/v2\/sessions\/[^/]+$/.test(route)) return undefined;
    // Every Home makes the sign-in this Account's work takes to another person's computer.
    const otherComputerSignIn = answer ? null
        : answerOtherComputerSignInForTests(new URL(path, serverUrl), init, record && token ? parseToken(token) : null);
    if (otherComputerSignIn) return otherComputerSignIn;
    // A Home decides eligibility's `homeAdministration` with the same check as its governance read, so a case that
    // answers only that read is modelling a Home that serves it (its answer may still be a refusal). A case that
    // answers eligibility itself, or neither, keeps its own answer.
    if (!answer && record && route === '/v1/home/governance/eligibility/get'
        && (record.answers.has('/v1/home/governance/get') || record.answers.has('POST /v1/home/governance/get'))) {
        return Response.json(HomeGovernanceEligibilityV1Schema.parse({
            teamsEnabled: false, createTeam: false, createTeamForChosenAccount: false, homeAdministration: true,
        }));
    }
    // A Home that was given no answer for this path behaves like one that does
    // not serve it, rather than silently succeeding.
    if (!answer) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    return renderHomeDomainAnswer(answer, path, method, input, init?.signal);
}

/**
 * Installs the external HTTP port. Both request orchestration paths remain
 * real and converge on runtimeFetch, so authentication, reachability and
 * captured-Account retirement cannot be bypassed by this fixture.
 */
export function installHomeGovernanceBoundaries(harness: HomeGovernanceHarness): void {
    bindHomeGovernanceHttpBoundary(harness);

    vi.doUnmock('@/sync/http/client');
    vi.doUnmock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
}

/**
 * Waits for a Home Administration render behind this harness's real request
 * boundary, and fails with the assertion itself once the render has stopped
 * moving.
 *
 * The wait keeps going while the case makes progress: the harness serves a
 * request, or the assertion fails differently (the rendered tree changed). A
 * busy host only slows that progress down, so a slow render still settles
 * green. Once neither has moved for {@link HOME_GOVERNANCE_QUIET_MS}, the state
 * the assertion waits for is not coming, and the wait rejects with the
 * assertion's own error instead of letting the case run into its timeout
 * ("Test timed out" hides what never rendered and costs the full budget).
 * The outer bound is still the runner's own `testTimeout`, never a second,
 * shorter deadline for a case that keeps progressing.
 */
export async function waitForHomeGovernance<T>(assertion: () => T | Promise<T>): Promise<T> {
    let lastProgressAt = readWallClock();
    let lastFailure: string | undefined;
    const harness = installed.current;
    const listeners = harness ? homeRequestListeners.get(harness) : undefined;
    const onRequest = () => { lastProgressAt = readWallClock(); };
    listeners?.add(onRequest);
    try {
        const outcome = await vi.waitFor(async (): Promise<{ held: true; value: T } | { held: false; error: unknown }> => {
            try {
                return { held: true, value: await assertion() };
            } catch (error) {
                const failure = error instanceof Error ? error.message : String(error);
                const at = readWallClock();
                if (failure !== lastFailure) {
                    lastFailure = failure;
                    lastProgressAt = at;
                }
                if (at - lastProgressAt >= HOME_GOVERNANCE_QUIET_MS) return { held: false, error };
                throw error;
            }
        }, { timeout: resolveRunnerTestTimeoutMs() });
        if (!outcome.held) throw outcome.error;
        return outcome.value;
    } finally {
        listeners?.delete(onRequest);
    }
}

/**
 * How long a waited-for render may show no progress before the wait reports
 * its assertion, derived from measurement: across the 339 suites that use
 * this wait (2026-10-25, four shard partitions on a loaded worker), the
 * longest stretch a passing wait spent with no harness request and an
 * unchanged failure was 4.8 s (a production refetch timer under real timers);
 * most were under 2.5 s. Four times that maximum keeps a slow host green while
 * a render that is not coming fails in a third of the case budget.
 */
const HOME_GOVERNANCE_QUIET_MS = 20_000;
// Captured at module evaluation so a case that installs fake timers later
// still measures quiet in real time, the same clock `vi.waitFor` bounds with.
const readWallClock = Date.now;
