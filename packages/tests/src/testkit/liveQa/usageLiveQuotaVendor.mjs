import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    CLAUDE_CODE_E2E_OAUTH_SCOPE, CLAUDE_SUBSCRIPTION_SERVICE_ID,
    resolveQualifiedConnectedAccountServiceForLegacyServiceId, startConnectedServiceRecoveryTokenServer,
} from '../connectedServicesRecovery.ts';
import { repoRootDir } from '../paths.ts';
import {
    startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload,
} from '../providers/connectedAccountTlsRecordingProxy.ts';

export const QUOTA_METER_ID = 'five_hour';
const source = path => import(pathToFileURL(join(repoRootDir(), path)).href);

/**
 * Stand in for Claude's subscription API at its HTTPS boundary, one identity per Account id.
 * The daemon's quota reader, credential custody and Home persistence stay real.
 */
export async function startClaudeQuotaVendor({ scratch, env, accountIds }, retire) {
    const { CLAUDE_OAUTH_PROFILE_URL, CLAUDE_OAUTH_TOKEN_URL } = await source('packages/protocol/src/providers/claude/oauthProfile.ts');
    const vendorOrigin = new URL(CLAUDE_OAUTH_PROFILE_URL);
    const vendorUsagePath = new URL('./usage', vendorOrigin).pathname;
    const vendorToken = new URL(CLAUDE_OAUTH_TOKEN_URL);
    const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(CLAUDE_SUBSCRIPTION_SERVICE_ID);
    const accounts = accountIds.map(accountId => ({
        ref: { service, accountId }, accessToken: `${accountId}-vendor-access`, refreshToken: `${accountId}-vendor-refresh`,
        providerIdentity: { accountId: randomUUID(), email: `${accountId}@example.invalid` },
        organizationId: randomUUID(), reading: undefined, reads: 0,
    }));
    const tokenBody = account => ({ access_token: account.accessToken, refresh_token: account.refreshToken, expires_in: 3600,
        token_type: 'Bearer', scope: CLAUDE_CODE_E2E_OAUTH_SCOPE });
    const refreshed = body => tokenBody(accounts.find(account => body.includes(account.refreshToken)) ?? accounts[0]);
    const read = (path, account) => {
        if (path === vendorOrigin.pathname) return { status: 200, body: {
            account: { uuid: account.providerIdentity.accountId, email_address: account.providerIdentity.email, has_claude_max: true },
            organization: { uuid: account.organizationId, organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_20x' },
        } };
        if (path !== vendorUsagePath || !account.reading) return { status: 404, body: { error: 'unavailable_fixture_path' } };
        account.reads += 1;
        return { status: 200, body: { [QUOTA_METER_ID]: {
            utilization: account.reading.pct, resets_at: new Date(account.reading.reset).toISOString(),
        } } };
    };
    const oauth = await startConnectedServiceRecoveryTokenServer({ respond: ({ path, body }) => path === '/oauth/token'
        ? { status: 200, body: refreshed(body) } : { status: 404, body: { error: 'unavailable_fixture_path' } } });
    retire.push(() => oauth.stop());
    const byFingerprint = new Map(accounts.map(account => [
        'sha256:' + createHash('sha256').update(account.accessToken).digest('hex'), account]));
    const proxy = await startConnectedAccountTlsRecordingProxy({ additionalDnsNames: [vendorOrigin.hostname, vendorToken.hostname],
        responseForRequest(request) {
            const path = new URL(request.path, vendorOrigin).pathname;
            if (request.method === 'POST' && path === vendorToken.pathname && request.connectTarget.startsWith(vendorToken.hostname + ':')) {
                return { statusCode: 200, body: refreshed(request.body) };
            }
            const account = byFingerprint.get(request.authorizationFingerprint);
            if (request.method !== 'GET' || !account) return { statusCode: 403, body: { error: 'fixture_request_outside_read_scope' } };
            const reply = read(path, account);
            return { statusCode: reply.status, body: reply.body };
        },
    });
    retire.unshift(() => proxy.stop());
    const preload = await writeConnectedAccountTlsProxyPreload(scratch, proxy, [vendorOrigin.hostname, vendorToken.hostname]);
    Object.assign(env, {
        NODE_OPTIONS: `${env.NODE_OPTIONS} --import=${preload}`,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: oauth.tokenUrl,
        HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_CLIENT_ID: 'happier-e2e-claude-client',
    });
    const account = accountId => accounts.find(row => row.ref.accountId === accountId);
    return { service, accounts, expose: (accountId, reset, pct) => { account(accountId).reading = { reset, pct }; },
        countUsageReads: accountId => account(accountId).reads };
}

/** Open the fixture CLI's stored credential in this process, bound to the same Home. */
export async function readFixtureCliCredentials({ home, cliHomeDir }) {
    // The standalone live spec owns the CLI home used by the direct Account owners.
    Object.assign(process.env, { HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home.origin, HAPPIER_PUBLIC_SERVER_URL: home.origin });
    // The test CLI launcher removes the active-server override. Resolve the saved profile from the same Home URL.
    delete process.env.HAPPIER_ACTIVE_SERVER_ID;
    const config = await source('apps/cli/src/configuration.ts');
    config.reloadConfiguration();
    assert.equal(config.configuration.happyHomeDir, cliHomeDir);
    assert.equal(new URL(config.configuration.serverUrl).origin, home.origin);
    const { readStoredCredentials } = await source('apps/cli/src/persistence.ts');
    const credentials = await readStoredCredentials();
    assert(credentials?.token, 'The fixture needs the signed CLI Account credential');
    return credentials;
}

/** Save each vendor Account's OAuth credential through the Account owners, in either Account mode. */
export async function connectClaudeQuotaAccounts({ home, credentials, vendor, settings = {} }) {
    const { runWithServerHttpBaseUrl } = await source('apps/cli/src/api/client/serverHttpBaseUrl.ts');
    const { sealConnectedAccountContentForWrite } = await source('apps/cli/src/daemon/connectedServices/accountScopedCryptoMaterial.ts');
    const { resolveCliAccountContentStorageContext } = await source('apps/cli/src/api/client/accountKvJsonTransport.ts');
    const { mutateQualifiedConnectedAccountCredentialV4 } = await source('apps/cli/src/api/client/qualifiedConnectedAccountApi.ts');
    const { requireAccountSettingsMutationSuccess, updateAccountSettingsV2OnceAgainstLatest } =
        await source('apps/cli/src/settings/accountSettings/updateAccountSettingsV2WithRetry.ts');
    await runWithServerHttpBaseUrl(home.origin, async () => {
        requireAccountSettingsMutationSuccess(await updateAccountSettingsV2OnceAgainstLatest({ credentials, mutate: current => ({
            ...current, claudeUnifiedTerminalEnabled: false, claudeRemoteAgentSdkEnabled: true, experiments: true, ...settings,
            featureToggles: { ...current.featureToggles, 'connectedServices.quotas': true, ...settings.featureToggles },
        }) }));
        const { mode: accountMode } = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: home.origin });
        const scopes = CLAUDE_CODE_E2E_OAUTH_SCOPE;
        for (const { ref, accessToken, refreshToken, providerIdentity } of vendor.accounts) {
            const payload = { v: 1, values: { accessToken, refreshToken, scopes, tokenType: 'Bearer',
                providerAccountId: providerIdentity.accountId, providerEmail: providerIdentity.email, expiresAtMs: String(Date.now() + 3_600_000) } };
            const content = await sealConnectedAccountContentForWrite({ credentials, accountMode, kind: 'credential', payload,
                randomBytes, serverBaseUrl: home.origin });
            await mutateQualifiedConnectedAccountCredentialV4({ token: credentials.token, mutation: { ref, authenticationModeId: 'oauth', content,
                expectedCredentialRevision: null, metadata: { scopes: scopes.split(/\s+/u), providerIdentity } } });
        }
    });
}
