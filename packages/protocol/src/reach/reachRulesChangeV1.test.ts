import { describe, expect, it } from 'vitest';
import { applyReachRulesChangeV1 } from './reachRulesChangeV1.js';
import { resolveReachV1 } from './resolveReachV1.js';
import type { ReachRuleV1 } from './reachRuleV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';

describe('applyReachRulesChangeV1', () => {
  const existing: ReachRuleV1 = { id: 'original', target: { t: 'allMachines' }, enabled: true, createdAt: 1, updatedAt: 2 };
  it('preserves identities and timestamps on unchanged rules, stamps only changes, and inherits by removal', () => {
    const ctx = { nowMs: 10, newId: () => 'new' };
    expect(applyReachRulesChangeV1([existing], { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] }, ctx)).toEqual([existing]);
    const changed = applyReachRulesChangeV1([existing], { kind: 'write', write: { place: { t: 'allMachines' }, state: 'off' } }, ctx);
    expect(changed).toEqual([{ ...existing, enabled: false, updatedAt: 10 }]);
    expect(applyReachRulesChangeV1(changed, { kind: 'write', write: { place: { t: 'allMachines' }, state: 'inherit' } }, ctx)).toEqual([]);
    expect(applyReachRulesChangeV1([existing], { kind: 'write', write: { place: { t: 'machine', machineId: 'm' }, agentId: 'gemini', state: 'off' } }, ctx)).toEqual([existing, { id: 'new', target: { t: 'machine', machineId: 'm' }, agentId: 'gemini', enabled: false, createdAt: 10, updatedAt: 10 }]);
    expect(StrictJsonValueSchema.safeParse(applyReachRulesChangeV1([], { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } }, ctx)).success).toBe(true);
  });
  it('edits stored bundled Agent aliases as one rule without affecting another plugin', () => {
    const qualified = { ...existing, agentId: 'happier.agent.pi/pi' };
    const previous = { ...existing, id: 'later', agentId: 'pi', updatedAt: 3 };
    const otherPlugin = { ...existing, id: 'other', agentId: 'example.agent.other/pi' };
    const changed = applyReachRulesChangeV1([qualified, previous, otherPlugin], {
      kind: 'write', write: { place: existing.target, agentId: 'happier.agent.pi/pi', state: 'off' },
    }, { nowMs: 10, newId: () => 'new' });
    expect(changed).toEqual(expect.arrayContaining([
      otherPlugin, { ...previous, enabled: false, updatedAt: 10 },
    ]));
    expect(changed).toHaveLength(2);
    const context = { machineId: 'm', machinePlatform: null, directory: null, projectKey: null };
    expect(resolveReachV1(changed, { ...context, agentId: 'happier.agent.pi/pi' }))
      .toMatchObject({ enabled: false, decidedBy: { ruleId: 'later' } });
    expect(resolveReachV1(changed, { ...context, agentId: otherPlugin.agentId }))
      .toMatchObject({ enabled: true, decidedBy: { ruleId: 'other' } });
  });

  it('uses the same bundled Agent identity for a newly authored rule and a retained qualified rule', () => {
    const qualified = { ...existing, agentId: 'happier.agent.pi/pi', enabled: false };
    const context = { machineId: 'm', machinePlatform: null, directory: null, projectKey: null, agentId: 'pi' };
    expect(resolveReachV1([qualified], context)).toMatchObject({ enabled: false, decidedBy: { ruleId: 'original' } });
    expect(applyReachRulesChangeV1([], {
      kind: 'write', write: { place: existing.target, agentId: qualified.agentId, state: 'off' },
    }, { nowMs: 10, newId: () => 'new' })).toEqual([{
      id: 'new', target: existing.target, agentId: 'pi', enabled: false, createdAt: 10, updatedAt: 10,
    }]);
  });

  it('normalizes predecessor duplicate places using their winning rule', () => {
    const duplicates = [existing, { ...existing, id: 'newer', enabled: false, updatedAt: 3 }];
    expect(applyReachRulesChangeV1(duplicates, { kind: 'write', write: { place: { t: 'machine', machineId: 'm' }, state: 'on' } }, { nowMs: 10, newId: () => 'new' })).toEqual([duplicates[1], { id: 'new', target: { t: 'machine', machineId: 'm' }, enabled: true, createdAt: 10, updatedAt: 10 }]);
  });
});
