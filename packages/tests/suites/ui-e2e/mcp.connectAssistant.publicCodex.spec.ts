import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

import { expect, test, type Page } from '@playwright/test';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    ApprovalProfileArtifactV1Schema,
    buildApprovalProfileArtifactHeaderV1,
} from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import {
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
    AccountApiTokensCreateActionOutputV1Schema,
    AccountApiTokensListActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';

const home = process.env.HAPPIER_E2E_CONNECT_PUBLIC_HOME_URL;
const app = process.env.HAPPIER_E2E_CONNECT_PUBLIC_APP_URL;
const codex = process.env.HAPPIER_E2E_CONNECT_CODEX_BIN;
const allowedAction = 'artifact.list';
const refusedAction = 'discussion.list';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

function startCodex(binary: string, config: string, cwd: string, bearer?: string) {
    // A standalone client process uses only its temporary MCP configuration and optional fixture PAT.
    const child = spawn(binary, ['app-server', '--listen', 'stdio://'], {
        cwd,
        env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            CODEX_HOME: config,
            ...(bearer ? { CONNECT_QA_HOME_TOKEN: bearer } : {}),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
    });
    let nextId = 0;
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
    const logins = new Map<string, boolean>();
    const closed = once(child, 'close');
    void closed.catch(() => {});
    const rejectPending = () => {
        for (const request of pending.values()) request.reject(new Error('Codex app-server ended'));
        pending.clear();
    };
    child.once('error', rejectPending);
    child.once('close', rejectPending);
    const messages = createInterface({ input: child.stdout });
    messages.on('line', line => {
        const reply: {
            id?: number;
            error?: unknown;
            result?: unknown;
            method?: string;
            params?: { loginId?: string; success?: boolean };
        } = JSON.parse(line);
        if (reply.method === 'mcpServer/oauthLogin/completed' && reply.params?.loginId) {
            logins.set(reply.params.loginId, reply.params.success === true);
        }
        if (reply.id === undefined) return;
        const request = pending.get(reply.id);
        pending.delete(reply.id);
        if (reply.error) request?.reject(new Error('Codex app-server request refused'));
        else request?.resolve(reply.result);
    });
    const request = <T>(method: string, params: object) => new Promise<unknown>((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n', error => {
            if (error) {
                pending.delete(id);
                reject(new Error('Codex app-server could not receive request'));
            }
        });
    }) as Promise<T>;
    return {
        request,
        logins,
        async initialize() {
            await request('initialize', { clientInfo: { name: 'connect-public-qa', version: '1' } });
            child.stdin.write('{"method":"initialized"}\n');
        },
        async close() {
            child.kill('SIGTERM');
            await closed;
        },
    };
}

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }> };

function toolText(result: ToolResult) {
    return result.content?.find(block => block.type === 'text')?.text ?? '';
}

async function approve(page: Page, authorize: string, homeOrigin: string, appOrigin: string, recoveryKey: string, profileId: string, hostname = '127.0.0.1') {
    const authorization = new URL(authorize);
    expect(authorization.origin).toBe(homeOrigin);
    const callback = new URL(authorization.searchParams.get('redirect_uri') ?? '');
    expect(callback.hostname).toBe(hostname);
    await page.goto(authorization.href, { waitUntil: 'domcontentloaded' });
    expect(new URL(page.url()).origin).toBe(appOrigin);

    const manual = page.getByTestId('restore-manual-secret-input');
    const connect = page.getByTestId('mcp-oauth-consent-connect');
    await expect.poll(async () => {
        for (const id of ['brand-hero-get-started', 'welcome-scan-existing-home', 'restore-open-manual']) {
            const step = page.getByTestId(id);
            if (await step.isVisible()) {
                await step.click();
                return false;
            }
        }
        return await manual.isVisible() || await connect.isVisible();
    }, { timeout: 90_000 }).toBe(true);
    if (await manual.isVisible()) {
        await manual.fill(recoveryKey);
        await page.getByTestId('restore-manual-submit').click();
    }
    await page.getByTestId('mcp-oauth-consent-limited').click();
    await page.getByTestId(`mcp-oauth-consent-profile:${profileId}`).click();
    const returned = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === callback.origin && url.pathname === callback.pathname;
    });
    await connect.click();
    expect((await returned).ok()).toBe(true);
    return callback.port;
}

