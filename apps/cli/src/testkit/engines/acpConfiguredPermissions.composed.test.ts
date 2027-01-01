import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { withCustomAcpEngine } from './acp';
import { openSession } from './host';

it.each([false, true])('applies permission changes during a configured ACP session with resume set to %s', supportsLoadSession =>
  withCustomAcpEngine(async engine => {
    const { configuredAcp, cwd, vendor } = engine;
    if (!configuredAcp) throw new Error('Expected a saved Agent definition');
    const session = await openSession({
      ...engine,
      configuredAcp: { ...configuredAcp, capabilities: { ...configuredAcp.capabilities, supportsLoadSession } },
    }, 'First edit', undefined, undefined, undefined, 'yolo');
    const edit = async (name: string) => {
      const path = join(cwd, name);
      const answer = await vendor.askForFileEdit({ path, oldText: '', newText: 'Sample\n' });
      if (answer === 'allowed') await writeFile(path, 'Sample\n');
      return answer;
    };
    const waitForPrompt = async (count: number) => {
      await vi.waitFor(() => {
        expect(session.readOutcomes().find(outcome => outcome.status === 'failed')).toBeUndefined();
        expect(vendor.prompts).toHaveLength(count);
      });
    };
    const finish = async () => {
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await waitForPrompt(1);
      expect(await Promise.race([
        edit('first.txt'),
        vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
      ])).toBe('allowed');
      await finish();

      const firstConversation = vendor.prompts[0]!.conversation;
      await session.choosePermission('read-only');
      await session.send('Second edit', 'read-only');
      await waitForPrompt(2);
      expect(vendor.openRequests).toEqual(['initialize', 'session/new']);
      expect(vendor.prompts[1]!.conversation).toBe(firstConversation);
      expect(await edit('second.txt')).toBe('refused');
      await finish();
      expect((await readdir(cwd)).filter(name => /^(first|second|third)\.txt$/.test(name))).toEqual(['first.txt']);

      await session.choosePermission('default');
      await session.send('Third edit', 'default');
      await waitForPrompt(3);
      expect(vendor.openRequests).toEqual(['initialize', 'session/new']);
      expect(vendor.prompts[2]!.conversation).toBe(firstConversation);
      const requested = edit('third.txt');
      expect(await Promise.race([
        requested,
        vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
      ])).toBe('asked');
      await session.answer('denied');
      expect(await requested).toBe('refused');
      await finish();
    } finally {
      await session.dispose();
    }
  }));

it.each([
  { setting: 'Session', mode: 'read-only', label: 'Read only', supportsLoadSession: false },
  { setting: 'Session', mode: 'read-only', label: 'Read only', supportsLoadSession: true },
  { setting: 'message', mode: 'read-only', label: 'Read only', supportsLoadSession: false },
  { setting: 'message', mode: 'read-only', label: 'Read only', supportsLoadSession: true },
  { setting: 'message', mode: 'plan', label: 'Plan', supportsLoadSession: false },
] as const)('uses $label for a $setting after a lasting choice with resume set to $supportsLoadSession',
  ({ setting, mode, supportsLoadSession }) => withCustomAcpEngine(async engine => {
    const { configuredAcp, cwd, vendor } = engine;
    if (!configuredAcp) throw new Error('Expected a saved Agent definition');
    const session = await openSession({
      ...engine,
      configuredAcp: { ...configuredAcp, capabilities: { ...configuredAcp.capabilities, supportsLoadSession } },
    }, 'First edit');
    const first = join(cwd, 'first.txt');
    const second = join(cwd, 'second.txt');
    const finish = async () => {
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const { sessionId, requestPermission } = vendor.captureAcpPrompt();
      const offered = requestPermission({
        sessionId,
        toolCall: { toolCallId: 'first-edit', title: 'Edit', kind: 'edit', locations: [{ path: first }],
          content: [{ type: 'diff', path: first, oldText: '', newText: 'Sample\n' }] },
        options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      await session.answer('approved_for_session');
      // The fixture vendor keeps this choice in its process and can edit again without asking.
      expect(await offered).toMatchObject({ outcome: { outcome: 'selected', optionId: 'always' } });
      await writeFile(first, 'Sample\n');
      await finish();

      if (setting === 'Session') await session.choosePermission(mode);
      await session.send('Second edit', mode);
      const refusal = 'This Agent can’t work in this permission mode. Choose another mode or another Agent.';
      await vi.waitFor(() => {
        if (vendor.prompts.length === 2) return;
        expect(session.shown()).toContain(refusal);
      });
      if (vendor.prompts.length === 2) {
        const keptChoice = vendor.openRequests.filter(method => method === 'initialize').length === 1;
        if (keptChoice) {
          await writeFile(second, 'Sample\n');
        } else {
          const answer = await vendor.askForFileEdit({ path: second, oldText: '', newText: 'Sample\n' });
          if (answer === 'allowed') await writeFile(second, 'Sample\n');
          expect(answer).toBe('refused');
        }
        await finish();
      }

      expect((await readdir(cwd)).filter(name => name === 'first.txt' || name === 'second.txt')).toEqual(['first.txt']);
      if (supportsLoadSession) {
        expect(vendor.openRequests).toEqual(['initialize', 'session/new', 'initialize', 'session/load']);
        expect(vendor.prompts[1]?.conversation).toBe(sessionId);
      } else {
        expect(session.shown()).toContain(refusal);
        expect(vendor.openRequests).toEqual(['initialize', 'session/new']);
        expect(vendor.prompts).toHaveLength(1);
        if (setting === 'Session') await session.choosePermission('default');
        await session.send('Continue', 'default');
        await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Continue'));
        expect(vendor.prompts[1]?.conversation).toBe(sessionId);
        await finish();
      }
    } finally {
      await session.dispose();
    }
  }));
