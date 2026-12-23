/**
 * An agent in a shared Session acts in the owner's open App only for the owner's own message, and asks first
 * when the Session's approval profile says so. Alice owns the Session and Machine; Bob can write in the Session.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DATABASE_PLUGIN_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { startSessionMcpAgent } from '../sessionMcpAgent.ts';
import { fetchSessionV2 } from '../sessions.ts';
import { addFriend, setUsername } from '../socialFriends.ts';
import { gotoCommittedWithRetries } from '../uiE2e/pageNavigation.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { withLiveUsageAccountLifetime } from './usageLiveAccount.mjs';

const config = databaseWorkbenchConfiguration();
const report = (stage, evidence = {}) => console.log(JSON.stringify({ stage, ...evidence }));
const tag = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,120}$/u.test(value) ? value : undefined;
const unwrap = value => value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
let stage = 'fixture';

/** Send one message as the person signed in to this page, from the Session composer. */
async function sendFromApp(page, message) {
    const composer = page.getByTestId('session-composer-input').filter({ visible: true });
    await composer.click();
    await page.keyboard.insertText(message);
    await page.getByTestId('session-composer-send').filter({ visible: true }).click();
}

async function replay(fixture, bob) {
    const { app, auth, home, homeId, accountId, capture, daemonState, signed, installationId, testDir, browserStep, invokeAction } = fixture;
    const command = (await readFile('/proc/' + daemonState.pid + '/cmdline', 'utf8')).split('\0');
    assert(command.includes(capture.entrypoint));
    assert.notEqual(bob.accountId, accountId);
    report('loaded-tuple', { app, home, homeId, daemonSource: capture.sourceCapture.revision, daemonIdentity: capture.identity,
        alice: accountId, bob: bob.accountId, appAsset: config.values['app-asset'], appIntegrity: config.values['app-asset-sri'] });

    async function executeAsAlice(id, input) {
        const response = await invokeAction(id, input, { onMachine: false, change: true });
        const value = unwrap(response.data);
        if (response.ok && value?.ok !== false) return { ok: true, result: value };
        const errorCode = response.error?.code ?? value?.errorCode ?? 'fixture_action_refused';
        return parseActionExecuteFailure(value) ?? { ok: false, errorCode, error: errorCode };
    }
    async function accepted(id, input) {
        const result = await executeAsAlice(id, input);
        assert.ok(result.ok, `${id} refused (${tag(result.errorCode)})`);
        return result.result;
    }

    stage = 'agent-start';
    const directory = join(testDir, 'project');
    await mkdir(directory);
    const agent = await startSessionMcpAgent({ testDir, directory, daemonState, executeAsPerson: executeAsAlice });
    const { sessionId } = agent;
    const sessionPath = '/session/' + sessionId;
    let failed = false;
    try {
        stage = 'share-session';
        const suffix = randomUUID().slice(0, 8);
        await setUsername(home, auth.token, 'dbw_alice_' + suffix);
        await setUsername(home, bob.auth.token, 'dbw_bob_' + suffix);
        await addFriend(home, auth.token, bob.accountId);
        await addFriend(home, bob.auth.token, accountId);
        await accepted('session.access.grant.set', { sessionId, subject: { kind: 'account', accountId: bob.accountId },
            accessLevel: 'edit', canApprovePermissions: false });
        report('session-shared', { sessionId, accessLevel: 'edit' });

        await browserStep(async (page, open) => {
            const root = { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID };
            const cataloguePaths = new Set([buildPluginAppPageRoutePath(root),
                buildPluginAppPageRoutePath({ ...root, machine: { serverId: homeId, machineId: signed.machineId, installationId } })]);
            const catalogue = page.getByText('Saved connections and the queries saved against them.', { exact: true });
            const pathOf = target => new URL(target.url()).pathname.replace(/\/$/u, '');
            const openSession = async () => {
                await open(sessionPath);
                await page.getByTestId('session-composer-input').filter({ visible: true }).waitFor();
            };
            const visited = [];
            // The App may rewrite the Session's own address, so only another path counts as moving.
            page.on('framenavigated', frame => {
                if (frame === page.mainFrame() && pathOf(frame) !== sessionPath) visited.push(pathOf(frame));
            });
            const assertAppUnchanged = async before => {
                assert.deepEqual(visited.slice(before), [], 'The App moved to another page');
                assert.equal(pathOf(page), sessionPath);
                assert.equal(await catalogue.count(), 0, 'The database list is on the page');
                assert.equal(page.context().pages().length, 1, 'The App opened another window');
                await page.getByTestId('session-composer-input').filter({ visible: true }).waitFor();
            };
            const assertOpened = async result => {
                assert.equal(result.ok, true, `Open refused (${tag(result.errorCode)})`);
                assert.equal(result.result?.status, 'opened');
                await page.waitForURL(url => cataloguePaths.has(url.pathname.replace(/\/$/u, '')));
                await catalogue.waitFor();
            };
            const openDatabase = sender => agent.execute(UI_DATABASE_OPEN_ACTION_ID_V1, {}, message => sendFromApp(sender, message));

            stage = 'alice-app';
            await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
            await openSession();

            // Alice's App is open and has loaded no plugin. Bob writes from his own App in his own browser profile.
            stage = 'bob-app';
            const bobContext = await page.context().browser().newContext({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
            try {
                const bobPage = await bobContext.newPage();
                bobPage.setDefaultTimeout(65_000);
                const openAsBob = path => {
                    const url = new URL(path, app);
                    url.search = new URLSearchParams({ serverId: homeId, server: home, happier_hmr: '0' }).toString();
                    return gotoCommittedWithRetries(bobPage, url.href);
                };
                try {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture: { ...bob, home }, page: bobPage, open: openAsBob });
                    await openAsBob(sessionPath);
                    await bobPage.getByTestId('session-composer-input').filter({ visible: true }).waitFor();
                    stage = 'bob-message';
                    const before = visited.length;
                    const refused = await openDatabase(bobPage);
                    report('bob-message', { ok: refused.ok, code: tag(refused.errorCode), error: refused.error });
                    assert.equal(refused.ok, false);
                    assert.equal(refused.errorCode, 'client_not_available');
                    // The same code also means that no App is open, so the reason has to name the sender rule.
                    assert.match(refused.error, /only for a message the Session owner sent/u);
                    stage = 'bob-message-alice-page';
                    await assertAppUnchanged(before);
                    assert.equal(await page.getByTestId('approval-prompt-card').count(), 0, 'Bob\'s message raised an approval');
                    report('alice-app-unchanged', { after: 'bob-message', path: pathOf(page) });
                } catch (error) {
                    report('bob-app-failed', { path: pathOf(bobPage),
                        shown: await bobPage.locator('body').innerText().catch(() => 'page unavailable') });
                    throw error;
                }
            } finally {
                await bobContext.close();
            }

            stage = 'alice-message';
            await assertAppUnchanged(visited.length);
            await assertOpened(await openDatabase(page));
            report('alice-message', { opened: true, path: pathOf(page) });

            stage = 'approval-profile';
            const { profileChange } = await accepted('actions.policy.set', { profileChange: { kind: 'create', profile: {
                name: 'Ask before opening the database',
                actions: { [UI_DATABASE_OPEN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent', 'mcp'] } },
            } } });
            const session = await fetchSessionV2(home, auth.token, sessionId);
            await accepted('session.approval_profile.set', { sessionId, serverId: homeId,
                expectedMetadataRevision: session.metadataVersion, approvalProfileId: profileChange.id });

            for (const decision of ['reject', 'approve']) {
                stage = 'approval-' + decision;
                await openSession();
                const card = page.getByTestId('approval-prompt-card').filter({ visible: true });
                const before = visited.length;
                // The agent's call waits for the decision, so the card is read and answered while it is pending.
                const pending = openDatabase(page);
                await Promise.race([card.waitFor(), pending.then(result => {
                    throw new Error(`The call settled without asking (${result.ok ? 'ran' : tag(result.errorCode)})`);
                })]);
                report('approval-card', { decision, shown: await card.innerText() });
                assert.deepEqual(visited.slice(before), [], 'The App acted before the decision');
                assert.equal(await catalogue.count(), 0, 'The database list opened before the decision');
                await page.getByTestId('approval-prompt-' + decision).filter({ visible: true }).click();
                const result = await pending;
                report('approval-decided', { decision, ok: result.ok, code: tag(result.errorCode) });
                if (decision === 'approve') await assertOpened(result);
                else {
                    assert.equal(result.ok, false);
                    assert.equal(result.errorCode, 'plugin_action_current_intent_rejected');
                    await page.getByTestId('approval-prompt-approve').waitFor({ state: 'hidden' });
                    await assertAppUnchanged(before);
                }
            }
        }, { restoreAccount: true });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        const stopped = await agent.stop().catch(error => ({ ok: false, errorCode: error?.code ?? error?.name }));
        report('session-retired', { sessionId, stopped: stopped.ok, code: tag(stopped.errorCode) });
        if (!failed) assert.ok(stopped.ok, 'The disposable Session did not stop');
    }
}

if (config.values['check-config']) {
    report('config-loaded');
} else {
    try {
        await withDatabaseWorkbenchAccount(config, fixture => withLiveUsageAccountLifetime({
            home: new URL(fixture.home), label: 'dbw-shared-session-bob',
            emit(event, details) {
                report(event, details);
                if (event === 'fixture_retirement_failed') process.exitCode = 1;
            },
        }, async bob => {
            assert.equal(bob.serverId, fixture.homeId);
            await replay(fixture, bob);
        }), { machineSignIn: 'recovery' });
    } catch (error) {
        const frames = [...(error?.stack ?? '').matchAll(/(?:\/|\()([A-Za-z0-9.]+\.(?:mjs|ts)):(\d+):\d+/gu)]
            .slice(0, 5).map(([, file, line]) => file + ':' + line);
        report('fixture-failure', { stageOfFailure: stage, name: tag(error?.name), code: tag(error?.code),
            message: String(error?.message ?? '').split('\n')[0].slice(0, 300), frames });
        process.exitCode = 1;
    }
    report('terminal', { status: process.exitCode ? 'failed' : 'passed' });
}
