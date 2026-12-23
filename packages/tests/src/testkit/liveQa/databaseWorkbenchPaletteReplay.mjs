import assert from 'node:assert/strict';

import { decodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';

export async function openWorkbenchFromPalette(page, { targetLinkId, environmentId, query }) {
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByTestId('universal-search-host').filter({ visible: true });
    await palette.getByPlaceholder('Search or run a command…', { exact: true }).fill(query);
    const option = palette.locator(`[data-testid*=":option:"][data-testid*="${targetLinkId}"]`).filter({ visible: true });
    await option.waitFor();
    assert.equal(await option.count(), 1);
    await option.click();
    await page.waitForURL(url => url.searchParams.get('deploymentEnvironment') === environmentId
        && decodeWorkbenchSubPath(url.searchParams.get('deploymentPluginPath') ?? '').target?.targetLinkId === targetLinkId);
}
