import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { withKimiPlanEngine } from './acp';
import { createRunParentSession, openSession, startRun } from './host';

it.each([
  { label: 'default Session approval', answer: 'approved', nativeMode: 'default' },
  { label: 'default Session denial', answer: 'denied', nativeMode: 'default' },
  { label: 'explicit approval with Session set to auto-approve', answer: 'approved', nativeMode: 'default', currentMode: 'yolo' },
  { label: 'default Session whose runtime ends before an answer', nativeMode: 'default', runtimeEnds: true },
  { label: 'read-only Session', nativeMode: 'default', currentMode: 'read-only' },
  { label: 'Session in Plan', nativeMode: 'plan' },
  { label: 'Session with an independently limited input', nativeMode: 'default', limitedInput: true },
  { label: 'reopened Session with an earlier independently limited input', answer: 'approved', nativeMode: 'default', limitedInput: true, reopen: true },
  { label: 'Session with a cancelled turn', nativeMode: 'default', cancel: true },
  { label: 'retained Run', nativeMode: 'default', run: true },
] as const)('handles Kimi’s unattributed late Bash request in $label', async (testCase) => {
  await withKimiPlanEngine(async engine => {
    const { vendor, cwd } = engine;
    const prompt = 'Start the helper';
    const marker = join(cwd, 'made.txt');
    const session = 'run' in testCase
      ? null
      : await openSession({ ...engine, acpSessionModeId: testCase.nativeMode, nativePendingPresentOwner: true }, null);
    let conversation = session ?? await startRun(engine, prompt, { attached: createRunParentSession(engine) });
    try {
      if (session) await session.send(prompt, 'limitedInput' in testCase ? 'read-only' : undefined);
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      let native = vendor.captureAcpPrompt();
      const sessionId = native.sessionId;
      // Kimi puts both the background launch and the later Bash request on its root ACP Session.
      const toolCallId = '0:toolu_dtfe21l4vx';
      native.notify('session/update', { sessionUpdate: 'tool_call', toolCallId, title: 'Agent', kind: 'other', status: 'pending' });
      native.notify('session/update', {
        sessionUpdate: 'tool_call_update', toolCallId, title: 'Launching background coder agent: Look it up',
        kind: 'other', status: 'in_progress',
        rawInput: { description: 'Look it up', prompt: 'CHILDTASK say the word', run_in_background: true },
      });
      if ('cancel' in testCase) {
        await conversation.stop();
        expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
        // Kimi may stop the ACP process on cancellation. Observe the same native Session on the next prompt.
        await session!.send('Continue the conversation.');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
        native = vendor.captureAcpPrompt();
        expect(native.sessionId).toBe(sessionId);
      }
      await vendor.say('The helper is still working.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      if ('currentMode' in testCase) {
        await session!.choosePermission(testCase.currentMode);
        expect(session!.readMetadata()).toMatchObject({ permissionMode: testCase.currentMode });
      }
      if ('reopen' in testCase) {
        conversation = await session!.reopen('Continue');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
        native = vendor.captureAcpPrompt();
        expect(native.sessionId).toBe(sessionId);
        await vendor.say('The previous helper is still working.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      }

      const command = 'echo made > made.txt';
      const text = (value: string) => ({ type: 'content', content: { type: 'text', text: value } });
      let replied = false;
      const permission = native.requestPermission({
        sessionId,
        options: [
          { optionId: 'approve_once', name: 'Approve once', kind: 'allow_once' },
          { optionId: 'approve_always', name: 'Approve for this session', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
        toolCall: {
          toolCallId: '0:toolu_a32x06vl12', title: 'Bash',
          content: [text(command), text(`Working directory\n${cwd}`), text(`Requesting approval to Running: ${command}`)],
        },
      }).then(async reply => {
        const outcome = (reply as { outcome: { outcome: string; optionId?: string } }).outcome;
        if (outcome.optionId === 'approve_once' || outcome.optionId === 'approve_always') await writeFile(marker, 'made\n');
        return outcome;
      });
      void permission.then(() => { replied = true; }, () => { replied = true; });

      await vi.waitFor(() => expect(replied || conversation.openAsks > 0).toBe(true));
      if ('runtimeEnds' in testCase) {
        expect(conversation.openAsks).toBe(1);
        native.exitProgram();
        await vi.waitFor(() => expect(conversation.openAsks).toBe(0));
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        return;
      }
      if ('answer' in testCase) {
        expect(conversation.openAsks).toBe(1);
        await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        await conversation.answer(testCase.answer);
        expect(conversation.asked).toBe(1);
        expect(await permission).toEqual({ outcome: 'selected', optionId: testCase.answer === 'approved' ? 'approve_once' : 'reject' });
      } else {
        expect(conversation.asked).toBe(0);
        const outcome = await permission;
        expect(outcome).toBeOneOf([{ outcome: 'cancelled' }, { outcome: 'selected', optionId: 'reject' }]);
      }
      if ('answer' in testCase && testCase.answer === 'approved') await expect(readFile(marker, 'utf8')).resolves.toBe('made\n');
      else await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await conversation.dispose();
    }
  });
});
