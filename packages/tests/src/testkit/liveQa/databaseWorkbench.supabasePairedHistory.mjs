import assert from 'node:assert/strict';

const queryA = "SELECT label || ' / ' || current_user FROM public.dbw_invoices WHERE id = 1 /* qa-history-primary */";
const queryB = "SELECT label || ' / ' || current_user FROM public.dbw_invoices WHERE id = 2 /* qa-history-sibling */";
const newQuery = "SELECT label || ' / ' || current_user FROM public.dbw_invoices WHERE id = 2 /* qa-history-after-clear */";
const draft = "SELECT 'draft-between-clears'";

function consoleAt(page, visit, focusMonaco, historyMenuFor, report, placement) {
    const buttons = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
    const history = historyMenuFor(page);
    const editor = page.locator('.monaco-editor, .cm-editor').filter({ visible: true }).last();
    const entry = history.statement;
    async function open() {
        const open = page.getByTestId('project-deployments.database.query').filter({ visible: true }).last();
        const consoleTab = buttons('Console');
        const run = buttons('Run');
        let interruption;
        const observe = request => {
            if (new URL(request.url()).pathname !== '/apps/ui/index.ts.bundle') return;
            interruption = request.failure()?.errorText?.match(/^net::ERR_[A-Z_]+$/u)?.[0];
        };
        const mount = async () => {
            report('open ' + placement + ' Deployment Link');
            await visit();
            report('mount ' + placement + ' Database Link');
            await open.waitFor();
            await open.click();
            report('mount ' + placement + ' Console');
            await consoleTab.press('Enter');
            await run.waitFor();
        };
        page.on('requestfailed', observe);
        try {
            await mount();
        } catch (error) {
            if (interruption !== 'net::ERR_NETWORK_CHANGED') throw error;
            report('reopen ' + placement + ' Deployment Link after ' + interruption);
            interruption = undefined;
            await mount();
        } finally {
            page.off('requestfailed', observe);
        }
    }
    async function enter(query) {
        await editor.waitFor();
        if (await editor.locator('.cm-content').isVisible()) await editor.locator('.cm-content').focus();
        else await focusMonaco(page.locator('body'));
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText(query);
    }
    async function run(query, marker) {
        await enter(query);
        await editor.locator('.view-line, .cm-line').filter({ hasText: query.split('/* ')[1] }).first().waitFor();
        await buttons('Run').click();
        await page.getByTestId('database-result').getByText(marker, { exact: true }).waitFor();
    }
    async function browseHistory() {
        if (!await buttons('History').isVisible()) await buttons('More actions').click();
        await buttons('History').click();
        await history.clear.waitFor();
    }
    async function clear() {
        if (!await history.clear.isVisible()) await browseHistory();
        await history.clear.click();
        const dialog = page.getByRole('dialog', { name: 'Clear database history?', exact: true });
        const confirm = dialog.getByTestId('app-shell-confirmation-confirm');
        await confirm.focus();
        await confirm.press('Enter');
        await dialog.waitFor({ state: 'hidden' });
        await history.clear.waitFor({ state: 'hidden' });
    }
    async function assertEmpty() {
        if (await buttons('More actions').isVisible()) await buttons('More actions').click();
        assert.equal(await buttons('History').isVisible(), false);
        if (await buttons('More actions').isVisible()) await buttons('More actions').click();
    }
    return { open, enter, run, browseHistory, clear, assertEmpty, entry, history, editor };
}

/** Clear the selected Link's history twice, with a second live Link as the negative control. */
export async function replaySupabasePairedHistory({
    page, visitFirst, visitSecond, firstMarker, afterMarker, secondMarker,
    firstRole, secondRole, focusMonaco, historyMenuFor, report = () => {},
}) {
    assert.ok(firstRole && secondRole);
    assert.notEqual(firstRole, secondRole);
    const selected = (marker, role) => [marker, role].join(' / ');
    await page.setViewportSize({ width: 1440, height: 900 });
    const first = consoleAt(page, visitFirst, focusMonaco, historyMenuFor, report, 'primary');
    const second = consoleAt(page, () => visitSecond(page), focusMonaco, historyMenuFor, report, 'secondary');

    await second.open();
    report('record the exact secondary query');
    await second.run(queryB, selected(secondMarker, secondRole));
    await second.browseHistory();
    await second.entry(queryB).waitFor();

    await first.open();
    report('run and clear the primary History');
    await first.run(queryA, selected(firstMarker, firstRole));
    await first.enter(draft);
    await first.clear();
    assert.match(await first.editor.innerText(), /draft-between-clears/);

    await first.open();
    report('verify the primary draft and empty History after reopen');
    await first.editor.locator('.view-line, .cm-line').filter({ hasText: 'draft-between-clears' }).first().waitFor();
    await first.assertEmpty();
    report('run the new primary query');
    await first.run(newQuery, selected(afterMarker, firstRole));
    await first.open();
    report('verify the new primary History after reopen');
    await first.browseHistory();
    await first.entry(newQuery).waitFor();
    assert.equal(await first.entry(queryA).isVisible(), false);
    assert.equal(await first.entry(queryB).isVisible(), false);
    report('clear the primary History again');
    await first.clear();
    await first.open();
    report('verify the second primary Clear after reopen');
    await first.assertEmpty();

    await second.open();
    report('verify the secondary History survived both primary Clears');
    await second.browseHistory();
    await second.entry(queryB).waitFor();
    assert.equal(await second.entry(queryA).isVisible(), false);
    assert.equal(await second.entry(newQuery).isVisible(), false);
}
