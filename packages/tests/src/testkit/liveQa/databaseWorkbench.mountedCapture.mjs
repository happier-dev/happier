import assert from 'node:assert/strict';

import { waitFor } from '../timing.ts';

export async function openSelectedWorkbenchCapture({ page, open, workspaceId, serviceName, report }) {
    await open(`/projects/${encodeURIComponent(workspaceId)}/services`);
    const service = page.getByText(serviceName, { exact: true }).filter({ visible: true }).first();
    const row = service.locator('xpath=ancestor::*[.//*[@data-testid and contains(@data-testid,"-overflow")]][1]');
    const logsHeader = page.getByTestId('project-services-page-logs.header').filter({ visible: true });
    const capture = page.getByTestId('project-services-page-logs-capture').filter({ visible: true });
    try {
        await row.locator('[data-testid$="-overflow"]').first().click();
        await page.getByTestId('show-logs').filter({ visible: true }).click();
        await logsHeader.getByText(serviceName, { exact: true }).waitFor();
        report('capture-selected-service-logs-open', { selectedService: serviceName });
    } catch (error) {
        const visibleParts = await page.locator('[data-testid]:visible').evaluateAll(elements => elements
            .map(element => element.getAttribute('data-testid'))
            .filter(id => /(?:^show-logs$|-view:logs$|-logs(?:$|[.-])|-capture(?:$|-))/u.test(id ?? ''))).catch(() => []);
        report('capture-selected-service-controls-unavailable', { visibleParts });
        throw error;
    }
    return capture;
}

export async function turnOnSelectedWorkbenchCapture({
    page, open, workspaceId, serviceName, restartCommand, initial, processMarker, asksFirst, report,
}) {
    const capture = await openSelectedWorkbenchCapture({ page, open, workspaceId, serviceName, report });
    await capture.getByTestId('project-services-page-logs-capture-turn-on')
        .and(page.getByRole('button', { name: 'Turn on and restart', exact: true })).click();
    const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
    await page.getByText('Turn on capture?', { exact: true }).filter({ visible: true }).last().waitFor();
    assert.equal(await processMarker(), initial, 'Selected service restarted before consent');
    await button('Turn on capture').click();
    report('capture-review-accepted', { selectedService: serviceName });
    const pendingReview = capture.getByTestId(/-approval\.open$/u).filter({ visible: true });
    const approveRestart = page.getByTestId(/-effect-review$/u)
        .filter({ hasText: `Restart ${serviceName}?`, visible: true })
        .getByTestId(/-effect-review-approve$/u)
        .or(page.getByTestId('actions.confirmation-review.modal').filter({
            has: page.getByText(`Restart ${serviceName}?`, { exact: true }), visible: true,
        }).filter({
            has: page.getByTestId('actions.confirmation-review.project-command.command').filter({ hasText: restartCommand }),
        }).getByTestId('actions.confirmation-review.decision-approve'));
    const hasRestarted = async () => {
        const after = await processMarker();
        return after !== null && after !== initial;
    };
    try {
        await waitFor(async () => {
            if (await pendingReview.isVisible()) return true;
            if (!await approveRestart.isVisible() && !await hasRestarted()) return false;
            assert(!asksFirst, 'Ask first reached the restart before exposing its Capture approval');
            return true;
        }, {
            context: asksFirst ? 'Capture exposes its pending Ask first approval'
                : 'Capture exposes its pending approval or restarts the selected service',
            failFast: true,
        });
        if (asksFirst || await pendingReview.isVisible()) {
            await pendingReview.click();
            const approve = page.getByTestId('approvals.actions').getByTestId('approvals.approve').filter({ visible: true });
            await approve.waitFor();
            assert.equal(await processMarker(), initial, 'Selected service restarted before the Capture approval');
            await approve.click();
            report('capture-configure-approval-accepted', { selectedService: serviceName });
        }
        await waitFor(async () => await approveRestart.isVisible() || await hasRestarted(), {
            context: 'the selected service requests its exact restart review or restarts', failFast: true,
        });
        if (await approveRestart.isVisible()) {
            assert.equal(await processMarker(), initial, 'Selected service restarted before its exact restart approval');
            await approveRestart.click();
            report('capture-native-restart-approval-accepted', { selectedService: serviceName });
        }
        await waitFor(hasRestarted, { context: 'the approved selected service publishes a new process marker', failFast: true });
    } catch (error) {
        const outcome = await page.locator('[role="dialog"]:visible,[role="alert"]:visible,[data-testid*="effect-review"]:visible,[data-testid$="-logs-capture-approval"]:visible,[data-testid^="actions.confirmation-review"]:visible')
            .evaluateAll(elements => elements.slice(0, 12).map(element => ({
                id: element.getAttribute('data-testid'), text: element.textContent?.trim().slice(0, 400),
            }))).catch(() => []);
        report('capture-post-consent-outcome', { outcome });
        throw error;
    }
    report('capture-selected-service-restarted', { selectedService: serviceName });
}
