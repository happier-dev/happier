import assert from 'node:assert/strict';

export async function assertMountedSourcePin({ page, home, sourceId, sourcePin, environmentArtifactId, openDetail }) {
    // The real Source grant stays signed and live. Simulate an unavailable ordinary
    // Environment Artifact at the exact HTTP read boundary to exercise the fallback.
    const batch = new URL('/v1/artifacts/read', home).href;
    let withheld = 0;
    let sourcePinRead = false;
    const observe = response => {
        const url = new URL(response.url());
        if (response.ok() && url.origin === home && url.pathname === '/v1/artifacts/' + encodeURIComponent(sourcePin)
            && url.searchParams.get('projectSourceId') === sourceId) sourcePinRead = true;
    };
    const unavailable = async route => {
        const request = route.request();
        if (request.method() !== 'POST' || !request.postDataJSON()?.artifactIds?.includes(environmentArtifactId)) {
            await route.fallback();
            return;
        }
        const response = await route.fetch();
        if (!response.ok()) {
            await route.fulfill({ response });
            return;
        }
        const body = await response.json();
        const items = body.items.map(item => {
            if (item.artifactId !== environmentArtifactId) return item;
            withheld++;
            return { artifactId: item.artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
        });
        const headers = response.headers();
        for (const name of ['content-length', 'content-encoding', 'etag']) delete headers[name];
        await route.fulfill({ status: response.status(), headers, json: { ...body, items } });
    };
    await page.route(batch, unavailable);
    page.on('response', observe);
    try { await openDetail(); }
    finally {
        page.off('response', observe);
        await page.unroute(batch, unavailable);
    }
    assert.ok(withheld > 0, 'The requester encountered the exact unavailable Environment Artifact');
    assert.ok(sourcePinRead, 'Mounted Detail opened the real Source-scoped sealed pin');
}

export async function assertRequesterCapture({ page, open, home, selected, alternate, sealedPin, environmentArtifactId,
    statement = /\bSELECT\s+[^\n]*?integer\s+AS\s+id\b/iu, protectedOperand, report }) {
    const visible = id => page.getByTestId(id).filter({ visible: true }).last();
    const openEnvironment = target => open('/deployments/' + target.sourceId, { deploymentEnvironment: target.environmentId });
    const readDetail = async (target, queryId, insights = false) => {
        if (insights) {
            assert((await open('/plugins/happier.telemetry/insights/environment/' +
                target.sourceId + '/' + target.environmentId + '/traces'))?.ok());
        } else {
            assert((await openEnvironment(target))?.ok());
            await visible('project-deployments.environment.tab:telemetry').click();
        }
        await visible('project-deployments.telemetry.tab:queries').click();
        await visible('telemetry.capture.query.' + queryId).click();
        const detail = visible('project-deployments.telemetry.query');
        const masked = detail.getByText('[redacted]', { exact: false }).last();
        const unavailable = visible('project-deployments.telemetry.query.unavailable-details-toggle');
        await masked.or(unavailable).first().waitFor();
        if (await unavailable.isVisible()) {
            await unavailable.click();
            const cause = (await detail.innerText()).match(/(?:^|\n)(?:Error|Code):\s*([a-z][a-z0-9_.-]+)/iu)?.[1];
            throw new Error('Requester Capture Detail unavailable (' + (cause ?? 'unclassified') + ')');
        }
        assert.ok(await masked.isVisible(), 'The real SQL operands are masked in requester Capture');
        await detail.getByText(statement).first().waitFor();
        if (protectedOperand) assert.ok(!(await detail.innerText()).includes(protectedOperand));
        report('requester-masked-capture', { queryId, surface: insights ? 'insights' : 'detail' });
        return { detail, masked };
    };

    const { detail, masked } = await readDetail(selected, selected.queryId);
    await visible('project-deployments.telemetry.tab:logs').click();
    await detail.waitFor({ state: 'hidden' });
    await visible('project-deployments.telemetry.tab:queries').click();
    await masked.waitFor();
    await detail.getByText(statement).first().waitFor();
    report('requester-restored-query-after-logs', { queryId: selected.queryId });
    const freshQuery = await selected.nextQuery();
    assert.notEqual(freshQuery, selected.queryId);
    if (sealedPin) {
        await assertMountedSourcePin({ page, home, sourceId: selected.sourceId, sourcePin: sealedPin, environmentArtifactId,
            openDetail: () => readDetail(selected, freshQuery),
        });
        report('requester-source-pin-read', { sourceId: selected.sourceId, queryId: freshQuery });
    } else await readDetail(selected, freshQuery);
    await readDetail(selected, freshQuery, true);
    const denied = page.waitForResponse(async response => {
        const url = new URL(response.url());
        if (url.origin !== home) return false;
        const direct = (url.pathname === '/v1/deployments/environments/' + alternate.environmentId
            || url.pathname === '/v1/projects/sources/' + alternate.sourceId)
            && response.request().method() === 'GET' && [403, 404].includes(response.status());
        const batch = url.pathname === '/v1/projects/sources/read' && response.request().method() === 'POST' && response.ok();
        if (!direct && !batch) return false;
        const payload = await response.json().catch(() => null);
        const result = batch ? payload?.results?.find(row => row.sourceId === alternate.sourceId)?.result : payload;
        const cause = result?.errorCode ?? result?.error?.code ?? result?.error;
        if (!/^(source_(unavailable|access_denied)|deployment_(unavailable|access_denied))$/u.test(cause ?? '')) return false;
        report('requester-unshared-refusal', { code: cause, http: response.status() });
        return true;
    });
    await Promise.all([denied, openEnvironment(alternate)]);
    assert.equal(await visible('telemetry.capture.query.' + freshQuery).isVisible(), false);
}