test('public Home authorizes and revokes an installed Codex client over OAuth and environment bearer', async ({ page, request }, testInfo) => {
    test.skip(!home || !app || !codex, 'Requires a disposable public Home, its App, and an installed Codex binary');
    if (!home || !app || !codex) return;
    test.setTimeout(300_000);
    const homeOrigin = new URL(home).origin;
    const appOrigin = new URL(app).origin;
    expect(new URL(homeOrigin).protocol).toBe('https:');
    expect(new URL(homeOrigin).port).toBe('');
    const resource = `${homeOrigin}/mcp`;
    const config = testInfo.outputPath('codex-home');
    const cwd = testInfo.outputPath('workspace');
    await mkdir(config, { recursive: true, mode: 0o700 });
    await mkdir(cwd, { recursive: true });
    const settings = (bearer = false) => writeFile(join(config, 'config.toml'),
        `mcp_oauth_credentials_store = "file"\n[mcp_servers.qa]\nurl = ${JSON.stringify(resource)}\n`
        + (bearer ? 'bearer_token_env_var = "CONNECT_QA_HOME_TOKEN"\n' : ''), { mode: 0o600 });

    const raw = await createTestAuth(homeOrigin);
    let accountToken = raw.token;
    let active: ReturnType<typeof startCodex> | undefined;
    try {
        accountToken = (await createTestAccountRecoveryAuth(homeOrigin, raw)).token;
        const accountHeaders = { authorization: `Bearer ${accountToken}` };
        const post = (path: string, data: object) => request.post(homeOrigin + path, { data, headers: accountHeaders });
        const profile = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Public Codex QA', unlistedDefault: 'off', actions: { [allowedAction]: { enabled: true } } },
        });
        const profileId = randomUUID();
        const artifactId = randomUUID();
        const createArtifact = async (id: string, header: object, body: object) => {
            const response = await request.post(`${homeOrigin}/v1/artifacts`, {
                headers: {
                    ...accountHeaders,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                },
                data: {
                    id, header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(body),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                },
            });
            expect(response.status()).toBe(200);
        };
        await createArtifact(profileId, buildApprovalProfileArtifactHeaderV1(profile), { body: JSON.stringify(profile) });
        await createArtifact(artifactId, { title: 'Public Codex QA document', kind: 'notes' }, { body: 'Owned test document' });
        const revoke = async (tokenId: string) => {
            expect((await post(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, { tokenId })).status()).toBe(200);
        };
        const open = async (bearer?: string) => {
            await active?.close();
            const client = startCodex(codex, config, cwd, bearer);
            active = client;
            await client.initialize();
            return client;
        };
        const login = async (client: ReturnType<typeof startCodex>) => {
            const result = await client.request<{ authorizationUrl: string; loginId: string }>(
                'mcpServer/oauth/login', { name: 'qa' },
            );
            const port = await approve(page, result.authorizationUrl, homeOrigin, appOrigin, formatRecoveryKey(raw.accountSigningSeed), profileId);
            await expect.poll(() => client.logins.get(result.loginId)).toBe(true);
            return port;
        };
        const useTools = async (client: ReturnType<typeof startCodex>, expectedAuth: string) => {
            const { thread } = await client.request<{ thread: { id: string } }>('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only' });
            const { data } = await client.request<{ data: Array<{ name: string; authStatus: string; tools: object }> }>('mcpServerStatus/list', {});
            const connector = data.find(server => server.name === 'qa');
            expect(connector?.authStatus).toBe(expectedAuth);
            expect(Object.keys(connector?.tools ?? {})).toContain(ACTION_EXECUTE_TOOL_NAME);
            const namedTool = listActionSpecMcpToolBindings().find(([, id]) => id === allowedAction)?.[0];
            const call = (actionId: string) => client.request<ToolResult>('mcpServer/tool/call', {
                threadId: thread.id, server: 'qa',
                ...(actionId === allowedAction
                    ? { tool: namedTool, arguments: {} }
                    : { tool: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input: {} } }),
            });
            return {
                async read() {
                    const response = await call(allowedAction);
                    return !response.isError && toolText(response).includes(artifactId);
                },
                async assertScopeRefusal() {
                    const response = await call(refusedAction);
                    expect(response.isError).toBe(true);
                    expect(JSON.parse(toolText(response)).errorCode).toBe('credential_scope_denied');
                },
                async assertRevoked() {
                    expect(await call(allowedAction).then(result => !result.isError && toolText(result).includes(artifactId), () => false)).toBe(false);
                },
            };
        };

        await settings();
        const firstPort = await login(await open());
        const oauth = await useTools(await open(), 'oAuth');
        expect(await oauth.read()).toBe(true);
        await oauth.assertScopeRefusal();
        const listed = await post(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, {});
        expect(listed.status()).toBe(200);
        const { tokens } = AccountApiTokensListActionOutputV1Schema.parse(await listed.json());
        expect(tokens).toHaveLength(1);
        await revoke(tokens[0].tokenId);
        await oauth.assertRevoked();
        expect(await login(await open())).not.toBe(firstPort);
        expect(await (await useTools(await open(), 'oAuth')).read()).toBe(true);

        await settings(true);
        const issue = async () => {
            const tokenId = randomUUID();
            const response = await post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, {
                tokenId,
                label: { content: { t: 'plain', v: 'Public Codex QA bearer' }, recipients: [] },
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [allowedAction] } },
            });
            expect(response.status()).toBe(200);
            return { tokenId, ...AccountApiTokensCreateActionOutputV1Schema.parse(await response.json()) };
        };
        const bearer = await issue();
        const bearerTools = await useTools(await open(bearer.token), 'bearerToken');
        expect(await bearerTools.read()).toBe(true);
        await bearerTools.assertScopeRefusal();
        await revoke(bearer.tokenId);
        await bearerTools.assertRevoked();
        expect(await (await useTools(await open((await issue()).token), 'bearerToken')).read()).toBe(true);
    } finally {
        try {
            await active?.close();
        } finally {
            const headers = { authorization: `Bearer ${accountToken}` };
            const deletion = await request.post(`${homeOrigin}/v1/auth/account/delete`, { data: { confirmation: 'DELETE' }, headers });
            const former = await request.get(`${homeOrigin}/v1/account/profile`, { headers });
            expect(deletion.status()).toBe(200);
            expect(former.status()).toBe(401);
        }
    }
});

