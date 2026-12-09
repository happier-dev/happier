import type { AgentTerminalPromptSubmitVerificationPolicyV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { isClaudeCollapsedPasteComposer, readClaudeImageMarkerPrefix } from './pastedTextMarker.js';
import { isClaudeUnifiedComposerTextMatch } from './promptIdentity.js';
import { parseClaudeScreenState } from './screenState.js';
import { classifyClaudeOwnComposerDraft } from './ownComposerDraftClassification.js';

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function isPromptInComposer(params: Readonly<{ promptText: string; screenText: string; beforeSubmit?: boolean }>): boolean {
  const promptText = normalizeNewlines(params.promptText);
  const screen = parseClaudeScreenState(params.screenText);
  const composerContent = screen.composerContent;
  // During this authorized paste, Claude may expose fewer than 256 characters
  // in a small viewport (observed with 2.1.280). Historical draft ownership
  // keeps its stronger threshold; submission must not depend on window size.
  const matches = (composerText: string) => isClaudeCollapsedPasteComposer(composerText)
    || isClaudeUnifiedComposerTextMatch({
      promptText,
      composerText,
      allowShortVisibleWindow: true,
    });
  if (composerContent !== null && matches(composerContent)) return true;
  if (promptText.startsWith('!')
    && screen.shellComposerContent !== null
    && matches(screen.shellComposerContent)) return true;
  if (params.beforeSubmit && classifyClaudeOwnComposerDraft({
    screen, rawText: params.screenText, ownComposerTexts: { matches },
  }) === 'foreign') throw new Error('Claude composer changed before prompt submission');
  return false;
}

export function createClaudePromptSubmitVerificationPolicy() {
  const imageStaging: NonNullable<AgentTerminalPromptSubmitVerificationPolicyV1['imageStaging']> = {
    formatPaths: (paths) => paths.map(path => `"${path}"`).join(' '),
    readComposer({ imageCount, promptText, screenText }) {
      const screen = parseClaudeScreenState(screenText);
      const composer = screen.composerContent ?? '';
      const { count, text } = readClaudeImageMarkerPrefix(composer);
      const match = count === imageCount && (promptText.trim().length === 0
        ? !text.trim()
        : isClaudeCollapsedPasteComposer(text) || isClaudeUnifiedComposerTextMatch({
          promptText, composerText: text, allowShortVisibleWindow: true,
        }));
      const classification = classifyClaudeOwnComposerDraft({
        screen,
        rawText: screenText,
        ownComposerTexts: { matches: () => match },
      });
      if (classification === 'empty') return 'empty';
      if (classification === 'own' && match) return 'matches';
      if (classification !== 'foreign' && (classification !== 'capture_style_unavailable' || count === 0)) return 'pending';
      if (count < imageCount && !text.trim()) return 'pending';
      return 'foreign';
    },
  };
  return {
    imageStaging,
    shouldVerifyAfterSubmit(promptText: string) {
      return normalizeNewlines(promptText).trim().length > 0;
    },
    verifyBeforeSubmitStaging: (params: Readonly<{ promptText: string; screenText: string }>) => isPromptInComposer({ ...params, beforeSubmit: true }),
    verifyAfterSubmit: isPromptInComposer,
  };
}
