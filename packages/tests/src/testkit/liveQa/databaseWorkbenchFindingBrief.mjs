/**
 * Replay the contributed Finding Brief in an exact-tree Playwright worker using scripts/testing/runExactTree.mjs.
 * Pass the observed App asset and integrity, Home identity, loaded source SHA, and matching daemon stack.
 * For split-host execution, pass the controller's observed Home listener.
 */
import assert from 'node:assert/strict';
import { buildDatabaseFindingBriefV1 } from '../../../../plugins/database-workbench/src/insights/brief.ts';
import { databaseWorkbenchConfiguration } from './databaseWorkbench.browserCliHarness.mjs';
import { withFindingBriefCapture } from './databaseWorkbenchFindingBriefCapture.mjs';
import { replayFindingBriefSession } from './databaseWorkbenchFindingBriefSession.mjs';
import { withContributedCapture } from './databaseWorkbenchFindingSource.mjs';

const config = databaseWorkbenchConfiguration();
assert.match(config.values['home-id'] ?? '', /^srv_[A-Za-z0-9_-]+$/u);
const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));

async function submitSourceInput(page, title, next) {
    const form = page.getByRole('dialog').filter({ hasText: title });
    const submit = form.getByTestId('plugin-contributed-action-form-submit').filter({ visible: true });
    await next.or(submit).first().waitFor();
    await submit.waitFor();
    await submit.click();
    await next.first().waitFor();
}

async function exercise(resources, { root, databaseTarget, captureFinding, invoke }) {
    const { finding: before, captureSelection: baseline } = await captureFinding();
    const { finding: after, captureSelection: later } = await captureFinding();
    assert.notEqual(after.evidenceIdentity, before.evidenceIdentity);
    const { readBefore, findAfter } = before.verification;
    const baselineEvidence = await invoke(readBefore.action, readBefore.input);
    assert(baselineEvidence.ok && baselineEvidence.traceId === baseline.traceId);
    const laterEvidence = await invoke(findAfter.action, findAfter.input);
    assert(laterEvidence.ok && laterEvidence.items.some(row => row.traceId === later.traceId));

    await withContributedCapture(resources, {
        databaseTarget, before, after: { ...after, verification: before.verification },
        useSource: async contribution => {
            const { summary, observedWindow, coverage, title } = contribution.baseline;
            const expected = buildDatabaseFindingBriefV1({ finding: contribution.finding, sourceInput: {}, baseline: {
                observedWindow, coverage, summary: { records: summary.records,
                    ...(summary.calls === undefined ? {} : { calls: summary.calls }),
                    ...(summary.totalTimeMs === undefined ? {} : { totalTimeMs: summary.totalTimeMs }) },
            } });
            await replayFindingBriefSession(resources, {
                root, databaseTarget, expected, invoke, report,
                edit: ' I reviewed the verification scope for this Finding.',
                selectFinding: async page => {
                    await page.getByRole('tab', { name: 'Insight sources', exact: true }).click();
                    await page.getByText('Orders verification fixture', { exact: true }).click();
                    const record = page.getByText(title, { exact: true }).filter({ visible: true }).last();
                    await submitSourceInput(page, 'Review captured Orders baseline', record);
                    await record.click();
                    const send = page.getByRole('button', { name: 'Send brief', exact: true }).filter({ visible: true });
                    await submitSourceInput(page, 'Read captured Orders finding', send);
                    await contribution.prepareCurrent();
                },
            });
        },
    });
}

if (config.values['check-config']) {
    report('finding-brief-config-ready', { revision: config.values['loaded-sha'] });
} else {
    await withFindingBriefCapture(config, exercise);
}
