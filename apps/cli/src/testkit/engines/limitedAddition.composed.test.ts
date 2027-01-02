import { randomUUID } from 'node:crypto';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';

import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { auth } from '../../../../server/sources/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';

import { withCopilotEngine } from './acp';
import { openSession } from './host';
import { withPiEngine } from './pi';

const firstInput = 'Explain the change';
const nextInput = 'Add a test';

it.each([
  { agent: 'pi', withEngine: withPiEngine, textOnly: false },
  { agent: 'pi', withEngine: withPiEngine, textOnly: true },
  { agent: 'copilot', withEngine: withCopilotEngine, textOnly: false },
  { agent: 'copilot', withEngine: withCopilotEngine, textOnly: true },
] as const)('runs an addition from a token with its own settings once, in its own turn, after a $agent answer in another mode (text only: $textOnly)', ({ agent, withEngine, textOnly }) =>
  withEngine(async engine => {
    const { vendor } = engine;
    const home = await createProtectedFirstInputHomeHarness();
    try {
      const stored = await home.createSession(firstInput, { enqueueViaAccountHttp: true, metadata: {
        path: engine.cwd, flavor: agent, permissionMode: 'yolo', permissionModeUpdatedAt: 1,
      } });
      try {
        const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null, undefined, undefined, stored, 'yolo');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
          await session.choosePermission('read-only');
          // The choice reaches the Agent a moment later; an addition before its answer waits for every Agent.
          await session.updateConfiguration({ permissionMode: 'read-only' });
          const token = await auth.createApiToken({
            accountId: stored.accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(stored.accountId, 'Addition'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['read-only'] }),
          });
          await stored.enqueueApiTokenInput(nextInput, token.token, { v: 1, kind: 'steer_if_active' }, textOnly);
          const waits = async () => (await stored.readPending()).some(row =>
            row.deliveryState === null && row.deliveryBlockedReason === 'conditional_steer_unavailable');
          await vi.waitFor(async () => expect(vendor.steers.length > 0 || await waits()).toBe(true), { timeout: 5_000 });
          expect(vendor.steers).toEqual([]);

          await vendor.say('The change is explained');
          await vendor.finishTurn();
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
            expect.stringContaining(firstInput), expect.stringContaining(nextInput),
          ]), { timeout: 10_000 });
          if (agent === 'pi') expect(vendor.prompts.map(prompt => prompt.readOnlyWorkspace)).toEqual([false, true]);
          await vendor.say('The test is added');
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            expect(await stored.readPending()).toEqual([]);
            const projection = await stored.client.readSessionTurnsProjection();
            expect(projection?.turns.map(turn => turn.status)).toEqual(['completed', 'completed']);
          }, { timeout: 5_000 });
          expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 2, steers: [], stops: 0 });
        } finally {
          await session.dispose();
        }
      } finally {
        await stored.close();
      }
    } finally {
      await home.close();
    }
  }), 45_000);