test('public Home authorizes and reauthorizes Claude Code with the same limited Action grant', async ({ page, request }, testInfo) => {
    const claude = process.env.HAPPIER_E2E_CONNECT_CLAUDE_BIN;
    const providerKeyFile = process.env.HAPPIER_E2E_CONNECT_DEEPSEEK_KEY_FILE;
    test.skip(!home || !app || !claude, 'Requires a disposable public Home, its App, and Claude Code');
    if (!home || !app || !claude) return;

    test.setTimeout(300_000);
    const homeOrigin = new URL(home).origin;
    const appOrigin = new URL(app).origin;
    const key = providerKeyFile ? (await readFile(providerKeyFile, 'utf8')).trim() : undefined;
    if (providerKeyFile) expect(Boolean(key)).toBe(true);
    else testInfo.annotations.push({ type: 'live model coverage', description: 'Set the dedicated QA model key file to exercise returned Action effects.' });
    const cwd = testInfo.outputPath('workspace');
    await mkdir(cwd, { recursive: true });
    const opener = testInfo.outputPath('open-in-test-browser');
    await writeFile(opener, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const run = (config: string, args: string[], terminal = false, model = false) => {
        const child = spawn(
            terminal ? 'script' : claude,
            terminal ? ['-qefc', 'exec "$CONNECT_QA_CLAUDE_BIN" mcp login qa', '/dev/null'] : args,
            {
                cwd, stdio: ['ignore', 'pipe', 'pipe'],
                env: {
                    PATH: process.env.PATH, HOME: process.env.HOME, TERM: 'xterm-256color',
                    CLAUDE_CONFIG_DIR: config, BROWSER: opener, CONNECT_QA_CLAUDE_BIN: claude,
                    ...(model ? {
                        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: key,
                        ANTHROPIC_MODEL: 'deepseek-flash[1m]', ANTHROPIC_DEFAULT_OPUS_MODEL: 'deepseek-flash[1m]',
                        ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-flash[1m]', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash',
                        ENABLE_TOOL_SEARCH: 'true', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '2048',
                    } : {}),
                },
            },
        );
        let output = '';
        let readAuthorization: (value: string) => void = () => {};
        const authorization = new Promise<string>(resolve => { readAuthorization = resolve; });
        const done = once(child, 'close').then(([status]) => ({ status, output }));
        void done.catch(() => {});
        const collect = (chunk: Buffer) => {
            output += chunk.toString();
            if (!terminal) return;
            const candidate = output.match(/https:\/\/[^\s"<>\x1b]+\/oauth\/mcp\/authorize\?[^\s"<>\x1b]+/)?.[0];
            if (candidate && new URL(candidate).origin === homeOrigin) readAuthorization(candidate);
        };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        return {
            done,
            authorize: () => Promise.race([authorization, done.then(() => { throw new Error('Claude Code ended before opening consent'); })]),
            async close() {
                if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
                await done;
            },
        };
    };

    const raw = await createTestAuth(homeOrigin);
    let accountToken = raw.token;
    try {
        accountToken = (await createTestAccountRecoveryAuth(homeOrigin, raw)).token;
        const headers = { authorization: `Bearer ${accountToken}` };
        const profileId = randomUUID();
        const artifactId = randomUUID();
        const profile = ApprovalProfileArtifactV1Schema.parse({
            kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
            profile: { name: 'Public Claude Code QA', unlistedDefault: 'off', actions: { [allowedAction]: { enabled: true } } },
        });
        for (const [id, header, body] of [
            [profileId, buildApprovalProfileArtifactHeaderV1(profile), JSON.stringify(profile)],
            [artifactId, { title: 'Public Claude Code QA document', kind: 'notes' }, 'Owned test document'],
        ] as const) {
            const response = await request.post(`${homeOrigin}/v1/artifacts`, {
                headers: {
                    ...headers,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                },
                data: { id, header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
            });
            expect(response.status()).toBe(200);
        }
        const connect = async (label: string) => {
            const config = testInfo.outputPath(label);
            await mkdir(config, { recursive: true, mode: 0o700 });
            expect((await run(config, ['mcp', 'add', '--transport', 'http', 'qa', `${homeOrigin}/mcp`]).done).status).toBe(0);
            const login = run(config, [], true);
            try {
                const authorization = await login.authorize();
                const port = await approve(page, authorization, homeOrigin, appOrigin, formatRecoveryKey(raw.accountSigningSeed), profileId, 'localhost');
                expect((await login.done).status).toBe(0);
                return { config, port };
            } finally {
                await login.close();
            }
        };
        const assertActions = async (config: string) => {
            const health = await run(config, ['mcp', 'list']).done;
            expect(health.status === 0 && /qa:.*Connected/.test(health.output)).toBe(true);
            if (!key) return;
            const tool = `mcp__qa__${ACTION_EXECUTE_TOOL_NAME}`;
            const prompt = `Find ${tool} with ToolSearch and use only that MCP tool to call ${allowedAction} with empty input and report actual IDs. Then call it with ${refusedAction}, same input, and report its exact typed error.`;
            const response = await run(config, [
                '--print', '--verbose', '--output-format', 'stream-json', '--model', 'deepseek-flash[1m]',
                '--max-turns', '4', '--effort', 'low', '--tools', 'ToolSearch', '--disable-slash-commands',
                '--allowedTools', `ToolSearch,${tool}`, '--', prompt,
            ], false, true).done;
            expect(response.status).toBe(0);
            const rawToolResults = response.output.split('\n').flatMap(line => {
                if (!line.startsWith('{')) return [];
                const event: { message?: { content?: Array<{ type: string }> } } = JSON.parse(line);
                return event.message?.content?.filter(block => block.type === 'tool_result') ?? [];
            });
            const results = JSON.stringify(rawToolResults);
            expect(results.includes(artifactId)).toBe(true);
            expect(results.includes('credential_scope_denied')).toBe(true);
        };

        const first = await connect('claude-first');
        await assertActions(first.config);
        const listed = await request.post(homeOrigin + ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { data: {}, headers });
        expect(listed.status()).toBe(200);
        const { tokens } = AccountApiTokensListActionOutputV1Schema.parse(await listed.json());
        expect(tokens).toHaveLength(1);
        expect((await request.post(homeOrigin + ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, {
            data: { tokenId: tokens[0].tokenId }, headers,
        })).status()).toBe(200);
        const revoked = await run(first.config, ['mcp', 'list']).done;
        expect(/qa:.*Needs authentication/.test(revoked.output)).toBe(true);
        const fresh = await connect('claude-fresh');
        expect(fresh.port).not.toBe(first.port);
        await assertActions(fresh.config);
    } finally {
        const headers = { authorization: `Bearer ${accountToken}` };
        expect((await request.post(`${homeOrigin}/v1/auth/account/delete`, { data: { confirmation: 'DELETE' }, headers })).status()).toBe(200);
        expect((await request.get(`${homeOrigin}/v1/account/profile`, { headers })).status()).toBe(401);
    }
});
