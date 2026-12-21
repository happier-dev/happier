import assert from 'node:assert/strict';

import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { openSupabaseFixtureProject } from './databaseWorkbench.supabaseFixture.mjs';

export async function replaySupabaseWriterWrite({ resources, placement, poolerSecretName, project, beforeMarker, afterMarker, adjacentMarker }) {
    for (const marker of [beforeMarker, afterMarker]) assert.match(marker, /^[a-z][a-z0-9-]+$/u);
    assert.notEqual(beforeMarker, afterMarker);
    assert.notEqual(adjacentMarker, afterMarker);
    const { read, change } = await openSupabaseFixtureProject(project);
    const readMarkers = () => read('SELECT id, label FROM public.dbw_invoices WHERE id IN (1, 2) ORDER BY id');
    const markers = selected => [{ id: 1, label: selected }, { id: 2, label: adjacentMarker }];
    assert.deepEqual(await readMarkers(), markers(beforeMarker));
    let failure;
    try {
        await resources.browserStep(async (page, open) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            const id = name => page.getByTestId(name).filter({ visible: true }).last();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const profile = page.waitForResponse(response => {
                const url = new URL(response.url());
                return response.ok() && url.origin === resources.home && url.pathname === '/v1/account/profile';
            });
            await open('/deployments/' + encodeURIComponent(placement.projectSourceId), {
                deploymentEnvironment: placement.environmentId, deploymentService: placement.linkId,
            });
            assert.equal((await (await profile).json()).id, resources.accountId);
            await id('project-deployments.database.query').click();
            const run = button('Run');
            if (!await run.isVisible()) await button('Console').click();
            const enter = async sql => {
                const monaco = page.locator('.monaco-editor').filter({ visible: true });
                if (await monaco.count()) await focusMonacoEditor(page.locator('body'));
                else await page.locator('.cm-editor:visible .cm-content').last().focus();
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.insertText(sql);
            };
            const approval = page.getByRole('dialog', { name: 'Run these database changes?', exact: true });
            async function runWriteUntil(settled) {
                await run.click();
                await approval.or(settled).first().waitFor();
                if (await approval.isVisible()) {
                    assert.deepEqual(await readMarkers(), markers(beforeMarker));
                    const challenge = approval.getByTestId('actions.confirmation-review.typed-confirmation');
                    if (await challenge.isVisible()) {
                        const instruction = await challenge.getAttribute('aria-label');
                        assert(instruction);
                        await challenge.fill(instruction);
                    }
                    await approval.getByTestId('actions.confirmation-review.decision-approve')
                        .or(approval.getByTestId('app-shell-confirmation-confirm'))
                        .or(approval.getByTestId('web-modal-confirm')).filter({ visible: true }).first().click();
                }
                await settled.waitFor();
            }

            const results = id('database-result');
            await enter('SELECT label FROM public.dbw_invoices WHERE id = 1');
            await run.click();
            await results.getByText(beforeMarker, { exact: true }).waitFor();
            const writeMode = page.getByRole('radio', { name: 'Write', exact: true });
            await writeMode.click();
            assert.equal(await writeMode.getAttribute('aria-checked'), 'true');
            const statement = "UPDATE public.dbw_invoices SET label='" + afterMarker + "' WHERE id = 1 RETURNING label";
            await enter(statement);
            const choose = id('database-workbench.write-setup.secret');
            await runWriteUntil(choose);
            assert.deepEqual(await readMarkers(), markers(beforeMarker));
            await choose.click();
            await id('saved-secret-picker').getByText(poolerSecretName, { exact: true }).click();
            await id('database-workbench.write-setup.save').click();
            const confirmation = id('app-shell-confirmation-confirm');
            const rebound = choose.waitFor({ state: 'hidden' });
            const needsConfirmation = await Promise.race([confirmation.waitFor().then(() => true), rebound.then(() => false)]);
            if (needsConfirmation) await confirmation.click();
            await rebound;

            await enter(statement);
            await runWriteUntil(results.getByText(afterMarker, { exact: true }));
            assert.deepEqual(await readMarkers(), markers(afterMarker));
        });
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        try {
            const rows = await readMarkers();
            if (rows[0]?.id === 1 && rows[0].label === afterMarker) {
                const restored = await change("UPDATE public.dbw_invoices SET label='" + beforeMarker
                    + "' WHERE id=1 AND label='" + afterMarker + "' RETURNING label");
                assert.deepEqual(restored, [{ label: beforeMarker }]);
                assert.deepEqual(await readMarkers(), markers(beforeMarker));
            }
        } catch (cleanupError) {
            if (!failure) throw cleanupError;
            console.error('Owned Supabase Write fixture cleanup failed', cleanupError.name);
        }
    }
}
