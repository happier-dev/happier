import { AGENT_IDS, getAgentCore } from '@happier-dev/agents';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const readId = (name: string) => name.replaceAll(/[ -]/gu, '').toLowerCase();

it('runs the engine scenarios for every Agent that holds a conversation, and for no other', () => {
  const tested = readdirSync(import.meta.dirname).filter(file => file.endsWith('.composed.test.ts'))
    .flatMap(file => [...readFileSync(`${import.meta.dirname}/${file}`, 'utf8').matchAll(/^describeEngine\('([^']+)'/gmu)].map(([, name]) => name!))
    // The unified terminal is a separate Session route for the same Claude Agent.
    .filter(name => name !== 'Claude unified terminal')
    .map(readId);
  // Review tools answer once and have no conversation to come back to.
  const holdsConversation = AGENT_IDS.filter(id => getAgentCore(id).resume.vendorResume !== 'unsupported');
  expect(tested.sort()).toEqual(holdsConversation.map(readId).sort());
});
