/**
 * Mounted Capture rows 25 and 26 with two disposable Accounts and two Environments.
 * Run one --account-mode=plain|e2ee against a matched App, Home and daemon using the
 * same --bed-url and source identity arguments as databaseWorkbench.namedConnection.browserCli.mjs.
 * For the Supabase row, pass --supabase-reader-file with the scoped native reader.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../auth.ts';
import { setUsername } from '../socialFriends.ts';
import { waitFor } from '../timing.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { withRequesterCaptureEnvironments } from './databaseWorkbench.captureRequester.fixture.mjs';
import { assertRequesterCapture } from './databaseWorkbench.captureRequester.mount.mjs';
import { acceptsHostedTelemetryReader, hostedKeyFlowEndpoint, hostedTelemetryProviders, withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const config = databaseWorkbenchConfiguration({ 'account-mode': { type: 'string' }, 'supabase-reader-file': { type: 'string' } });
const mode = config.values['account-mode'];
assert.ok(mode === 'plain' || mode === 'e2ee', 'Select --account-mode=plain or --account-mode=e2ee');
const readerFile = config.values['supabase-reader-file'];
if (readerFile !== undefined) assert.ok(isAbsolute(readerFile) && mode === 'e2ee', 'Select an absolute Supabase reader file and E2EE');
const report = (step, fields = {}) => console.log(JSON.stringify({ step, mode, ...fields }));
const authHeaders = auth => ({ Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' });

async function replay(fixture, selected, alternate, capture = {}) {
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
            await assertRequesterCapture({ page, open, home, selected, alternate, sealedPin, environmentArtifactId, ...capture, report });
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

async function replayWithSupabase(fixture, databaseUrl) {
    const { action, homeId } = fixture;
    const provider = hostedTelemetryProviders.supabase;
    assert.ok(acceptsHostedTelemetryReader(provider, databaseUrl), 'Expected the scoped Supabase pooler reader');
    const statement = /\bSELECT\s+label\s+AS\s+marker\s+FROM\s+public[.]dbw_invoices\b/iu;
    const runHosted = work => withDatabaseWorkbenchTelemetryFixture(fixture, {
        label: 'Supabase requester', hosted: { ...provider, databaseUrl }, report,
    }, work);

    async function placement({ sourceId, environmentId, workload, initialTraceId }) {
        const address = { serverId: homeId, environmentId };
        const source = { serverId: homeId, sourceId };
        const account = { onMachine: false };
        const byTrace = async traceId => {
            assert.match(traceId, /^[a-f0-9]{32}$/u);
            let queryId;
            await waitFor(async () => {
                const result = await action(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, {
                    source: { kind: 'environment', ...address }, page: { limit: 20 },
                });
                queryId = result.items?.find(row => row.traceId === traceId)?.id;
                return typeof queryId === 'string';
            }, { context: 'signed query list settles for the exact Supabase trace', failFast: true });
            return queryId;
        };
        return {
            sourceId, environmentId, queryId: await byTrace(initialTraceId),
            read: async () => (await action('deployments.environments.get', address)).environment,
            updateAudience: async audience => {
                const { source: current } = await action('projects.sources.read', source, account);
                assert.equal(current.id, sourceId);
                return action('projects.sources.update', { ...source, expectedRevision: current.revision, patch: { audience } },
                    { ...account, change: true });
            },
            nextQuery: async () => {
                const response = await fetch(new URL(hostedKeyFlowEndpoint, workload));
                assert.equal(response.status, 200);
                const result = await response.json();
                assert.deepEqual(result.rows, [{ marker: provider.marker }]);
                assert.equal(result.telemetry?.accepted, true);
                return byTrace(result.telemetry.traceId);
            },
        };
    }

    return runHosted(async first => runHosted(async second => {
        assert.notEqual(first.sourceId, second.sourceId);
        assert.notEqual(first.environmentId, second.environmentId);
        const selected = await placement(first);
        const alternate = await placement(second);
        assert.notEqual(selected.queryId, alternate.queryId);
        return replay(fixture, selected, alternate, { statement, protectedOperand: 'supabase-1218-owned-marker' });
    }));
}

if (config.values['check-config']) report('configuration-ok');
else {
    let databaseUrl;
    if (readerFile !== undefined) {
        databaseUrl = (await readFile(readerFile, 'utf8')).trim();
        const address = URL.parse(databaseUrl);
        assert.ok(address?.protocol === 'postgresql:' && /^[a-z0-9-]+\.pooler\.supabase\.com$/u.test(address.hostname),
            'Use the authorized TLS-verified Supabase reader');
    }
    await withDatabaseWorkbenchAccount(config, async fixture => {
        if (databaseUrl !== undefined) return replayWithSupabase(fixture, databaseUrl);
        await withRequesterCaptureEnvironments(fixture, ({ selected, alternate }) => replay(fixture, selected, alternate));
    }, { accountMode: mode });
    if (!process.exitCode) report('requester-capture-passed', { revision: config.values['loaded-sha'] });
}
