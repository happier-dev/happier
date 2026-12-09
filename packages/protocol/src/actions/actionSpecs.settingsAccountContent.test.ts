import { describe, expect, it } from 'vitest';

import { doesExternalActionConsumeRequesterAccountContentV1 } from './actionSpecs.js';

describe('settings reads carry the requester Account content', () => {
  const demands = (actionId: string, input: unknown) =>
    doesExternalActionConsumeRequesterAccountContentV1({
      actionId,
      input,
      target: { kind: 'machine', machineId: 'admitted-machine' },
    });

  it("opens the requester's own Account settings and approval profiles for Account policy and settings reads", () => {
    expect(demands('actions.policy.get', { profiles: true })).toBe(true);
    expect(
      demands('actions.policy.get', {
        actionId: 'deployments.deploy',
        audience: 'agent',
      }),
    ).toBe(true);
    expect(
      demands('settings.get', { anchor: 'appearance.atmospherePlanetDigits' }),
    ).toBe(true);
    expect(
      demands('settings.get', {
        anchor: 'machines.terminal.host',
        key: 'machine-a',
      }),
    ).toBe(true);
  });

  it('demands nothing for Session consent rows, Home-scoped settings, client-owned settings or writes', () => {
    expect(
      demands('actions.policy.get', { session: { sessionId: 'session-a' } }),
    ).toBe(false);
    expect(demands('settings.get', { anchor: 'not.a.setting' })).toBe(false);
    expect(
      demands('actions.policy.set', {
        actionId: 'deployments.deploy',
        audience: 'agent',
        mode: 'allowed',
      }),
    ).toBe(false);
    expect(
      demands('settings.set', {
        anchor: 'appearance.atmospherePlanetDigits',
        value: true,
      }),
    ).toBe(false);
  });
});
