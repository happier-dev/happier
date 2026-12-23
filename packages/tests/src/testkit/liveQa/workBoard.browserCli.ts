/**
 * Replay on a compatible QA App and Home after checking the App's loaded revision.
 *
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/workBoard.browserCli.ts \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=srv_ID --app-sha=OBSERVED_SHA
 *
 * A loopback App URL also works with a tunnel. Pass --check-config for an
 * argument check without signing in or opening a browser.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { WorkBoardActionOutputSchemasV1 } from '@happier-dev/protocol/boards/actionsV1';

import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../auth';
import { seedCliAuthForTestAccount } from '../cliAuth';
import { runCliJson } from '../uiE2e/cliJson';
import { fillSecretField } from '../uiE2e/fillSecretField';

function configuration() {
    const { values } = parseArgs({ options: {
        'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' },
        'app-sha': { type: 'string' },
        'check-config': { type: 'boolean' },
    } });
    const readOrigin = (value: string | undefined) => {
        const url = new URL(value ?? '');
        assert(url.href === `${url.origin}/`);
        assert(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)));
        return url.origin;
    };
    const homeId = values['home-id'] ?? '';
    const appSha = values['app-sha'] ?? '';
    assert.match(homeId, /^srv_[A-Za-z0-9_-]+$/);
    assert.match(appSha, /^[a-f0-9]{40}$/i);
    return {
        app: readOrigin(values['bed-url']), home: readOrigin(values['home-url']), homeId, appSha,
        checkOnly: values['check-config'] === true,
    };
}

async function replay(config: ReturnType<typeof configuration>) {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-work-board-'));
    const cliHome = join(testDir, 'cli');
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let auth: TestSigningAuth | undefined;
    let step = 'sign in the disposable Account';
    const cleanupFailures: string[] = [];
    try {
        const provisioned = await createTestAuth(config.home, { allowPlain: true });
        auth = provisioned;
        const recovered = await createTestAccountRecoveryAuth(config.home, provisioned);
        auth = recovered;
        const account = 'accountMachineKey' in recovered && recovered.accountMachineKey instanceof Uint8Array
            ? { mode: 'dataKey' as const, auth: { ...recovered, accountMachineKey: recovered.accountMachineKey } }
            : { mode: 'tokenOnly' as const, auth: recovered };
        await seedCliAuthForTestAccount({
            ...account, cliHome, serverUrl: config.home, expectedHomeServerIdentityId: config.homeId,
        });
        browser = await chromium.launch();
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const open = (path: string) => {
            const url = new URL(path, config.app);
            url.searchParams.set('happier_hmr', '0');
            return page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
        };
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true }).first();
        const input = (id: string) => page.getByTestId(id).and(page.locator('input, textarea'))
            .or(page.getByTestId(id).locator('input, textarea')).filter({ visible: true }).first();
        const save = (path: string) => page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === path && response.request().method() === 'POST';
        }, { timeout: 75_000 });

        step = 'open recovery from the Browser welcome screen';
        await open(`/?${new URLSearchParams({ server: config.home })}`);
        await visible('welcome-scan-existing-home').click({ timeout: 120_000 });
        const manual = visible('restore-open-manual');
        const recovery = page.getByTestId('restore-manual-secret-input');
        await manual.or(recovery).filter({ visible: true }).first().waitFor();
        if (await manual.isVisible()) await manual.click();
        step = 'submit recovery for the disposable Account';
        const signedIn = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === config.home && url.pathname === '/v1/account/profile' && response.status() === 200;
        }, { timeout: 90_000 });
        void signedIn.catch(() => {});
        await fillSecretField(recovery, formatRecoveryKey(auth.accountSigningSeed), 'the recovery key');
        await visible('restore-manual-submit').click();
        await signedIn;

        step = 'enter the Workflow name in its browser editor';
        const title = 'QA review before publishing';
        await open('/workflows/new');
        const name = input('workflow-editor-name');
        await name.fill(title);
        step = 'add the Workflow wait step';
        const add = visible('workflow-editor-sentence-add-step');
        const sentence = visible('workflow-editor-view:sentence');
        await add.or(sentence).first().waitFor();
        if (!await add.isVisible()) await sentence.click();
        const waitStep = page.getByTestId(/^workflow-editor-sentence-step:wait-/).filter({ visible: true }).first();
        if (!await waitStep.isVisible()) {
            await add.click();
            await page.getByTestId(/:option:workflow-editor-sentence-add-step-menu-wait$/).filter({ visible: true }).first().click();
        }
        await waitStep.click();
        step = 'save the authored Workflow';
        await page.locator('[data-testid*="-wait-"][data-testid$="-prompt"]')
            .locator('textarea, [contenteditable="true"]').filter({ visible: true }).first()
            .fill('Confirm the saved Workflow can reopen on a Board.');
        const starter = visible('workflow-editor-sentence-step:step-1');
        if (await starter.isVisible()) {
            await starter.click();
            await visible('workflow-editor-step-step-1-actions').click();
            await visible('workflow-editor-step-step-1-actions-remove').click();
        }
        await name.focus();
        const [created] = await Promise.all([save('/v1/artifacts'), visible('workflow-editor-save').click()]);
        assert.equal(created.status(), 200);
        await page.waitForURL(/\/workflows\/[\da-f-]{36}(?:\?|$)/i);
        const workflowId = new URL(page.url()).pathname.split('/').at(-1);
        assert(workflowId);

        step = 'save the exact Workflow card through its Board';
        await open('/boards');
        await visible('boards-index-empty:new').or(visible('boards-column:empty:new'))
            .or(visible('boards-column:new')).first().click();
        await page.waitForURL(/\/boards\/[\da-f-]{36}(?:\?|$)/i);
        const boardPath = new URL(page.url()).pathname;
        const boardId = boardPath.split('/').at(-1);
        assert(boardId);
        const board = visible(`board:${boardId}`);
        const card = board.getByText(title, { exact: true }).filter({ visible: true }).first();
        await visible('board-empty.add').or(visible('board-header.add')).first().click();
        const [saved] = await Promise.all([
            save(`/v1/artifacts/${boardId}`),
            visible('board-add.list').getByText(title, { exact: true }).filter({ visible: true }).first().click(),
        ]);
        assert.equal(saved.status(), 200);
        await card.waitFor();

        step = 'read the exact qualified Workflow through signed CLI';
        const result = await runCliJson({
            testDir, cliHomeDir: cliHome, serverUrl: config.home, webappUrl: config.app, env: process.env,
            label: 'board-list', args: ['boards', 'list', '--json'], timeoutMs: null,
            launchOptions: { preferSourceEntrypoint: true },
        });
        assert(result.ok);
        const { boards } = WorkBoardActionOutputSchemasV1['boards.list'].parse(result.data);
        const picked = boards.find(candidate => candidate.id === boardId)?.source.picked;
        assert(picked?.some(item => item.kind === 'workflow'
            && item.qualifiedId.serverId === config.homeId && item.qualifiedId.id === workflowId));

        step = 'read the exact Board again at phone width';
        await page.setViewportSize({ width: 390, height: 844 });
        await page.reload({ waitUntil: 'commit' });
        await card.waitFor();
        assert.equal(new URL(page.url()).pathname, boardPath);
        console.log(JSON.stringify({ journey: 'work-board', appSha: config.appSha, boardId, workflowId, result: 'passed' }));
    } catch {
        console.error(`Work Board replay stopped at: ${step}`);
        process.exitCode = 1;
    } finally {
        if (auth) {
            const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
            try {
                const deleted = await fetch(new URL('/v1/auth/account/delete', config.home), {
                    method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }), redirect: 'error',
                });
                assert.equal(deleted.status, 200);
                const after = await fetch(new URL('/v1/account/profile', config.home), { headers, redirect: 'error' });
                assert.equal(after.status, 401);
                console.log('Disposable Account erased and former credential refused.');
            } catch {
                cleanupFailures.push('erase or verify the disposable Account');
            }
        }
        await browser?.close().catch(() => cleanupFailures.push('close the managed Browser'));
        await rm(testDir, { recursive: true, force: true }).catch(() => cleanupFailures.push('remove the disposable CLI home'));
        for (const failure of cleanupFailures) console.error(`Work Board cleanup could not ${failure}`);
        if (cleanupFailures.length > 0) process.exitCode = 1;
    }
}

let config: ReturnType<typeof configuration> | undefined;
try {
    config = configuration();
} catch {
    console.error('Supply a QA bed URL, Home URL, Home ID and the observed full App SHA.');
    process.exitCode = 2;
}
if (config?.checkOnly) console.log('Work Board configuration valid. No live operations ran.');
if (config && !config.checkOnly) await replay(config);
