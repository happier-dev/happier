import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import nacl from 'tweetnacl';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import {
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, accountApiTokenLabelBindingV1,
    AccountApiTokensCreateActionOutputV1Schema, formatAccountApiTokenCredentialV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import {
    EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionRequestEnvelopeV2Schema,
    ExternalActionResponseEnvelopeV2Schema, parseExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_CALENDAR_EXPORT_ACTION_ID_V1 as actionId } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageFileResultSchema } from '@happier-dev/protocol/usage/usageExport';
import { prepareCliPrivateLabel } from '../../../../../apps/cli/src/api/privateLabels.ts';
import { connect } from '../../../../sdk/src/index.public.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { seedUsageQaQuota } from '../../../src/testkit/usageQa/seedUsageQaQuota.ts';

const { values } = parseArgs({ options: { 'bed-url': { type: 'string' } } });
const home = new URL(values['bed-url']);
assert(home.protocol === 'https:' && home.href === `${home.origin}/`, 'Use the approved HTTPS QA Home origin');
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const actionPath = EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + encodeURIComponent(actionId);

async function issueProtectedToken({ auth, accountId, serverId, request }) {
    const tokenId = randomUUID();
    const { accountMachineKey, accountSigningSeed } = auth;
    const contentRoot = deriveAccountContentRootV2(accountSigningSeed);
    const wrappingSecret = randomBytes(32);
    try {
        const recipient = await deriveAccountXWingDraft11PublicKey(contentRoot);
        const contentIdentity = { accountId, serverIdentityId: serverId,
            contentPublicKey: encodeBase64(nacl.box.keyPair.fromSecretKey(accountMachineKey).publicKey),
            accountXWingPublicKey: encodeBase64(recipient, 'base64url') };
        const [label, access] = await Promise.all([
            prepareCliPrivateLabel({ endpoint: home.origin, token: auth.token, accountId, accountMode: 'e2ee', homeId: serverId,
                recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, readXWingPublicKey: async () => recipient,
                binding: accountApiTokenLabelBindingV1(tokenId), value: 'Calendar parity' }),
            wrapApiTokenEncryptionAccessV2({ context: { ...contentIdentity, tokenId }, wrappingSecret, contentRoot,
                contentPrivateKey: accountMachineKey, randomBytes }),
        ]);
        const response = await request(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, 'POST', { tokenId, label, encryption: { access } });
        assert.equal(response.status, 200, 'The signed-in Account must issue the protected PAT');
        const issued = AccountApiTokensCreateActionOutputV1Schema.parse(await response.json());
        assert.equal(issued.apiToken.hasEncryptionAccess, true);
        return { bearer: issued.token, credential: formatAccountApiTokenCredentialV1({ ...contentIdentity, bearer: issued.token,
            wrappingSecret: encodeBase64(wrappingSecret, 'base64url') }) };
    } finally {
        wrappingSecret.fill(0);
        contentRoot.fill(0);
    }
}

await withLiveUsageAccount({ app: home, home, label: 'live-usage-calendar-external', emit,
    prepareDaemon: async ({ env }) => {
        // The signed quota producer owns this fixture. Do not query providers with synthetic credentials.
        env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = '0';
        env.HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED = '0';
        return {};
    } }, async fixture => {
    const { auth, machineId, act } = fixture;
    const nowMs = Date.now();
    const request = async (path, method = 'GET', body) => {
        const response = await fetch(new URL(path, home), { method, redirect: 'error',
            headers: { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json',
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        if (!response.ok) {
            const failure = await response.json().catch(() => null);
            const typed = value => typeof value === 'string' && /^[a-z0-9_]{1,70}$/u.test(value) ? value : null;
            emit('signed_calendar_fixture_refused', { path: path.split('?')[0], method, status: response.status,
                code: typed(failure?.error), reason: typed(failure?.reason) });
        }
        assert.equal(response.status, 200, `Signed quota fixture request failed: ${method} ${path.split('?')[0]}`);
        return response.json();
    };
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1));
    assert.equal(currentness.mode, 'e2ee');
    const contentRoot = deriveAccountContentRootV2(auth.accountSigningSeed);
    const [quota] = await seedUsageQaQuota({ request, nowMs, writePolicy: admitAccountWritePolicy(currentness),
        material: { type: 'dataKey', machineKey: auth.accountMachineKey, contentRoot } })
        .finally(() => contentRoot.fill(0));
    assert(quota, 'The signed quota producer must publish a reset');
    const target = { kind: 'machine', machineId };
    const input = {
        query: normalizeUsageQuery({ includeQuota: true }),
        selectedEvents: [{ account: quota.source.ref, kind: 'reset', meterId: 'five-hour' }],
    };
    const signed = UsageFileResultSchema.parse(await act(actionId, input));
    const expectedReset = new Date(nowMs + 2 * 3600_000).toISOString().replace(/[-:]|\.\d{3}/gu, '');
    assert.equal(signed.mediaType, 'text/calendar');
    assert(Buffer.from(signed.base64, 'base64').toString('utf8').includes(`DTSTART:${expectedReset}\r\n`),
        'The present-user control must contain the selected reset');

    const { bearer, credential } = await issueProtectedToken(fixture);
    const requestId = randomUUID();
    const bare = await fetch(new URL(actionPath, home), { method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, requestId, target, input }) });
    const refusal = parseExternalActionResponseEnvelopeV1(await bare.json());
    emit('bare_calendar_read', { status: bare.status, refusal: refusal?.execution.ok === false ? refusal.execution.errorCode : null });

    let protectedHttp = false;
    const sdk = connect({ endpoint: home, token: credential, transport: { fetch: async (url, init) => {
        const response = await fetch(url, init);
        if (url.pathname === actionPath) {
            const body = JSON.parse(String(init.body));
            const outbound = ExternalActionRequestEnvelopeV2Schema.safeParse(body.envelope ?? body);
            const inbound = ExternalActionResponseEnvelopeV2Schema.safeParse(await response.clone().json().catch(() => null));
            protectedHttp = outbound.success && inbound.success && response.ok;
            emit('protected_calendar_http', { status: response.status, requestEncrypted: outbound.success, replyEncrypted: inbound.success });
        }
        return response;
    } } });
    try {
        const result = await sdk.actions.usage.calendar.export(input, { target }).catch(error => {
            emit('calendar_sdk_failure', { code: error.code,
                preparingRequest: error.message === 'The encrypted Action request could not be prepared.',
                openingResponse: error.message === 'The Happier Action API returned an invalid response envelope.' });
            throw error;
        });
        assert(protectedHttp, 'The protected Calendar route must carry an encrypted request and reply');
        assert.equal(UsageFileResultSchema.parse(result).base64, signed.base64, 'The SDK must return the exact signed .ics bytes');
        const bareExecution = refusal?.execution;
        assert(bareExecution?.ok === false && bareExecution.errorCode === 'credential_scope_denied',
            'A bare E2EE bearer must get the typed refusal and no calendar file');
        emit('calendar_sdk_file_verified', { sameSignedBytes: true });
    } finally {
        await sdk.close();
    }
});
