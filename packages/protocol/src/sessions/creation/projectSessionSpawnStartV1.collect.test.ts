import { describe, expect, it } from 'vitest';

import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { prepareSessionSpawnStartV1 } from './projectSessionSpawnStartV1.js';

const target = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const routing = { target, key: buildBackendTargetKeyV2(target) };
const request = { agentTarget: target, directory: { kind: 'path', path: '/project' } } as const;

describe('the receiving Session’s start choice', () => {
  it('decides a person’s Session without a lead and uses the Bot’s authored choice for the Bot', () => {
    const facts = {
      routingFor: () => routing,
      managed: { memberDefaults: { settings: { sessionMessageCollect: { afterMinutes: null } } } },
    };
    const personal = prepareSessionSpawnStartV1(request, facts);
    expect(personal.ok && personal.complete()).toMatchObject({
      ok: true, sessionMessageCollect: { status: 'available', source: 'member', value: { afterMinutes: null } },
    });
    const bot = prepareSessionSpawnStartV1(request, { ...facts, nearerSettings: [
      { source: 'bot', settings: { sessionMessageCollect: { afterMinutes: 5 } } },
    ] });
    expect(bot.ok && bot.complete()).toMatchObject({
      ok: true, sessionMessageCollect: { status: 'available', source: 'bot', value: { afterMinutes: 5 } },
    });
  });
});
