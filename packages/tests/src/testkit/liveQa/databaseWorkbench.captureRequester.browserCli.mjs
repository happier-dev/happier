/**
 * Mounted Capture rows 25 and 26 with two disposable Accounts and two native Environments.
 * Run one --account-mode=plain|e2ee against a matched App, Home and daemon using the
 * same --bed-url and source identity arguments as databaseWorkbench.namedConnection.browserCli.mjs.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../auth.ts';
import { setUsername } from '../socialFriends.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { withRequesterCaptureEnvironments } from './databaseWorkbench.captureRequester.fixture.mjs';
import { assertRequesterCapture } from './databaseWorkbench.captureRequester.mount.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const config = databaseWorkbenchConfiguration({ 'account-mode': { type: 'string' } });
const mode = config.values['account-mode'];
assert.ok(mode === 'plain' || mode === 'e2ee', 'Select --account-mode=plain or --account-mode=e2ee');
const report = (step, fields = {}) => console.log(JSON.stringify({ step, mode, ...fields }));
const authHeaders = auth => ({ Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' });

async function replay(fixture, selected, alternate) {
    const { home, homeId, accountId } = fixture;
    const peer = mode === 'plain' ? await createTestAuth(home, { allowPlain: true }) : (await createPqEnrolledTestAccount(home, homeId)).auth;
    const headers = authHeaders(peer);
    const profileUrl = new URL('/v1/account/profile', home);
    let failed = false;
    let audienceGranted = false;
    try {
        const profile = await fetch(profileUrl, { headers });
        assert.equal(profile.status, 200);
        const { id: peerId } = await profile.json();
        assert.equal(typeof peerId, 'string');
        assert.notEqual(peerId, accountId);
        for (const auth of [fixture.auth, peer]) {
            const encryption = await fetch(new URL('/v1/account/encryption', home), { headers: authHeaders(auth) });
            assert.equal(encryption.status, 200);
            assert.equal((await encryption.json()).mode, mode);
        }
        const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
        await setUsername(home, fixture.auth.token, 'qfowner_' + suffix);
        await setUsername(home, peer.token, 'qfpeer_' + suffix);
        for (const [auth, uid] of [[fixture.auth, peerId], [peer, accountId]]) {
            const response = await fetch(new URL('/v1/friends/add', home), {
                method: 'POST', headers: authHeaders(auth), body: JSON.stringify({ uid }),
            });
            assert.equal(response.status, 200, 'The fixture Accounts must be eligible to share a Source');
        }
        const grant = await selected.updateAudience([{ principal: { kind: 'account', accountId: peerId }, level: 'view' }]);
        audienceGranted = true;
        const readSource = target => {
            const url = new URL('/v1/projects/sources/' + target.sourceId, home);
            url.searchParams.set('serverId', homeId);
            return fetch(url, { headers });
        };
        const [admitted, refused] = await Promise.all([readSource(selected), readSource(alternate)]);
        assert.equal(admitted.status, 200);
        assert.equal((await admitted.json()).source?.id, selected.sourceId);
        assert.ok([403, 404].includes(refused.status));
        const refusal = await refused.json();
        assert.match(refusal?.errorCode ?? refusal?.error?.code ?? refusal?.error, /^source_(unavailable|access_denied)$/u);
        report('requester-signed-source-audience', { admitted: admitted.status, refused: refused.status });

        let sealedPin;
        let environmentArtifactId;
        if (mode === 'e2ee') {
            sealedPin = grant?.source?.telemetryCollectorGrant?.contentArtifactId;
            assert.equal(typeof sealedPin, 'string');
            const environment = await selected.read();
            environmentArtifactId = environment.contentArtifactId;
            assert.equal(typeof environmentArtifactId, 'string');
            assert.notEqual(environmentArtifactId, sealedPin);
            const pin = new URL('/v1/artifacts/' + encodeURIComponent(sealedPin), home);
            pin.searchParams.set('projectSourceId', selected.sourceId);
            const [sourceArtifact, environmentArtifact] = await Promise.all([
                fetch(pin, { headers }),
                fetch(new URL('/v1/artifacts/' + encodeURIComponent(environment.contentArtifactId), home), { headers }),
            ]);
            assert.equal(sourceArtifact.status, 200, 'The requester can read the exact Source-scoped sealed pin');
            assert.ok([200, 403, 404, 409].includes(environmentArtifact.status), 'The normal Environment Artifact read settles');
            report('requester-artifact-outcomes', { source: sourceArtifact.status, environment: environmentArtifact.status });
            await Promise.all([sourceArtifact.body?.cancel(), environmentArtifact.body?.cancel()]);
        }
        const browserOptions = mode === 'plain' ? { restoreAccount: true } : { bootstrapAccount: { mode: 'dataKey', auth: peer } };
        await fixture.browserStep(async (page, open) => {
            if (mode === 'plain') {
                await restoreDatabaseWorkbenchBrowserAccount({ fixture: { auth: peer, accountId: peerId, home }, page, open });
            } else {
                const [profile, document] = await Promise.all([
                    page.waitForResponse(response => {
                        const url = new URL(response.url());
                        return response.ok() && url.origin === home && url.pathname === profileUrl.pathname;
                    }), open('/'),
                ]);
                assert.equal((await profile.json()).id, peerId);
                assert.ok(!document || document.ok());
                assert.equal(new URL(page.url()).origin, fixture.app);
                await page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')).first().waitFor();
            }
            await assertRequesterCapture({ page, open, home, selected, alternate, sealedPin, environmentArtifactId, report });
        }, browserOptions);
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (audienceGranted) {
            try { await selected.updateAudience([]); }
            catch {
                console.error('Requester Capture Source audience withdrawal incomplete');
                if (!failed) process.exitCode = 1;
            }
        }
        try {
            const retirementHeaders = mode === 'e2ee'
                ? authHeaders(await createTestAccountRecoveryAuth(home, peer, 'ml-dsa-65')) : headers;
            const deleted = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers: retirementHeaders, body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            assert.equal(deleted.status, 200);
            assert.equal((await fetch(profileUrl, { headers: retirementHeaders })).status, 401);
            report('requester-account-retired');
        } catch {
            console.error('Requester Capture peer Account cleanup incomplete');
            if (!failed) process.exitCode = 1;
        } finally {
            peer.accountSigningSeed.fill(0);
        }
    }
}

if (config.values['check-config']) report('configuration-ok');
else {
    await withDatabaseWorkbenchAccount(config, async fixture => {
        await withRequesterCaptureEnvironments(fixture, ({ selected, alternate }) => replay(fixture, selected, alternate));
    }, { accountMode: mode });
    if (!process.exitCode) report('requester-capture-passed', { revision: config.values['loaded-sha'] });
}
