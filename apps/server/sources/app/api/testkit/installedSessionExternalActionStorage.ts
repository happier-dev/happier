import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { homeConfigSnapshotPostgresQueryMock } from '../../home/settings/homeConfigSnapshot.testkit';
import { createDbMocks, inTxPostgresControlStatementMock, matchesDbMockWhere } from './dbMocks';
import type { MachineAdmissionFacts } from '../../machines/machineAccess';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { ProjectSourceOwnerV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { TeamRecord } from '../../teams/projections';
import type { ResourceGrantAccessFacts } from '../../teams/resourceGrantAccess';
import type { ProjectSourceAccessCapture } from '../../projects/sources/projectSourceReadCapture';
import type { Prisma } from '@prisma/client';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';

/** Database I/O boundary for the real Home issuer and installed-Session MCP journey. */
export function createInstalledSessionExternalActionStorage() {
    const publicKey: Uint8Array = new Uint8Array();
    const accountGrants: Array<{
        accountId: string;
        accessLevel: MachineAdmissionFacts['grants'][number]['accessLevel'];
        account: NonNullable<MachineAdmissionFacts['grants'][number]['account']>;
    }> = [];
    const state = {
        accountId: 'account', machineId: 'machine', sessionId: 'session', installationId: 'installation',
        homeId: 'srv_proposal_admission', bound: true, publisherBound: true,
        publicKey, metadata: encodePlainMachineStoredContent({}),
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null as Date | null,
        accountGrants,
        machineAccountId: undefined as string | undefined,
        operationProtocolCapabilities: {} as unknown,
        operationProtocolCapabilitiesRevision: 0,
        sessionIds: new Set<string>(), directReportSessionIds: new Set<string>(),
        sessionOwners: new Map<string, string>(),
        sessionAccessKeyIds: new Set<string>(),
        creation: {
            team: null as TeamRecord | null,
            membershipActive: true,
            artifact: { id: 'create-candidate', accountId: 'account', kind: null as string | null,
                accountGrants: [] as ResourceGrantAccessFacts['accountGrants'] },
        },
        deploymentRead: {
            enabled: false, sourceReadable: true,
            candidate: { id: 'candidate', headerVersion: 1, bodyVersion: 1, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 },
            source: { id: 'source', revision: 1, deletedAt: null as Date | null, name: 'App', repository: null, repositorySetByAccountId: null, defaultRef: null, subdir: null,
                audience: [], owner: ProjectSourceOwnerV1Schema.parse({ kind: 'account', accountId: 'account' }), createdByAccountId: 'account', attachments: [],
                createdAt: new Date(1), updatedAt: new Date(1) },
            environment: { id: 'staging', projectSourceId: 'source', revision: 1, runtimeTargetLinkId: 'runtime',
                deployerMode: 'members', controllerMachineId: 'machine', protection: 'nonProduction', purpose: 'standard',
                contentHeaderVersion: 1, contentBodyVersion: 1, previewTemplateEnvironmentId: null,
                buildMachineId: 'machine', deletedAt: null as Date | null, contentArtifactId: 'environment-content' },
            link: { id: 'runtime', revision: 1, environmentId: 'staging', role: 'runtime', sourceKind: 'host', targetKind: 'ownServer',
                predecessorTargetLinkId: null as string | null,
                activeDeploymentId: 'active-receipt', deletedAt: null as Date | null, detachedAt: null as Date | null,
                contentArtifactId: 'runtime-content', contentHeaderVersion: 1, contentBodyVersion: 1, machines: [{ machineId: 'machine', installationId: 'installation', state: 'active' }] },
            receipt: { id: 'active-receipt', environmentId: 'staging', targetLinkId: 'runtime', contentArtifactId: 'receipt-content',
                contentHeaderVersion: 1, contentBodyVersion: 1 },
        },
    };
    const account = { id: state.accountId, status: 'active', tokenEpoch: 1,
        encryptionMode: 'plain', accountScopedWriteV2At: null as Date | null };
    const otherAccount = { ...account, id: 'other-account' };
    const machine = () => ({ id: state.machineId, accountId: state.machineAccountId ?? state.accountId, kind: 'persistent',
        installationId: state.installationId, installationMlDsa65PublicKey: state.publicKey,
        revokedAt: state.revokedAt, replacedByMachineId: null, active: true,
        lastActiveAt: new Date(2), createdAt: new Date(1), updatedAt: new Date(2),
        metadata: state.metadata, daemonState: null, dataEncryptionKey: state.dataEncryptionKey,
        operationProtocolCapabilities: state.operationProtocolCapabilities,
        operationProtocolCapabilitiesRevision: state.operationProtocolCapabilitiesRevision,
        account: state.machineAccountId === otherAccount.id ? otherAccount : account, grants: state.accountGrants.map(grant => ({ ...grant,
            id: 'fixture-' + grant.accountId, principalKind: 'account', teamId: null, teamGroupId: null,
            team: null, teamGroup: null,
        })) });
    type MachineWhere = { id?: string; accountId?: string; installationId?: string; revokedAt?: null; replacedByMachineId?: null };
    const readMachine = async ({ where }: { where: MachineWhere }) => {
        const row = machine();
        return Object.entries(where).every(([field, expected]) => row[field as keyof typeof row] === expected) ? row : null;
    };
    // Session rows and exact access keys are persistent database facts only;
    // real Home admission still decides physical Machine requester authority.
    const sessionFields = createDbMocks({ session: [] }).db.session.fields;
    const readSession = (id: string) => {
        if (!state.bound || id !== state.sessionId && !state.sessionIds.has(id)) return null;
        const accountId = state.sessionOwners.get(id) ?? state.accountId;
        return { id, accountId, account: accountId === otherAccount.id ? otherAccount : account,
            active: true, archivedAt: null, lastActiveAt: new Date(2),
            publisherGeneration: 1n, publisherGenerationLastActiveAt: new Date(2),
            shares: [], teamGrants: [], groupGrants: [] };
    };
    const readSessions = () => [...new Set([state.sessionId, ...state.sessionIds])].flatMap(id => {
        const row = readSession(id);
        return row ? [row] : [];
    });
    const environmentRow = () => ({ ...state.deploymentRead.environment,
        targetLinks: [state.deploymentRead.link], runtimeTargetLink: state.deploymentRead.link, domains: [],
    });
    // The Environment a promotion takes its receipt from.
    const environmentRows = () => state.deploymentRead.enabled ? [environmentRow(), { ...environmentRow(), id: 'source-environment',
        runtimeTargetLinkId: 'source-runtime', contentArtifactId: 'source-environment-content', targetLinks: [] }] : [];
    const receiptRow = () => ({ ...state.deploymentRead.receipt, targetLink: state.deploymentRead.link });
    const receiptRows = () => state.deploymentRead.enabled ? [receiptRow(), { ...receiptRow(), id: 'source-receipt',
        environmentId: 'source-environment', targetLinkId: 'source-runtime', contentArtifactId: 'source-receipt-content' }] : [];
    const sourceRows = () => state.deploymentRead.enabled && state.deploymentRead.sourceReadable
        ? [state.deploymentRead.source] : [];
    /** The rows one PostgreSQL statement returns for a Source access read; the real evaluators decide access. */
    const sourceAccessCapture = (actor: typeof account, requestedIds: readonly string[]): ProjectSourceAccessCapture => {
        const { team, membershipActive } = state.creation;
        const isOwner = actor.id === account.id;
        const teamRows = team ? [team].map(({ directorySources: _directorySources, ...row }) => row) : [];
        return {
            actor: { id: actor.id, status: actor.status as 'active', homeRole: 'member', publicKey: null,
                encryptionMode: actor.encryptionMode as 'plain' | 'e2ee' },
            sources: sourceRows().filter(row => requestedIds.includes(row.id)).map(row => ({ ...row,
                deletedAt: row.deletedAt?.getTime() ?? null, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime() })),
            teams: teamRows.map(row => ({ ...row, planEndsAt: row.planEndsAt?.getTime() ?? null, archivedAt: row.archivedAt?.getTime() ?? null })),
            memberships: team && membershipActive ? [{ teamId: team.id, membership: { id: isOwner ? 'source-team-owner' : 'source-team-member',
                role: isOwner ? 'owner' : 'member', status: 'active', managedExternally: false } }] : [],
            ownerCounts: team && membershipActive ? [{ teamId: team.id, count: 1 }] : [], groups: [],
            home: null, providers: [], connections: [], installations: [], hasPasswordCredential: false, identities: [],
        };
    };
    const readAccount = async ({ where, select }: { where: { id: string }; select?: { Machine?: unknown } }) => {
        const row = where.id === account.id ? account : where.id === otherAccount.id ? otherAccount : null;
        // Neither fixture Account limits Machine drive reach or owns a restricted Machine.
        return row && select?.Machine ? { ...row, machineDriveReach: null, Machine: [] } : row;
    };
    const reader = {
        ...homeConfigSnapshotPostgresQueryMock,
        // Substitute the database clock query alongside Home snapshot SQL.
        async $queryRawUnsafe(query: string, id?: unknown): Promise<unknown[]> {
            // Account admission locks its row before it reads it.
            if (/^(?:WITH .*)?SELECT "id" FROM "Account" WHERE .* FOR (?:KEY SHARE|NO KEY UPDATE|UPDATE)/su.test(query)) {
                return [account, otherAccount].filter(row => [id].flat().includes(row.id)).map(row => ({ id: row.id }));
            }
            if (query === 'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::double precision AS milliseconds') {
                return [{ milliseconds: Date.now() }];
            }
            // One statement projects each Session with its shares; no Session here is shared.
            if (query.includes('FROM "Session" s') && query.includes('AS "grants"')) {
                return [id].flat().flatMap(sessionId => {
                    const row = readSession(String(sessionId));
                    return row ? [{ id: row.id, accountId: row.accountId, accountStatus: row.account.status, primaryTeamId: null,
                        archivedAt: row.archivedAt, runtimeMachineTarget: null, seq: 0, currentStorageState: 'canonical',
                        acceptedThroughServerSeq: null, materializationPublicationId: null, materializedThroughSourceAt: null,
                        publishedThroughServerSeq: null, metadataLayoutVersion: 1, latestTurnId: null,
                        updatedAt: new Date(2), grants: row.shares }] : [];
                });
            }
            // Ordinary installed Machines have no managed wake binding in this database fixture.
            if (query.includes('FROM "ManagedMachine"')) return [];
            return homeConfigSnapshotPostgresQueryMock.$queryRawUnsafe.call(reader, query, id);
        },
        // The real transaction owner now establishes a PostgreSQL read snapshot.
        // Replace only that database command, leaving currentness/policy real.
        ...inTxPostgresControlStatementMock,
        async $queryRaw(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Promise<unknown[]> {
            if (Array.isArray(query)) return inTxPostgresControlStatementMock.$queryRaw(query as TemplateStringsArray, ...values);
            const statement = query as Prisma.Sql;
            if (statement.sql.includes('WITH capture_sources AS MATERIALIZED')) {
                const ids = statement.values.find((value): value is string => typeof value === 'string' && value.startsWith('['));
                return [{ capture: sourceAccessCapture(statement.values.includes(otherAccount.id) ? otherAccount : account, JSON.parse(ids ?? '[]')) }];
            }
            // No signed 0.2 pairing has ended in this database.
            if (statement.sql.includes('"TerminalSignInMachine"')) return [];
            // Current sealing installation and presence of an Environment's Machines.
            if (/FROM ["`]Machine["`] m JOIN ["`]Account["`] a/.test(statement.sql)) {
                const row = machine();
                return statement.values.includes(row.id) ? [{ id: row.id, installationId: row.installationId, sealingKey: 1,
                    accountStatus: row.account.status, active: row.active, lastActiveAt: row.lastActiveAt,
                    revokedAt: row.revokedAt, replacedByMachineId: row.replacedByMachineId }] : [];
            }
            throw new Error('Unexpected fixture SQL');
        },
        account: { findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
            (await Promise.all(where.id.in.map(id => readAccount({ where: { id } })))).filter(row => row !== null),
            findUnique: readAccount, findUniqueOrThrow: async (args: { where: { id: string } }) => {
            const row = await readAccount(args);
            if (!row) throw new Error('Unknown fixture Account');
            return row;
        } },
        machine: { findUnique: readMachine, findFirst: readMachine,
            findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
                where.id.in.includes(state.machineId) ? [machine()] : [],
        },
        ephemeralRunnerActivation: { findFirst: async () => null },
        managedMachine: { findFirst: async () => null, findMany: async () => [] },
        session: {
            fields: sessionFields,
            findFirst: async ({ where }: { where: unknown }) => readSessions().find(row => matchesDbMockWhere(row, where)) ?? null,
            findUnique: async ({ where }: { where: { id: string } }) => readSession(where.id),
            findMany: async ({ where }: { where: unknown }) => readSessions().filter(row => matchesDbMockWhere(row, where)),
        },
        sessionFollowEdge: { findMany: async ({ where }: { where: { relation: string; destinationSessionId: { in: string[] } } }) =>
            where.relation === 'manager' && where.destinationSessionId.in.includes(state.sessionId)
                ? [...state.directReportSessionIds].map(sourceSessionId => ({ sourceSessionId })) : [],
        },
        team: { findMany: async ({ where }: { where: unknown }) => state.creation.team
            && matchesDbMockWhere(state.creation.team, where) ? [state.creation.team] : [] },
        teamMembership: { findMany: async ({ where }: { where: unknown }) => {
            const team = state.creation.team;
            if (!team || !state.creation.membershipActive) return [];
            const row = { id: 'source-team-owner', teamId: team.id, accountId: state.accountId, role: 'owner', status: 'active',
                account, provisionedIdentity: null, identityConnectionManagement: null };
            const recipient = { ...row, id: 'source-team-member', accountId: otherAccount.id, role: 'member', account: otherAccount };
            return [row, recipient].filter(candidate => matchesDbMockWhere(candidate, where));
        } },
        teamGroupMembership: { findMany: async () => [] },
        // No Session here is shared with a named person.
        sessionGrant: { findMany: async () => [] },
        accessKey: { findUnique: async ({ where }: { where: { accountId_machineId_sessionId: { accountId: string; machineId: string; sessionId: string } } }) => {
            const key = where.accountId_machineId_sessionId;
            const session = readSession(key.sessionId);
            return state.bound && session?.accountId === key.accountId && key.machineId === state.machineId
                && (key.sessionId === state.sessionId || state.sessionAccessKeyIds.has(key.sessionId))
                ? { machine: machine(), session, data: 'existing-session-machine-key', dataVersion: 1,
                    createdAt: new Date(0), updatedAt: new Date(0) } : null;
        } },
        repeatKey: { findUnique: async () => null },
        simpleCache: { findUnique: async () => ({ value: state.homeId }) },
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
        projectSource: {
            findUnique: async ({ where }: { where: unknown }) => sourceRows().find(row => matchesDbMockWhere(row, where)) ?? null,
            findMany: async ({ where }: { where: unknown }) => sourceRows().filter(row => matchesDbMockWhere(row, where)),
        },
        projectDeploymentDefaults: { findUnique: async () => null, findFirst: async () => null },
        artifactGrant: { findMany: async () => [] },
        artifact: {
            findUnique: async ({ where }: { where: { id: string } }) => where.id === state.creation.artifact.id
                ? state.creation.artifact : state.deploymentRead.enabled && where.id === state.deploymentRead.candidate.id
                    ? state.deploymentRead.candidate : null,
            findFirst: async ({ where }: { where: unknown }) => {
                const row = { ...state.creation.artifact, account, teamGrants: [], groupGrants: [],
                    pluginUiArtifact: null, packageAssetRelease: null, deletedAt: null };
                const { enabled, candidate } = state.deploymentRead;
                const prepared = { ...row, ...candidate, accountId: state.accountId, accountGrants: [],
                    deploymentEnvironments: [], deploymentTargetLinks: [], deployments: [], deploymentDomains: [] };
                return [row, ...(enabled ? [prepared] : [])].find(artifact => matchesDbMockWhere(artifact, where)) ?? null;
            },
        },
        deploymentEnvironment: {
            findUnique: async ({ where }: { where: unknown }) => environmentRows().find(row => matchesDbMockWhere(row, where)) ?? null,
            findFirst: async ({ where }: { where: unknown }) => environmentRows().find(row => matchesDbMockWhere(row, where)) ?? null,
            findMany: async ({ where }: { where: unknown }) => environmentRows().filter(row => matchesDbMockWhere(row, where)),
        },
        deploymentDomain: { count: async () => 0, findFirst: async () => null, findMany: async () => [] },
        deploymentTargetLink: {
            count: async ({ where }: { where: unknown }) => Number(state.deploymentRead.enabled
                && matchesDbMockWhere(state.deploymentRead.link, where)),
            findFirst: async ({ where }: { where: unknown }) => state.deploymentRead.enabled
            && matchesDbMockWhere(state.deploymentRead.link, where) ? state.deploymentRead.link : null,
            findMany: async ({ where }: { where: unknown }) => state.deploymentRead.enabled
                && matchesDbMockWhere(state.deploymentRead.link, where) ? [{ ...state.deploymentRead.link, accountGrants: [], teamGrants: [],
                    groupGrants: [], environment: { projectSourceId: state.deploymentRead.source.id } }] : [] },
        deployment: {
            count: async ({ where }: { where: unknown }) => Number(state.deploymentRead.enabled
                && matchesDbMockWhere(state.deploymentRead.receipt, where)),
            findUnique: async ({ where }: { where: { id: string } }) => receiptRows().find(row => row.id === where.id) ?? null,
            findFirst: async ({ where }: { where: unknown }) => receiptRows().find(row => matchesDbMockWhere(row, where)) ?? null,
        },
    };
    const db = { ...reader, $transaction: async <T>(run: (tx: typeof reader) => Promise<T>) => run(reader) };
    return { db, state, account, otherAccount };
}

export const installedSessionExternalActionStorage = createInstalledSessionExternalActionStorage();

/** Cross-owner composed tests reach Home through this server-owned boundary. */
export async function startPhysicalOwnerSessionRpcBoundary(input: Readonly<{
    installation: MachineInstallationIdentityV1;
    receive(request: SocketRpcRequestPayload): Promise<unknown>;
}>) {
    const [{ auth }, { registerMachineAdmissionRoutes }, { rpcHandler }, { createAuthenticatedTestApp },
        { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler },
        { evaluateAccountStoredContentCompatibility }, { RPC_METHODS }, { SOCKET_RPC_EVENTS }, { accessKeysRoutes }, { featuresRoutes }] = await Promise.all([
        import('../../auth/auth'), import('../routes/machines/registerMachineAdmissionRoutes'), import('../socket/rpcHandler'),
        import('./sqliteFastify'), import('./socketHarness'), import('../../clientCompatibility/accountStoredContentCompatibility'),
        import('@happier-dev/protocol/rpc/methods'), import('@happier-dev/protocol/socketRpc'),
        import('../routes/accessKeys/accessKeysRoutes'), import('../routes/features/featuresRoutes'),
    ]);
    await auth.init();
    const { state } = installedSessionExternalActionStorage;
    state.installationId = input.installation.installationId;
    state.publicKey = deriveMachineInstallationMlDsa65PublicKey(decodeBase64(input.installation.privateKey, 'base64url'));
    state.bound = true;
    state.operationProtocolCapabilities = {};
    state.operationProtocolCapabilitiesRevision = 0;
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const observedHttp: Array<{ route: string; status: number }> = [];
    const startedHttp: string[] = [];
    app.addHook('onRequest', async (request: FastifyRequest) => { startedHttp.push(request.url.split('?')[0]); });
    app.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
        const route = request.routeOptions.url;
        if (route !== undefined) observedHttp.push({ route, status: reply.statusCode });
    });
    registerMachineAdmissionRoutes(app);
    accessKeysRoutes(app);
    featuresRoutes(app);
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const ownerToken = await auth.createToken('account', undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
    const compatibility = evaluateAccountStoredContentCompatibility({ status: 'missing' });
    const target = { id: 'actual-session-receiver', connected: true, data: { clientType: 'session-scoped', userId: 'account', sessionId: 'session',
        sessionScopedBinding: { sessionId: 'session', machineId: 'machine', proof: 'machine-access-key' },
        accountStoredContentCompatibility: compatibility }, timeout: () => ({ emitWithAck: async (_event: string, request: SocketRpcRequestPayload) => input.receive(request) }) };
    const method = `session:${RPC_METHODS.PREVIEW_ENV}`;
    const io = createSocketRoomDiscoveryHarness(async room => room === target.id || room === `rpc:account:${method}` ? [target] : []);
    return {
        baseUrl, ownerToken, homeId: state.homeId, observedHttp, startedHttp,
        withdraw: () => { state.bound = false; },
        close: async () => { await app.close(); },
        call: async (authority: 'present_user' | 'account_automation', sessionSource = false): Promise<unknown> => {
            const token = authority === 'present_user' ? ownerToken
                : await auth.createToken('account', undefined, { signIn: { none: "readiness" }, kind: 'terminal', authority: 'account_automation' });
            const socket = Object.assign(createAuthenticatedFakeSocket({ data: {
                userId: state.accountId, clientType: sessionSource ? 'session-scoped' : 'user-scoped', authAuthority: authority,
                authTokenKind: authority === 'present_user' ? 'account' : 'terminal', tokenEpoch: 1,
                accountStoredContentCompatibility: compatibility,
                ...(sessionSource ? { sessionId: 'session', sessionScopedBinding: target.data.sessionScopedBinding } : {}),
            } }), { handshake: { auth: { token } } });
            rpcHandler('account', socket as unknown as import('socket.io').Socket, { io });
            let result: unknown;
            await getSocketHandler(socket, SOCKET_RPC_EVENTS.CALL)({ method,
                params: { keys: ['MI1_OWNER_PREVIEW'], extraEnv: { MI1_OWNER_PREVIEW: 'owned-preview' } } },
                (response: unknown) => { result = response; });
            return result;
        },
    };
}
