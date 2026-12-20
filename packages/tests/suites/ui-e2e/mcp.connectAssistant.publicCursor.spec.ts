import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test as base } from '@playwright/test';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import {
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
    AccountApiTokensCreateActionOutputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';

import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';

const home = process.env.HAPPIER_E2E_CONNECT_PUBLIC_HOME_URL;
const cursor = process.env.HAPPIER_E2E_CONNECT_CURSOR_BIN;
const providerKeyFile = process.env.HAPPIER_E2E_CONNECT_CURSOR_KEY_FILE;
const createAction = 'session.folders.create';
const updateAction = 'session.folders.update';

const test = base.extend<{ cursorWorkspace: string }>({
    cursorWorkspace: async ({}, use, testInfo) => {
        // Cursor locates .cursor/mcp.json at the containing Git root.
        const directory = await mkdtemp(join(tmpdir(), 'happier-cursor-mcp-'));
        try {
            await use(directory);
        } finally {
            try {
                await rm(directory, { recursive: true, force: true });
            } catch {
                await testInfo.attach('Cursor workspace cleanup failed', { body: 'Could not remove the test-owned workspace.' });
                if (testInfo.errors.length === 0) throw new Error('Cursor workspace cleanup failed');
            }
        }
    },
});

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

test('installed Cursor reconnects with a fresh scoped bearer over public TLS', async ({ request, cursorWorkspace: workspace }, testInfo) => {
    test.skip(!home || !cursor, 'Requires a disposable public Home and Cursor Agent CLI');
    if (!home || !cursor) return;

    test.setTimeout(300_000);
    const origin = new URL(home).origin;
    expect(new URL(origin).protocol).toBe('https:');
    expect(new URL(origin).port).toBe('');
    const config = join(workspace, 'cursor-home');
    await mkdir(config, { recursive: true, mode: 0o700 });
    await mkdir(join(workspace, '.cursor'), { recursive: true });
    await writeFile(join(workspace, '.cursor', 'mcp.json'), JSON.stringify({
        mcpServers: { happier: { url: `${origin}/mcp`, headers: { Authorization: 'Bearer ${env:CONNECT_QA_HOME_TOKEN}' } } },
    }), { mode: 0o600 });
    await writeFile(join(workspace, '.cursor', 'cli.json'), JSON.stringify({
        permissions: {
            allow: [`Mcp(happier:${ACTION_EXECUTE_TOOL_NAME})`],
            deny: ['Shell(*)', 'Read(*)', 'Write(*)', 'WebFetch(*)', 'WebSearch(*)'],
        },
    }), { mode: 0o600 });
    const key = providerKeyFile ? (await readFile(providerKeyFile, 'utf8')).trim() : undefined;
    if (providerKeyFile) expect(Boolean(key)).toBe(true);
    else testInfo.annotations.push({ type: 'live model coverage', description: 'Set the dedicated QA model key file to exercise persisted Action effects.' });

    const run = (token: string, args: string[], model = false) => spawnSync(cursor, args, {
        cwd: workspace, encoding: 'utf8', timeout: 85_000, maxBuffer: 1_600_000,
        env: {
            PATH: process.env.PATH, HOME: config, TERM: 'xterm-256color',
            CURSOR_CONFIG_DIR: config, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: config, XDG_STATE_HOME: config,
            CONNECT_QA_HOME_TOKEN: token, ...(model ? { CURSOR_API_KEY: key } : {}),
        },
    });
    const hasCatalog = (token: string) => {
        const response = run(token, ['mcp', 'list-tools', 'happier']);
        return response.status === 0 && response.stdout.includes(ACTION_EXECUTE_TOOL_NAME);
    };
    const activate = (token: string) => {
        expect(run(token, ['mcp', 'enable', 'happier']).status).toBe(0);
        expect(hasCatalog(token)).toBe(true);
    };
    const callAction = (token: string, actionId: string, input: object) => {
        const response = run(token, [
            '--print', '--trust', '--output-format', 'stream-json', '--stream-partial-output', '--approve-mcps',
            `Use exactly happier MCP ${ACTION_EXECUTE_TOOL_NAME} with ${JSON.stringify({ actionId, input })}. Report the exact typed error. Do not run any other tool or command.`,
        ], true);
        expect(response.status).toBe(0);
        const completed = response.stdout.split('\n').flatMap(line => {
            if (!line.startsWith('{')) return [];
            const record: { type?: string; subtype?: string; tool_call?: { mcpToolCall?: { args?: { args?: { actionId?: string } } } } } = JSON.parse(line);
            return record.type === 'tool_call' && record.subtype === 'completed'
                && record.tool_call?.mcpToolCall?.args?.args?.actionId === actionId ? [record] : [];
        });
        expect(completed.length).toBeGreaterThan(0);
        return completed.some(record => JSON.stringify(record).includes('credential_scope_denied'));
    };

    const raw = await createTestAuth(origin);
    let accountToken = raw.token;
    try {
        accountToken = (await createTestAccountRecoveryAuth(origin, raw)).token;
        const headers = { authorization: `Bearer ${accountToken}` };
        const issue = async (actionId: string) => {
            const tokenId = randomUUID();
            const created = await request.post(origin + ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, {
                headers,
                data: {
                    tokenId, label: { content: { t: 'plain', v: 'Cursor public QA' }, recipients: [] },
                    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } },
                },
            });
            expect(created.status()).toBe(200);
            return { tokenId, ...AccountApiTokensCreateActionOutputV1Schema.parse(await created.json()) };
        };
        const listFolders = async () => {
            const result = await request.get(`${origin}/v2/session-organization`, { headers });
            expect(result.status()).toBe(200);
            return SessionOrganizationSnapshotResponseSchema.parse(await result.json()).snapshot.folders;
        };
        const first = await issue(createAction);
        activate(first.token);
        const initialName = `QA Cursor ${randomUUID()}`;
        const excludedName = `QA excluded ${randomUUID()}`;
        let sectionId: string | undefined;
        if (key) {
            expect((await listFolders()).length).toBe(0);
            expect(callAction(first.token, createAction, { name: initialName })).toBe(false);
            sectionId = (await listFolders()).find(folder => JSON.stringify(folder).includes(initialName))?.folderId;
            expect(Boolean(sectionId)).toBe(true);
            expect(callAction(first.token, updateAction, { folderId: sectionId, name: excludedName })).toBe(true);
            const unchanged = (await listFolders()).find(folder => folder.folderId === sectionId);
            expect(JSON.stringify(unchanged).includes(initialName)).toBe(true);
        }
        expect((await request.post(origin + ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, {
            headers, data: { tokenId: first.tokenId },
        })).status()).toBe(200);
        expect(hasCatalog(first.token)).toBe(false);
        const fresh = await issue(updateAction);
        activate(fresh.token);
        if (key && sectionId) {
            const freshName = `QA fresh ${randomUUID()}`;
            expect(callAction(fresh.token, updateAction, { folderId: sectionId, name: freshName })).toBe(false);
            const updated = (await listFolders()).find(folder => folder.folderId === sectionId);
            expect(JSON.stringify(updated).includes(freshName)).toBe(true);
        }
    } finally {
        const headers = { authorization: `Bearer ${accountToken}` };
        expect((await request.post(`${origin}/v1/auth/account/delete`, { data: { confirmation: 'DELETE' }, headers })).status()).toBe(200);
        expect((await request.get(`${origin}/v1/account/profile`, { headers })).status()).toBe(401);
    }
});
