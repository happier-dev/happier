import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MachineProcessesListResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { buildTestAccountCliAuthCredentials } from '../../../../src/testkit/cliAuth.ts';
import { encryptDataKeyBase64 } from '../../../../src/testkit/rpcCrypto.ts';
import { createSessionWithCiphertexts } from '../../../../src/testkit/sessions.ts';
import { observeBrowserMachineRpcCalls } from '../../../../src/testkit/uiE2e/browserMachineRpcObservation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { DAEMON_PROCESSES_WATCH_SCOPED_V1: SCOPED, DAEMON_PROCESSES_WATCH, DAEMON_VITALS_WATCH } = RPC_METHODS;
const READING = /\d/u;

/** Sessions with no Machine come from before the Account's key enrollment. Home refuses to create them afterwards. */
export async function seedSessionsWithoutMachine({ home, auth, path }) {
    const credentials = buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' });
    const create = async (name, metadata = {}) => {
        const dataKey = randomBytes(32);
        const { sessionId } = await createSessionWithCiphertexts({
            baseUrl: home, token: auth.token,
            metadataCiphertextBase64: encryptDataKeyBase64({ name, path, homeDir: path, flavor: 'claude', ...metadata }, dataKey),
            dataEncryptionKeyBase64: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                suite: 'legacy', purpose: 'session', dataKey,
                recipientPublicKey: Buffer.from(credentials.encryption.publicKey, 'base64'), randomBytes,
            })).toString('base64'),
        });
        return sessionId;
    };
    return { hostless: await create('Hostless Resources control'), cloud: await create('Cloud Resources control', { host: 'cloud' }) };
}

/**
 * Session Resources ship journey: one Account with two live Machines, each holding its own Session, and two
 * Sessions with no Machine. `first` and `second` are signed fixtures on real daemons. Processes on one Machine
 * never belong to the other, so a wrong target shows up as a missing row or a watch on the wrong Machine.
 */
