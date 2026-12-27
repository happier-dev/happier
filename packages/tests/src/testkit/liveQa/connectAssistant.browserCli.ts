/**
 * Check the loaded Home and App revision before running on an approved Plain QA bed.
 * From the repository root:
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/connectAssistant.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --loaded-sha=OBSERVED_SHA
 * An isolated fixture may use HTTP loopback origins.
 * Pass --browser-cdp with the loopback endpoint of a lane-owned managed browser.
 * Add --check-config to validate arguments without contacting the bed.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, expect, type Page } from '@playwright/test';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    FeaturesResponseSchema,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    decodePlainArtifactStoredContent,
    encodePlainArtifactStoredContent,
    projectSessionSharedMetadataV1,
} from '@happier-dev/protocol';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
    AccountApiTokenChildCreateRequestV1Schema,
    AccountApiTokensCreateActionOutputV1Schema,
    AccountApiTokensServerErrorV1Schema,
    AccountApiTokensListActionOutputV1Schema,
    accountApiTokenLabelBindingV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import {
    PROJECT_ACCOUNT_ROWS_ROUTE_V1,
    ProjectAccountRowMutationRequestV1Schema,
    ProjectAccountRowMutationResponseV1Schema,
} from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { connectRemoteMcpClient, createRemoteMcpOutputRedaction, type RemoteBridgeConfig } from '../../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../auth';
import { seedCliAuthForTestAccount } from '../cliAuth';
import { startTestDaemon } from '../daemon/daemon';
import { repoRootDir } from '../paths';
import { gotoCommittedWithRetries } from '../uiE2e/pageNavigation';

const onePixelPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==';
const profileDraft = 'settings-actions:approval-profile-draft';
const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);

function configuration() {
    const { values } = parseArgs({ options: {
        'home-url': { type: 'string' }, 'bed-url': { type: 'string' },
        'loaded-sha': { type: 'string' }, 'browser-cdp': { type: 'string' },
        'check-config': { type: 'boolean' },
    } });
    function origin(value: string | undefined) {
        const url = new URL(value ?? '');
        const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === 'localhost';
        if (url.href !== `${url.origin}/` || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
            throw new Error('Expected an HTTPS or HTTP loopback origin');
        }
        return url.origin;
    }
    if (!/^[a-f0-9]{40}$/.test(values['loaded-sha'] ?? '')) throw new Error('Expected the observed full revision');
    const cdp = values['browser-cdp'] ? new URL(values['browser-cdp']) : undefined;
    if (cdp && (cdp.protocol !== 'ws:' || cdp.hostname !== '127.0.0.1' || !cdp.port)) {
        throw new Error('Expected the managed loopback WebSocket endpoint');
    }
    return { home: origin(values['home-url']), appOrigin: origin(values['bed-url']),
        revision: values['loaded-sha'], cdp: cdp?.href, checkOnly: values['check-config'] === true };
}

async function chooseProfile(page: Page, profileId: string) {
    await page.getByTestId('mcp-oauth-consent-limited').click({ timeout: 120_000 });
    await page.getByTestId('api-token-grant-actions').click();
    await page.getByTestId(`api-token-grant-actions-choice:profile:${profileId}`).click();
    await page.getByTestId('mcp-oauth-consent-step-done').click();
}

async function consent(page: Page, home: string, profileId?: string) {
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    let code: string | null = null;
    const callback = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/complete') {
            response.writeHead(200).end('Connected');
        } else if (url.pathname === '/callback' && url.searchParams.get('state') === state) {
            code = url.searchParams.get('code');
            response.writeHead(303, { location: '/complete', 'cache-control': 'no-store' }).end();
        } else {
            response.writeHead(404).end();
        }
    });
    callback.listen(0, '127.0.0.1');
    await once(callback, 'listening');
    try {
        const address = callback.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
        const loopback = `http://127.0.0.1:${address.port}`;
        const redirectUri = `${loopback}/callback`;
        const resource = new URL('/mcp', home).href;
        const registration = await fetch(new URL('/oauth/mcp/register', home), {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
                client_name: 'Connect journey', redirect_uris: [redirectUri], grant_types: ['authorization_code'],
                response_types: ['code'], token_endpoint_auth_method: 'none',
            }),
        });
        expect(registration.status).toBe(201);
        const { client_id: clientId } = await registration.json() as { client_id: string };
        const authorize = new URL('/oauth/mcp/authorize', home);
        authorize.search = new URLSearchParams({ response_type: 'code', client_id: clientId,
            redirect_uri: redirectUri, resource, state, scope: 'mcp:tools', code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
        await gotoCommittedWithRetries(page, authorize.href);
        if (profileId) {
            await chooseProfile(page, profileId);
        } else {
            await page.getByTestId('mcp-oauth-consent-read-only').click({ timeout: 120_000 });
        }
        await page.getByTestId('mcp-oauth-consent-connect').click();
        await page.waitForURL(`${loopback}/complete`);
        if (!code) throw new Error('Consent did not deliver an authorization code');
        const exchange = await fetch(new URL('/oauth/mcp/token', home), { method: 'POST', body: new URLSearchParams({
            grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
            code, code_verifier: verifier, resource,
        }) });
        expect(exchange.status).toBe(200);
        return await exchange.json() as { access_token: string; token_id: string };
    } finally {
        const closed = once(callback, 'close');
        callback.close();
        await closed;
    }
}

async function signIn(page: Page, home: string, signingSeed: Uint8Array) {
    const welcome = page.getByTestId('welcome-scan-existing-home');
    const decision = page.getByTestId('brand-hero-get-started');
    await expect(welcome.or(decision).filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
    if (await decision.isVisible()) await decision.click();
    await welcome.click();
    const secret = page.getByTestId('restore-manual-secret-input');
    const manual = page.getByTestId('restore-open-manual');
    await expect(secret.or(manual).filter({ visible: true }).first()).toBeVisible();
    if (await manual.isVisible()) await manual.click();
    try {
        await secret.fill(formatRecoveryKey(signingSeed));
        const signedIn = page.waitForResponse(response => response.ok()
            && new URL(response.url()).origin === home && new URL(response.url()).pathname === '/v1/account/profile');
        void signedIn.catch(() => {});
        await page.getByTestId('restore-manual-submit').click();
        await page.getByRole('dialog', { name: 'This account isn’t encrypted on this Home', exact: true })
            .getByRole('button', { name: 'Continue', exact: true }).click();
        await signedIn;
    } catch {
        throw new Error('The disposable Account did not complete recovery sign-in');
    }
}

type ToolBody = { errorCode?: string; kind?: string; details?: { artifactId?: string } };

async function connect(home: string, bearer: string) {
    const config: RemoteBridgeConfig = {
        transport: 'http', url: new URL('/mcp', home).href,
        headers: { authorization: `Bearer ${bearer}` }, redactionValues: [bearer],
    };
    const redaction = createRemoteMcpOutputRedaction(config);
    try {
        const client = await connectRemoteMcpClient(config, redaction);
        return {
            async call(name: string, args: Record<string, unknown> = {}) {
                const result = await client.callTool({ name, arguments: args });
                const content = Array.isArray(result.content) ? result.content[0] : undefined;
                if (!content || content.type !== 'text') throw new Error('Expected a typed MCP result');
                return { isError: result.isError === true, body: JSON.parse(content.text) as ToolBody };
            },
            async close() {
                try { await client.close(); } finally { redaction.close(); }
            },
        };
    } catch (error) {
        redaction.close();
        throw error;
    }
}

function tool(actionId: 'session.list' | 'projects.list' | 'artifact.list') {
    const name = getActionSpec(actionId).bindings?.mcpToolName;
    if (!name) throw new Error(`Missing registered tool for ${actionId}`);
    return name;
}

async function replay({ home, appOrigin, revision, cdp }: ReturnType<typeof configuration>) {
    console.log(`Connect journey on ${revision} at ${appOrigin}`);
    let phase = 'fixture setup';
    let failed = false;
    const reportFailure = (error: unknown) => {
        failed = true;
        // Playwright diagnostics can include the OAuth callback or entered recovery key.
        const assertion = error instanceof Error ? error.message.match(/(?:Expected:|Received:) (?:[0-9]{3}|true|false)(?=\s|$)/gu) : undefined;
        const line = error instanceof Error ? /connectAssistant\.browserCli\.ts:(\d+):\d+/u.exec(error.stack ?? '')?.[1] : undefined;
        console.error(`FAIL ${phase}${line ? ` at line ${line}` : ''}${assertion?.length ? ` (${assertion.join(', ')})` : ''}`);
    };
    const step = async (label: string, operation: () => Promise<void>) => {
        phase = label;
        await operation();
        console.log(`PASS ${label}`);
    };
    const expectRefused = async (
        client: Awaited<ReturnType<typeof connect>>, actionId: string, input: Record<string, unknown> = {}, machineId?: string,
    ) => {
        const { isError, body } = await client.call(ACTION_EXECUTE_TOOL_NAME, { actionId, input, ...(machineId ? { machineId } : {}) });
        const outcome = isError ? body.errorCode?.match(/^[a-z0-9_]+$/u)?.[0] ?? 'untyped error' : 'answered';
        if (outcome !== 'credential_scope_denied') phase += `: ${actionId} gave ${outcome}`;
        expect(outcome).toBe('credential_scope_denied');
    };
    const features = await fetch(new URL('/v1/features', home));
    expect(features.status).toBe(200);
    const serverId = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
    if (!serverId) throw new Error('Missing bed Home identity');
    const fixture = await createTestAuth(home, { allowPlain: true });
    console.info('Disposable Account provisioned', { accountId: readAccountIdFromToken(fixture.token), serverId });
    let personToken = fixture.token;
    const request = (path: string, body?: unknown) => fetch(new URL(path, home), {
        method: body === undefined ? 'GET' : 'POST', headers: {
            ...headers, authorization: `Bearer ${personToken}`, 'content-type': 'application/json',
        }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let testDir: string | undefined;
    const clients: Awaited<ReturnType<typeof connect>>[] = [];
    const connectRoot = async (bearer: string) => {
        const client = await connect(home, bearer);
        clients.push(client);
        return client;
    };
    try {
        if ('accountMachineKey' in fixture) throw new Error('The Connect bed must allow Plain fixture Accounts');
        const person = await createTestAccountRecoveryAuth(home, fixture);
        personToken = person.token;
        const terminal = await createTestTerminalAuth(home, person);
        testDir = await mkdtemp(join(tmpdir(), 'happier-connect-bed-'));
        const cliHome = join(testDir, 'cli-home');
        const { machineId } = await seedCliAuthForTestAccount({
            cliHome, serverUrl: home, auth: terminal, mode: 'tokenOnly', expectedHomeServerIdentityId: serverId,
        });
        const source = repoRootDir();
        daemon = await startTestDaemon({
            testDir, happyHomeDir: cliHome, requireMachineControlReady: true,
            cliLaunchSpec: { command: process.execPath, cwd: source, args: [
                '--conditions=happier-source', '--import', join(source, 'packages/cli-common/registerSourceRuntime.mjs'),
                join(source, 'apps/cli/src/index.ts'),
            ] },
            env: { ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHome, HAPPIER_SERVER_URL: home,
                HAPPIER_WEBAPP_URL: appOrigin, HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1' },
        });
        const profileId = randomUUID();
        const profileName = 'Connect journey selected actions';
        const artifactId = randomUUID();
        const profile = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: {
            name: profileName, unlistedDefault: 'off', actions: {
                'artifact.list': { enabled: true }, 'session.list': { enabled: true },
                'projects.list': { enabled: true, approvalRequiredSurfaces: ['mcp'] },
            },
        } });
        for (const [id, header, body] of [
            [profileId, buildApprovalProfileArtifactHeaderV1(profile), { body: JSON.stringify(profile) }],
            [artifactId, { title: 'Connect journey Artifact' }, { body: 'Known Artifact' }],
        ] as const) {
            expect((await request('/v1/artifacts', { id, header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent(body), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER })).status).toBe(200);
        }
        const metadata = { path: testDir, host: 'connect-journey', name: 'Connect journey Session' };
        const agentState = { controlledByUser: true, requests: {}, completedRequests: {} };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Invalid Session fixture');
        const session = await request('/v1/sessions', { tag: randomUUID(), encryptionMode: 'plain', dataEncryptionKey: null,
            metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
            sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState })) },
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata), agentState: JSON.stringify(agentState) });
        expect(session.status).toBe(200);
        const { session: { id: sessionId } } = await session.json() as { session: { id: string } };
        const projectId = randomUUID();
        const workspace = { kind: 'workspace-ref', serverId, id: projectId } as const;
        const graph = { kind: 'relationship-graph' } as const;
        const organization = { kind: 'project-organization', serverId, projectKey: projectId } as const;
        const cipher = createProjectAccountRowCipherV1({ mode: 'plain' });
        const project = await request(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/mutate`, ProjectAccountRowMutationRequestV1Schema.parse({
            topologyChange: true, expectedRefs: [], mutations: [
                { key: workspace, expectedRevision: 'absent', content: cipher.seal({ key: workspace, value: {
                    id: projectId, serverId, machineId, rootPath: testDir, label: 'Connect journey Project',
                    createdAtMs: Date.now(), projectKey: projectId,
                } }) },
                { key: graph, expectedRevision: 'absent', content: cipher.seal({ key: graph, value: { relationships: [] } }) },
                { key: organization, expectedRevision: 'absent', content: cipher.seal({ key: organization, value: { hidden: false } }) },
            ],
        }));
        expect(project.status).toBe(200);
        expect(ProjectAccountRowMutationResponseV1Schema.parse(await project.json()).status).toBe('updated');

        phase = 'browser sign-in and two Limited consents';
        browser = cdp ? await chromium.connectOverCDP(cdp) : await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(30_000);
        page.setDefaultNavigationTimeout(120_000);
        const open = async (path: string) => {
            const url = new URL(path, appOrigin);
            url.searchParams.set('happier_hmr', '0');
            if (path === '/') url.searchParams.set('server', home);
            await gotoCommittedWithRetries(page, url.href);
        };
        await open('/');
        await signIn(page, home, fixture.accountSigningSeed);
        console.log('PASS browser signed in to the disposable Plain Account');

        await step('one Read only OAuth bearer reads the known Session and refuses six data-bearing Actions', async () => {
            const readOnly = await consent(page, home);
            const client = await connectRoot(readOnly.access_token);
            const checkSession = async () => {
                const result = await client.call(tool('session.list'));
                expect(result.isError).toBe(false);
                expect(JSON.stringify(result.body)).toContain(sessionId);
            };
            await checkSession();
            // Valid input: a malformed call is refused for its input before its scope is read.
            await expectRefused(client, 'daemon.filesystem.readFile', { rootPath: cliHome, path: 'sample.txt' }, machineId);
            await expectRefused(client, 'computer.clipboard.read', { machineId }, machineId);
            await expectRefused(client, 'browser.automation.download', { v: 1, automationRequestId: randomUUID(),
                browserSessionId: randomUUID(), viewId: randomUUID(), navigationGeneration: 0, requestedBy: 'agent',
                requesterRef: { kind: 'session', id: sessionId }, actionKind: 'download',
                payload: { downloadId: randomUUID(), offset: 0, byteLength: 1 }, timeoutMs: 30_000 }, machineId);
            await expectRefused(client, 'session.workspace.return.prepare', { sessionId, machineId }, machineId);
            await expectRefused(client, 'computer.capture', { machineId }, machineId);
            await expectRefused(client, buildQualifiedPluginContributionKey({ pluginId: 'happier.design', localId: 'actions/sources/extract' }),
                { kind: 'screenshot', imageDataUrl: onePixelPng }, machineId);
            await checkSession();
        });

        const root = await consent(page, home, profileId);
        const second = await consent(page, home, profileId);
        const rootClient = await connectRoot(root.access_token);
        const tokenList = await request(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, {});
        expect(tokenList.status).toBe(200);
        const roots = AccountApiTokensListActionOutputV1Schema.parse(await tokenList.json()).tokens;
        for (const id of [root.token_id, second.token_id]) {
            const grant = roots.find(token => token.tokenId === id)?.grant;
            expect(grant?.approvalProfile?.profileId).toBe(profileId);
            expect(grant?.actionPolicy?.['projects.list']?.approvalRequiredSurfaces).toContain('mcp');
        }
        console.log('PASS two distinct Limited OAuth roots used the same profile');
        const secondClient = await connectRoot(second.access_token);
        const projects = (client: typeof rootClient) => client.call(tool('projects.list'), { serverId, machineId });
        const sessions = (client: typeof rootClient) => client.call(tool('session.list'));
        const artifacts = () => rootClient.call(tool('artifact.list'));

        await step('the chosen Actions return the known Artifact and Session and refuse Discussions', async () => {
            expect(JSON.stringify((await artifacts()).body)).toContain(artifactId);
            expect(JSON.stringify((await sessions(rootClient)).body)).toContain(sessionId);
            await expectRefused(rootClient, 'discussion.list');
        });
        await step('typed Project receipt opens and executes through Inbox', async () => {
            const held = await projects(rootClient);
            console.log('Project receipt', {
                isError: held.isError,
                code: held.body.errorCode?.match(/^[a-z0-9_]+$/u)?.[0],
                kind: held.body.kind?.match(/^[a-z0-9_]+$/u)?.[0],
                hasApprovalArtifact: typeof held.body.details?.artifactId === 'string',
                hasKnownProject: JSON.stringify(held.body).includes(projectId),
            });
            const approvalId = held.body.details?.artifactId;
            if (!approvalId) throw new Error('The held MCP result did not carry an approval Artifact ID');
            expect(held).toMatchObject({ isError: true, body: { errorCode: 'approval_required' } });
            expect(held.body.details).toEqual({ approvalRequestId: approvalId, artifactId: approvalId, status: 'open' });
            expect(JSON.stringify(held.body)).not.toContain(projectId);
            console.log('PASS typed pending receipt contains the open Inbox reference and no Project result');
            await open('/inbox');
            await page.getByTestId(`inbox.approval.${approvalId}`).click({ timeout: 120_000 });
            await page.getByTestId('approvals.approve').click();
            await expect.poll(async () => {
                const receipt = await request(`/v1/artifacts/${encodeURIComponent(approvalId)}`);
                expect(receipt.status).toBe(200);
                const stored = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent((await receipt.json()).body));
                if (typeof stored.body !== 'string') throw new Error('The approval Artifact has no text body');
                const settled = StoredApprovalRequestSchema.parse(JSON.parse(stored.body));
                return { status: settled.status, knownProject: JSON.stringify(settled.execution?.result ?? null).includes(projectId) };
            }, { timeout: 60_000 }).toEqual({ status: 'executed', knownProject: true });
        }).catch(reportFailure);

        phase = 'active child fixture';
        const current = roots.find(token => token.tokenId === root.token_id);
        if (!current?.grant.oauth) throw new Error('Missing the paired root grant');
        const childId = randomUUID();
        const childRequest = AccountApiTokenChildCreateRequestV1Schema.parse({
            tokenId: childId,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            label: sealPrivateLabelV1({ mode: 'plain', binding: accountApiTokenLabelBindingV1(childId), value: 'Connect journey child' }),
            grant: current.grant,
        });
        const issued = await fetch(new URL(ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, home), {
            method: 'POST', headers: { authorization: `Bearer ${root.access_token}`, 'content-type': 'application/json' },
            body: JSON.stringify(childRequest),
        });
        const childResponse: unknown = await issued.json();
        if (!issued.ok) {
            const refusal = AccountApiTokensServerErrorV1Schema.safeParse(childResponse);
            console.error('Child creation refused', { status: issued.status, code: refusal.success ? refusal.data.error : undefined });
        }
        expect(issued.status).toBe(200);
        const child = AccountApiTokensCreateActionOutputV1Schema.parse(childResponse);
        expect(child.apiToken).toMatchObject({ tokenId: childId, parentTokenId: root.token_id, embedConfig: null });
        const childClient = await connectRoot(child.token);
        const childSession = () => childClient.call(ACTION_EXECUTE_TOOL_NAME, { actionId: 'session.list', input: {} });
        const off = async (actionId: 'artifact.list' | 'projects.list') => {
            await open(`/settings/actions/profiles/${encodeURIComponent(profileId)}/${encodeURIComponent(actionId)}`);
            await page.getByTestId(`settings-actions:action:${actionId}:target:mcp:mode:off`).click({ timeout: 120_000 });
        };
        const manage = (tokenId: string) => `/settings/account/api-tokens/${encodeURIComponent(tokenId)}?serverId=${encodeURIComponent(serverId)}`;
        const draft = page.getByTestId(profileDraft);
        const save = draft.getByTestId(`${profileDraft}:save`);
        // A save updates all its keys in one request. Retry on a key's own page updates that key alone.
        const updateEndpoint = (url: URL) => url.origin === home && url.pathname === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1;
        // Until that update: refused as removed, or stopped when the Home can't read the profile of an encrypted Account.
        const takenAway = /^credential_(scope_denied|grant_updating)$/u;

        await step('the active-child warning appears while the existing root and child still work', async () => {
            await off('artifact.list');
            await expect(draft).toContainText(/embed keys.*stop working when you save/i);
            await expect(draft.getByTestId(`${profileDraft}:cancel`)).toBeEnabled();
            expect(JSON.stringify((await artifacts()).body)).toContain(artifactId);
            expect(JSON.stringify((await childSession()).body)).toContain(sessionId);
        });
        await step('explicit Save withdraws the child and takes Artifacts away before the new rules arrive', async () => {
            let updateHeld = false;
            const releaseUpdate = Promise.withResolvers<void>();
            await page.route(updateEndpoint, async route => {
                if (route.request().method() === 'POST') {
                    updateHeld = true;
                    await releaseUpdate.promise;
                }
                await route.continue();
            });
            try {
                await save.click();
                await expect.poll(() => updateHeld, { timeout: 60_000 }).toBe(true);
                expect((await artifacts()).body.errorCode).toMatch(takenAway);
                await expect(childSession()).rejects.toThrow(/401|mcp_sign_in_required/u);
            } finally {
                releaseUpdate.resolve();
                await page.unrouteAll({ behavior: 'wait' });
            }
            await expect.poll(async () => (await artifacts()).body.errorCode, { timeout: 60_000 }).toBe('credential_scope_denied');
            expect(JSON.stringify((await sessions(rootClient)).body)).toContain(sessionId);
        });

        await step('Retry updates each bearer left behind and keeps Projects Off', async () => {
            await page.route(updateEndpoint, route => {
                if (route.request().method() === 'POST') {
                    return route.abort('connectionfailed');
                }
                return route.continue();
            });
            try {
                await off('projects.list');
                await save.click();
                for (const client of [rootClient, secondClient]) {
                    await expect.poll(async () => (await projects(client)).body.errorCode, { timeout: 60_000 }).toMatch(takenAway);
                }
            } finally {
                await page.unrouteAll({ behavior: 'wait' });
            }
            for (const [tokenId, client] of [[root.token_id, rootClient], [second.token_id, secondClient]] as const) {
                await open(manage(tokenId));
                await page.getByTestId('settings-api-token-profile.retry').click({ timeout: 120_000 });
                await expect(page.getByTestId('settings-api-token-profile.retry')).toBeHidden();
                expect((await projects(client)).body.errorCode).toBe('credential_scope_denied');
                expect(JSON.stringify((await sessions(client)).body)).toContain(sessionId);
            }
        });
        await step('Manage names the applied profile and revokes only that connection', async () => {
            await open(manage(root.token_id));
            await expect(page.getByTestId('settings-api-token-detail-can-do')).toContainText(profileName, { timeout: 120_000 });
            await page.getByTestId('settings-api-token-revoke').click();
            await page.getByRole('dialog').getByRole('button', { name: /revoke/i }).filter({ visible: true }).last().click();
            await expect.poll(() => sessions(rootClient).then(() => 'answered', String), { timeout: 60_000 })
                .toMatch(/401|mcp_sign_in_required/u);
            expect(JSON.stringify((await sessions(secondClient)).body)).toContain(sessionId);
        });
        await step('connecting again works under the current rules', async () => {
            const again = await consent(page, home, profileId);
            expect(again.token_id).not.toBe(root.token_id);
            const client = await connectRoot(again.access_token);
            expect(JSON.stringify((await sessions(client)).body)).toContain(sessionId);
            expect(await projects(client)).toMatchObject({ isError: true, body: { errorCode: 'credential_scope_denied' } });
        });
    } catch (error) {
        reportFailure(error);
    } finally {
        const cleanup = async (operation: string, effect: () => Promise<unknown>) => {
            try {
                await effect();
            } catch {
                failed = true;
                console.error(`Connect fixture cleanup failed to ${operation}`);
            }
        };
        for (const client of clients) await cleanup('close the paired MCP client', () => client.close());
        await cleanup('close Chromium', async () => browser?.close());
        await cleanup('stop the paired daemon', async () => daemon?.stop());
        await cleanup('erase and verify the disposable Account', async () => {
            expect((await request('/v1/auth/account/delete', { confirmation: 'DELETE' })).status).toBe(200);
            expect((await request('/v1/account/profile')).status).toBe(401);
            console.log('PASS erased the disposable Account');
        });
        const disposableDir = testDir;
        if (disposableDir) await cleanup('remove the disposable CLI home', () => rm(disposableDir, { recursive: true, force: true }));
    }
    if (failed) process.exitCode = 1;
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply approved Home and App origins and the independently observed full revision');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Connect replay configuration valid. No live operations ran.');
if (config && !config.checkOnly) {
    await replay(config).catch(() => {
        console.error('Connect replay could not qualify Home or open a disposable Plain Account');
        process.exitCode = 1;
    });
}
