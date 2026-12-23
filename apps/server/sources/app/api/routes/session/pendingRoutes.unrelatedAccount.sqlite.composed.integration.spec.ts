import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildTrustedHostSessionInputAdmissionV1,
  FeaturesResponseSchema,
} from '@happier-dev/protocol';

import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionLookupByTagsRoute } from '@/app/api/routes/session/registerSessionLookupByTagsRoute';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { sendSessionMessage } from '../../../../../../cli/src/session/services/sendSessionMessage';
import { installAxiosFastifyAdapter } from '../../../../../../cli/src/testkit/http/axiosAdapter';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';

describe('no-wait Session input from an Account without a grant', () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-pending-unrelated-',
      initAuth: true,
    });
    await getOrCreateServerIdentityId();
  }, 120_000);

  afterAll(async () => {
    await harness.close();
  });

  it('refuses at admission, persists nothing and returns the typed refusal to the CLI caller', async () => {
    harness.resetEnv({
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    });
    const [owner, invited, unrelated] = await Promise.all(
      [0, 1, 2].map(() =>
        db.account.create({
          data: {
            ...createSignedAccountContentBinding(),
            encryptionMode: 'plain',
          },
          select: { id: true },
        }),
      ),
    );
    const session = await db.session.create({
      data: {
        accountId: owner.id,
        tag: randomUUID(),
        metadata: '{}',
        encryptionMode: 'plain',
        active: true,
        currentStorageState: 'hosted',
      },
      select: { id: true },
    });
    await db.sessionGrant.create({
      data: {
        principalKind: 'account',
        sessionId: session.id,
        createdByAccountId: owner.id,
        accountId: invited.id,
        accessLevel: 'edit',
        canApprovePermissions: false,
      },
    });
    const token = (accountId: string) =>
      auth.createToken(accountId, undefined, {
        signIn: { none: 'readiness' },
        kind: 'account',
        authority: 'present_user',
      });
    const [invitedToken, unrelatedToken] = await Promise.all([
      token(invited.id),
      token(unrelated.id),
    ]);
    const readPersisted = async () => ({
      pending: await db.sessionPendingMessage.findMany({
        where: { sessionId: session.id },
        select: { localId: true },
      }),
      messages: await db.sessionMessage.count({
        where: { sessionId: session.id },
      }),
      state: await db.session.findUniqueOrThrow({
        where: { id: session.id },
        select: {
          pendingCount: true,
          pendingVersion: true,
          pendingActivationRequestId: true,
        },
      }),
    });
    const plainInput = (localId: string) => ({
      localId,
      messageRole: 'user',
      requestedAction: { v: 1, kind: 'enqueue' },
      content: {
        t: 'plain',
        v: {
          role: 'user',
          content: { type: 'text', text: 'Reply with only OUTSIDE.' },
        },
      },
    });

    await withAuthenticatedTestApp(
      (app) => {
        registerSessionLookupByTagsRoute(app);
        registerSessionListingRoutes(app);
        registerAccountEncryptionRoutes(app);
        sessionPendingRoutes(app);
      },
      async (app) => {
        const before = await readPersisted();

        // (a) The Home's Pending admission refuses the outside Account with its typed code.
        const refused = await app.inject({
          method: 'POST',
          url: `/v2/sessions/${session.id}/pending`,
          headers: { authorization: `Bearer ${unrelatedToken}` },
          payload: plainInput('outside-route'),
        });
        expect(refused.statusCode, refused.body).toBe(404);
        expect(refused.json()).toEqual({ error: 'session-not-found' });

        // The CLI's no-wait send resolves the Session first; the same Account sees no Session.
        const origin = 'https://unrelated-session-input.test';
        const uninstall = installAxiosFastifyAdapter({ app, origin });
        try {
          const sent = await runWithServerHttpBaseUrl(origin, () =>
            sendSessionMessage({
              credentials: { token: unrelatedToken, encryption: null },
              idOrPrefix: session.id,
              localId: 'outside-cli',
              message: 'Reply with only OUTSIDE.',
              wait: false,
              timeoutMs: 5_000,
              explicitMessageSend: true,
              executionAuthority: 'present_user',
              inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
              serverFeaturesSnapshot: FeaturesResponseSchema.parse({
                features: {},
                capabilities: {
                  encryption: {
                    storagePolicy: 'optional',
                    allowAccountOptOut: true,
                    defaultAccountMode: 'plain',
                  },
                  session: { pendingInput: { protocolVersion: 5 } },
                },
              }),
            }),
          );
          // (c) The typed refusal reaches the caller instead of an accepted receipt.
          expect(sent).toMatchObject({
            ok: false,
            code: 'session_not_found',
            admissionResult: {
              status: 'rejected',
              code: 'session_input_target_unavailable',
            },
          });
        } finally {
          uninstall();
        }

        // (b) Nothing was persisted for either refused attempt.
        expect(await readPersisted()).toEqual(before);

        // Control: the granted Account's identical request is admitted, so the refusal is the grant.
        const admitted = await app.inject({
          method: 'POST',
          url: `/v2/sessions/${session.id}/pending`,
          headers: { authorization: `Bearer ${invitedToken}` },
          payload: plainInput('invited-route'),
        });
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toMatchObject({ didWrite: true });
        expect((await readPersisted()).pending).toEqual([
          { localId: 'invited-route' },
        ]);
      },
      { authentication: 'real' },
    );
  });
});
