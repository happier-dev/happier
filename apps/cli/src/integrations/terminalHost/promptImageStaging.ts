import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { prepareTerminalPromptTextForInjection } from '@happier-dev/agents/runtime/terminal/promptTextSafety';
import type { TerminalControlPort, TerminalHostHandle, TerminalInputInjectionResult, TerminalPromptInput } from '@happier-dev/agents';
import { encodeTerminalPasteInput } from '@happier-dev/protocol/terminal/inputEncoding';

import { extensionForSessionMediaMimeType, normalizeSessionMediaMimeType } from '@/session/media/mime';
import { logger } from '@/ui/logger';

import { createTerminalHostDeadline, remainingTerminalHostDeadlineMs } from './deadline';
import {
  resolveTerminalPromptSubmissionFailure,
  runTerminalPromptSubmission,
  type TerminalPromptSubmitCommandResult,
  type TerminalPromptSubmitVerificationPolicy,
} from './promptSubmitVerification';

/** Reuses the host's raw pane transport and the same submit owner as text prompts. */
export async function submitTerminalPromptImages(params: Readonly<{
  input: TerminalPromptInput;
  handle: TerminalHostHandle;
  port: TerminalControlPort;
  codec: TerminalPromptSubmitVerificationPolicy['imageStaging'];
  now?: () => number;
}>): Promise<TerminalInputInjectionResult> {
  const { input, port, codec, handle, now = Date.now } = params;
  const target = { hostKind: handle.kind, hostSessionName: handle.sessionName, ...(handle.paneId ? { paneId: handle.paneId } : {}) };
  const beforeWriteFailure = (reason: 'unsupported' | 'write_failed'): TerminalInputInjectionResult => ({
    status: 'failed', reason, phase: 'before_write', duplicateRisk: 'none',
    recoverable: false, observedAt: now(), ...target,
  });
  if (!codec) return beforeWriteFailure('unsupported');
  const deadline = createTerminalHostDeadline(input.scheduling.timeoutMs);
  const readComposer = async (imageCount: number, promptText: string) => {
    const result = await port.captureScreen();
    return result.status === 'captured'
      ? codec.readComposer({ imageCount, promptText, screenText: result.capture.styledText ?? result.capture.text })
      : null;
  };
  const readStaged = async (imageCount: number, promptText: string) => {
    const state = await readComposer(imageCount, promptText);
    if (state === 'foreign' || state === null) throw new Error('Terminal draft custody changed while staging images');
    return state === 'matches';
  };
  const mapSend = (result: Awaited<ReturnType<TerminalControlPort['sendRawSequence']>>): TerminalPromptSubmitCommandResult => {
    if (result.status === 'sent') return 'success';
    return result.status === 'failed' && result.reason === 'timeout' ? 'timeout' : 'failed';
  };
  const effect: { phase: 'before_write' | 'after_write_before_enter' | 'after_enter_unknown' } = { phase: 'before_write' };
  const paste = async (text: string) => {
    effect.phase = 'after_write_before_enter';
    return mapSend(await port.sendRawSequence(encodeTerminalPasteInput(text, true)));
  };
  const images = input.images ?? [];
  let directory: string | undefined;
  // File names come from the host, with the canonical media extension. User filenames
  // and paths never enter the terminal. The batch is prepared before any pane write.
  try {
    directory = await mkdtemp(join(tmpdir(), 'happier-prompt-images-'));
    const paths: string[] = [];
    for (const [index, image] of images.entries()) {
      input.signal?.throwIfAborted();
      const mimeType = normalizeSessionMediaMimeType(image.mimeType);
      if (!mimeType) return beforeWriteFailure('unsupported');
      const path = join(directory, `${index}${extensionForSessionMediaMimeType(mimeType)}`);
      await writeFile(path, image.base64, { encoding: 'base64', mode: 0o600 });
      paths.push(path);
    }
    const imagePaste = prepareTerminalPromptTextForInjection(codec.formatPaths(paths));
    if (!imagePaste.ok || imagePaste.multiline) return beforeWriteFailure('write_failed');
    if (await readComposer(0, '') !== 'empty') {
      return { status: 'deferred', reason: 'user_typing', recoverable: true, observedAt: now(), ...target };
    }
    const submission = await runTerminalPromptSubmission({
      promptText: input.text,
      imageStaging: {
        pasteImages: () => paste(imagePaste.text),
        verifyImages: () => readStaged(images.length, ''),
        ...(input.text ? { pasteText: () => paste(input.text) } : {}),
      },
      verifyStagedBeforeSubmit: ({ promptText }) => readStaged(images.length, promptText),
      verifyAfterSubmit: async ({ promptText }) => {
        const state = await readComposer(images.length, promptText);
        if (state === null) throw new Error('Terminal image submission capture unavailable');
        return state === 'matches' || state === 'pending';
      },
      submitEnter: async () => {
        effect.phase = 'after_enter_unknown';
        return mapSend(await port.sendSpecialKey('Enter'));
      },
      signal: input.signal,
      resolveDeliveryState: input.resolveDeliveryState,
      remainingTimeoutMs: () => remainingTerminalHostDeadlineMs(deadline),
    });
    if (!submission.success) return {
      status: 'failed', ...resolveTerminalPromptSubmissionFailure(submission), observedAt: now(), ...target,
    };
    return { status: 'injected', injectedAt: now(), bytesWritten: Buffer.byteLength(input.text), ...target };
  } catch {
    if (effect.phase === 'before_write') return beforeWriteFailure('write_failed');
    return { status: 'failed', reason: 'verification_failed', phase: effect.phase,
      duplicateRisk: 'possible', recoverable: false, observedAt: now(), ...target };
  } finally {
    if (directory) {
      await rm(directory, { recursive: true, force: true }).catch(() => {
        logger.infoFile('[terminal-host] Failed to remove private prompt images');
      });
    }
  }
}
