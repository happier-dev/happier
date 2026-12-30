import { randomBytes, randomUUID } from 'node:crypto';

import { GSC_OAUTH_AUTHORIZE_URL, SEO_ACTION_IDS, gscServiceRef, seoActionId } from '@happier-dev/plugins-seo/identity';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { expect } from 'vitest';

import { createAccountTokenForTests } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { prepareInstalledBrokerOAuthEntry } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';

import type { createPrivateDeploymentBroker } from './privateDeploymentBroker';

export const gscBrokerCallbackUrl = 'https://oauth-broker.example/v1/broker/oauth/callback';
export const gscAppCallbackUrl = 'https://app.example/oauth/connected-account/callback';
export const gscDailySchedule = { kind: 'interval', everyMs: 86_400_000, timezone: null, scheduleExpr: null } as const;

export async function enrollGscBrokerScheduleFixture(input: Readonly<{
    broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>>;
    brokerId: string; homeId: string; accountId: string; submitToken: string;
    keyId: string; publicKey: Uint8Array;
    property: string; connectedAccountId: string; automationId: string; triggerId: string;
}>) {
    const { broker, brokerId, homeId, accountId, submitToken, keyId, publicKey, property, connectedAccountId, automationId, triggerId } = input;
    const authority = {
        homeId, accountId, encryptionMode: 'e2ee' as const, isCurrent: () => true,
        credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(randomBytes(32), 'base64url') },
    };
    const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
    const attempt = await prepareInstalledBrokerOAuthEntry(authority, {
        brokerId, callbackUrl: gscBrokerCallbackUrl, appCallbackUrl: gscAppCallbackUrl,
        authorizeOrigin: new URL(GSC_OAUTH_AUTHORIZE_URL).origin, wrappingKey,
        entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null,
            ref: { service: gscServiceRef, accountId: connectedAccountId }, settings: {} },
        configurationValues: {},
    });
    if (!attempt) throw new Error('Expected App Search Console enrollment');
    const post = (url: string, payload: object) => broker.app.inject({ method: 'POST', url,
        headers: { authorization: `Bearer ${submitToken}` }, payload });
    try {
        const started = await post(BROKER_ENTRIES_PATH_V1, attempt.enrollment);
        expect(started.statusCode, started.body).toBe(201);
        const link = attempt.openUrl(started.json());
        if (!link) throw new Error('Expected the App to open the Broker start answer');
        const callback = await broker.app.inject({ method: 'GET', url: new URL(gscBrokerCallbackUrl).pathname,
            query: { state: new URL(link).searchParams.get('state')!, code: 'fixture-code' } });
        expect(callback.statusCode).toBe(303);
        const activation = attempt.prepareActivation(String(callback.headers.location));
        if (!activation) throw new Error('Expected the App to read the Broker browser return');
        const completed = await post(BROKER_ENTRIES_PATH_V1, activation);
        expect(completed.statusCode, completed.body).toBe(201);
        expect(attempt.readCompletion(completed.json())).not.toBeNull();
    } finally {
        attempt.close();
    }

    const permission = await prepareInstalledBrokerPermission(authority, {
        brokerId, wrappingKey, entries: [attempt], actionId: seoActionId(SEO_ACTION_IDS.gscSync),
        input: { property, accountId: connectedAccountId }, endsAt: Date.now() + gscDailySchedule.everyMs * 4,
        subject: { kind: 'schedule', automationId, triggerId: AutomationTriggerIdSchema.parse(triggerId),
            triggerRevision: 1, schedule: gscDailySchedule },
    });
    if (!permission) throw new Error('Expected the App to sign Search Console consent');
    const allowed = await post(BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
    expect(allowed.statusCode, allowed.body).toBe(201);
    return { broker: { brokerId, permission: permission.ref }, due: new Date(permission.enrollment.permission.startsAt) };
}