export async function checkResourcesJourney({ browser, app, serverId, authSnapshot, first, second, withoutMachine, expect: baseExpect }) {
    const expect = baseExpect.configure({ timeout: 90_000 });
    const step = message => console.info('Resources journey:', message);
    const open = async (viewport, phone = false) => {
        const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone });
        const page = await context.newPage();
        page.setDefaultTimeout(90_000);
        await installAuthBootstrapStorageSnapshot(page, authSnapshot);
        const calls = [];
        observeBrowserMachineRpcCalls(page, call => calls.push(call));
        return { context, page, calls };
    };
    const go = async (page, path, params = {}) => {
        const url = new URL(path, app);
        url.search = new URLSearchParams({ serverId, happier_hmr: '0', ...params }).toString();
        const document = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 180_000 });
        assert.ok(document?.ok(), `The App served ${path}`);
    };
    const action = async (target, actionId, input) => {
        const answer = await target.cli(`journey-${actionId}`, ['session', 'actions', 'execute', target.sessionId, actionId,
            '--input-json', JSON.stringify(input)]);
        assert(answer.ok, `${actionId} failed with ${answer.error?.code}`);
        return answer.data.result;
    };
    const processRow = page => page.getByTestId('session-resources')
        .getByTestId(/^machine-processes-row-p:[A-Za-z0-9_-]+$/u).filter({ visible: true }).first();
    /** The daemon's own finite answer names the processes this Session owns on this Machine. */
    const ownedRefs = async target => {
        const answer = MachineProcessesListResultV1Schema.parse(await action(target, 'machines.processes.list', {
            machineId: target.machineId, serverId, sessionId: target.sessionId, scope: 'happier', view: 'tree' }));
        const owner = answer.owners.find(entry => entry.owner?.kind === 'session' && entry.owner.sessionId === target.sessionId);
        assert(owner, 'The daemon attributes a live process to the Session');
        return new Set(owner.members.map(member => member.ref));
    };
    const drillAndReturn = async (page, back) => {
        const row = processRow(page);
        await expect(row).toBeVisible({ timeout: 180_000 });
        const rowId = await row.getAttribute('data-testid');
        await row.click();
        await expect(page.getByTestId('session-resources-detail')).toBeVisible();
        await page.getByTestId(back).click();
        await expect(page.getByTestId(rowId)).toBeVisible();
        return rowId.slice('machine-processes-row-p:'.length);
    };
    const openTreeConfirmation = async (page, terminalId) => {
        await page.getByTestId(`machine-processes-menu-trigger-o:terminal:${terminalId}`).click();
        await page.getByTestId('dropdown-option-kill-tree').click();
        const dialog = page.getByTestId('machine-processes-kill-tree');
        await expect(dialog).toBeVisible();
        return dialog;
    };

    const desktop = await open({ width: 1440, height: 900 });
    const { page } = desktop;
    const pinned = page.getByTestId('session-action-rail:resources');

    await go(page, `/session/${first.sessionId}`, { right: 'info' });
    await page.getByTestId('session-info-about-more').click({ timeout: 180_000 });
    await page.getByTestId('session-info-resources').click();
    await expect(page.getByTestId('session-resources-memory')).toContainText(/\d+(?:[.,]\d+)?\s+[KMGT]iB/u);
    await expect(page.getByTestId('session-resources-cpu').getByText(/^\d[\d.,]*\s*%$/u)).toBeVisible();
    const firstRef = await drillAndReturn(page, 'session-rightpanel-header.back');
    assert((await ownedRefs(first)).has(firstRef), 'Resources shows a process the daemon attributes to this Session');
    step('Info → Show more → Resources showed the live process, its detail and Back');

    await pinned.click();
    await expect(page.getByTestId('session-resources')).toBeHidden();
    await pinned.click();
    await expect(page.getByTestId(`machine-processes-row-p:${firstRef}`)).toBeVisible();
    step('the pinned Resources tab closed and reopened on the same process');

    await go(page, `/session/${second.sessionId}`, { right: 'resources' });
    const from = desktop.calls.length;
    const secondRef = await drillAndReturn(page, 'session-rightpanel-header.back');
    assert((await ownedRefs(second)).has(secondRef), 'The second Session shows a process on its own Machine');
    assert.notEqual(secondRef, firstRef);
    await expect.poll(() => desktop.calls.slice(from).filter(call => call.method === SCOPED).length).toBeGreaterThan(1);
    assert.deepEqual([...new Set(desktop.calls.slice(from).filter(call => call.method === SCOPED).map(call => call.machineId))],
        [second.machineId], 'Switching Sessions moved the watch to the second Machine');
    step('the second Machine’s Session showed its own process and watched only its own Machine');

    await go(page, `/session/${first.sessionId}`, { right: 'resources' });
    await expect(page.getByTestId(`machine-processes-row-p:${firstRef}`)).toBeVisible({ timeout: 180_000 });
    let terminal = await action(first, 'machines.terminal.open', { machineId: first.machineId, serverId, cwd: first.directory,
        sessionId: first.sessionId, terminalKey: 'resources-journey',
        launch: { kind: 'shell_command', command: 'python3 -u -m http.server 0 --bind 127.0.0.1 & wait' } });
    if (terminal.kind === 'approval_request_created') {
        const decision = await action(first, 'approval.request.decide', { artifactId: terminal.artifactId, decision: 'approve' });
        assert(decision.status === 'executed' && decision.execution.ok);
        terminal = decision.execution.result;
    }
    const { terminalId } = terminal;
    assert.equal(typeof terminalId, 'string');
    const port = page.getByTestId(new RegExp(`^machine-processes-port-o:terminal:${terminalId}-\\d+$`, 'u')).first();
    await expect(port).toBeVisible();
    const portId = await port.getAttribute('data-testid');
    const listener = `http://127.0.0.1:${portId.split('-').at(-1)}/`;
    const listening = () => fetch(listener).then(response => response.ok, () => false);
    assert(await listening(), 'The port row names the linked Terminal’s real listener');
    await port.click();
    await expect(page.getByTestId(portId.replace('machine-processes-port-', 'machine-processes-port-menu-'))).toBeVisible();
    await page.keyboard.press('Escape');
    step('the linked Terminal’s port opened its menu');

    const phone = await open({ width: 390, height: 844 }, true);
    await go(phone.page, `/session/${first.sessionId}/info`);
    await phone.page.getByTestId('session-info-about-more').click({ timeout: 180_000 });
    await phone.page.getByTestId('session-info-resources').click();
    await expect(phone.page).toHaveURL(url => url.pathname.endsWith('/resources'));
    await drillAndReturn(phone.page, 'machine-processes-back');
    const phoneDialog = await openTreeConfirmation(phone.page, terminalId);
    await phoneDialog.getByTestId('machine-processes-kill-tree-cancel').click();
    await expect(phoneDialog).toBeHidden();
    assert(await listening(), 'Cancel on the phone left the process running');
    await phone.page.getByTestId('session-resources-route-back').click();
    await expect(phone.page.getByTestId('session-info-about-more')).toBeVisible();
    await phone.context.close();
    step('the phone pushed Resources, showed detail, cancelled the tree stop and went Back');

    const dialog = await openTreeConfirmation(page, terminalId);
    await dialog.getByTestId('machine-processes-kill-tree-cancel').click();
    await expect(dialog).toBeHidden();
    assert(await listening(), 'Cancel left the process running');
    await openTreeConfirmation(page, terminalId);
    await dialog.getByTestId('machine-processes-kill-tree-confirm').click();
    await expect(port).toHaveCount(0);
    await expect.poll(listening).toBe(false);
    await expect(page.getByTestId(`machine-processes-row-p:${firstRef}`)).toBeVisible();
    step('Cancel kept the disposable process and Confirm ended only that one');

    await page.getByTestId('session-resources-open-processes').click();
    const ownerPage = page.getByTestId('machine-processes-owner-page');
    await expect(ownerPage).toBeVisible();
    const opened = new URL(page.url());
    assert(opened.pathname.includes(first.machineId), 'Open in Processes opened this Session’s Machine');
    assert([...opened.searchParams.values()].some(value => value.includes(first.sessionId)), 'It kept this Session as the owner');
    await expect(ownerPage.getByTestId(`machine-processes-owner-row-p:${firstRef}`).first()).toBeVisible();
    step('Open in Processes showed the same process under the same Session');

    const hostless = await open({ width: 1440, height: 900 });
    await go(hostless.page, `/session/${withoutMachine.hostless}`, { right: 'info' });
    const more = hostless.page.getByTestId('session-info-about-more');
    await more.click({ timeout: 180_000 });
    await expect(hostless.page.getByTestId('session-info-resources')).toContainText(/not applicable/i, { timeout: 90_000 });
    await more.click();
    await expect(hostless.page.getByTestId('session-info-resources')).toBeHidden();
    assert.deepEqual(hostless.calls.filter(({ method }) => [SCOPED, DAEMON_PROCESSES_WATCH, DAEMON_VITALS_WATCH].includes(method)), [],
        'A Session with no Machine asked no Machine for measurements');
    await hostless.context.close();
    step('a Session with no Machine showed Not applicable and asked no Machine');

    await page.setViewportSize({ width: 1720, height: 900 });
    await go(page, '/sessions');
    const library = page.getByTestId('sessions-library');
    await expect(library).toBeVisible({ timeout: 180_000 });
    await library.getByTestId('sessions-library:tab:all').click();
    const view = library.getByTestId('sessions-library:view');
    await view.click();
    const ungrouped = page.getByTestId('sessions-library:group:none');
    await expect(ungrouped).toBeVisible();
    if (await ungrouped.getAttribute('aria-checked') !== 'true') await ungrouped.click();
    await page.keyboard.press('Escape');
    for (const [field, wanted] of [['cpu', 'true'], ['memory', 'true'], ['project', 'false'], ['startedBy', 'false'], ['updated', 'false']]) {
        const option = page.getByTestId(`sessions-library:view.column:${field}`);
        if (!await option.isVisible()) await view.click();
        await expect(option).toBeVisible();
        if (await option.getAttribute('aria-checked') !== wanted) await option.click();
    }
    await page.keyboard.press('Escape');
    const metric = (sessionId, field) => library.getByTestId(`sessions-library-row:session:${JSON.stringify([serverId, sessionId])}`)
        .first().getByTestId(`sessions-library:${field}`);
    const fields = ['cpu', 'memory'];
    for (const field of fields) {
        for (const { sessionId } of [first, second]) await expect(metric(sessionId, field)).toContainText(READING);
        for (const sessionId of Object.values(withoutMachine)) await expect(metric(sessionId, field)).toHaveText('—');
        const header = library.getByTestId(`sessions-library:collection:sort:${field}`);
        for (const order of ['descending', 'ascending']) {
            await header.click();
            await expect.poll(() => header.evaluate(element => element.closest('[aria-sort]')?.getAttribute('aria-sort'))).toBe(order);
            await expect.poll(async () => {
                const values = (await library.getByTestId(`sessions-library:${field}`).allInnerTexts()).map(value => value.trim());
                const unknown = values.indexOf('—');
                return unknown === 2 && values.slice(unknown).every(value => value === '—');
            }, { message: `${field} sorted ${order} keeps the two measured Sessions first` }).toBe(true);
        }
    }
    step('Sessions compared CPU and Memory on both Machines and sorted Sessions with no reading last');

    await second.daemon.stop();
    for (const field of fields) {
        await expect(metric(second.sessionId, field)).toHaveText('—');
        await expect(metric(first.sessionId, field)).toContainText(READING);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const field of fields) await expect(library.getByTestId(`sessions-library:${field}`)).toHaveCount(0);
    await desktop.context.close();
    step('the offline Machine lost its reading, the other kept its own, and narrow Sessions dropped the columns');
}
