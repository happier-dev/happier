import { describe, expect, it } from 'vitest';

import { scrolledCjkPromptText, scrolledCjkScreenText } from './__fixtures__/scrolledCjkComposer.js';

import { createClaudePromptSubmitVerificationPolicy } from './promptSubmitVerification.js';

describe('scrolled composer submission', () => {
  it('recognizes a scrolled CJK prompt across soft wraps and refuses an edited draft', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const staged = { promptText: scrolledCjkPromptText, screenText: scrolledCjkScreenText };
    const edited = { ...staged, screenText: staged.screenText.replace('滚动的时候还', '滚动的时候也') };

    expect(policy.verifyBeforeSubmitStaging(staged)).toBe(true);
    expect(policy.verifyAfterSubmit(staged)).toBe(true);
    expect(() => policy.verifyBeforeSubmitStaging(edited)).toThrow();
    expect(policy.verifyAfterSubmit(edited)).toBe(false);
  });
});

describe('Claude unified terminal prompt submit verification', () => {
  it('distinguishes an empty composer, owned image paste, and a foreign draft', () => {
    const policy = createClaudePromptSubmitVerificationPolicy().imageStaging;
    const capture = (draft: string) => ['────────────────────────', `❯ ${draft}`, '────────────────────────'].join('\n');
    expect(policy.readComposer({ screenText: capture(''), imageCount: 0, promptText: '' })).toBe('empty');
    expect(policy.readComposer({ screenText: capture('[Image #1][Image #2]'), imageCount: 2, promptText: '' })).toBe('matches');
    expect(policy.readComposer({ screenText: capture('[Image #1]'), imageCount: 2, promptText: '' })).toBe('pending');
    expect(policy.readComposer({ screenText: capture('[Image #1][Image #2]Identify the color'), imageCount: 2, promptText: 'Identify the color' })).toBe('matches');
    expect(policy.readComposer({ screenText: capture('[Image #1][Image #2]a different draft'), imageCount: 2, promptText: 'Identify the color' })).toBe('foreign');
    expect(policy.readComposer({ screenText: capture('[Image #1]'), imageCount: 0, promptText: '' })).toBe('foreign');
  });

  it.each([
    ['1.1.5 は配布済み', '────────────────────', '────────────────────'],
    ['21.2 installed', '────────────────────', '────────────────────'],
    ['1. check the build\n2. review the output', '──── Build check ────', '────────────────────'],
    ['1. Review the output\n2. Compare the runs', '──── Review session ─', '──── ↓ 4 more ──────'],
  ])('stages a numbered draft and recognizes when it clears: %s', (promptText, topRule, bottomRule) => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const [first, ...rest] = promptText.split('\n');
    const draft = [`❯ ${first}`, ...rest.map((line) => `  ${line}`)];
    const staged = ['❯ earlier prompt', '', topRule, ...draft, bottomRule].join('\n');
    const cleared = [...draft, '', topRule, '❯', bottomRule].join('\n');

    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: staged })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText: staged })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText: cleared })).toBe(false);
  });

  it.each([
    '─── ↑ 2 more ──────────── Review session ─',
    '─── Review session ──────────── ↑ 2 more ─',
  ])('stages an authorized scrolled draft in a labelled frame %s', (topRule) => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const promptText = 'Read all the notes.\n\nReview the output for unexpected changes.';
    const screenText = [
      '❯ An earlier submitted prompt',
      topRule,
      '  Review the output for',
      '  unexpected changes.',
      '─── ↓ 3 more ───',
    ].join('\n');

    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText: screenText + '\n❯' })).toBe(false);
    expect(() => policy.verifyBeforeSubmitStaging({
      promptText,
      screenText: screenText.replace('unexpected changes.', 'unexpected charges.'),
    })).toThrow();
    expect(policy.verifyBeforeSubmitStaging({
      promptText,
      screenText: screenText.replace(topRule, '─── Build status ↑ 2 more jobs ───'),
    })).toBe(false);
  });

  it('does not stage input on a numbered chooser immediately below a divider', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();

    expect(policy.verifyBeforeSubmitStaging({
      promptText: '1. Yes, reset it\n2. No, go back',
      screenText: ['Reset cache?', '────────────────────', '❯ 1. Yes, reset it', '  2. No, go back'].join('\n'),
    })).toBe(false);
  });

  it('hands back a positively foreign composer while ambiguous redraws keep waiting', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const promptText = 'authorized prompt';
    const screenText = '❯ A changed user draft\n  with a separate paragraph';
    expect(() => policy.verifyBeforeSubmitStaging({ promptText, screenText })).toThrow();
    expect(policy.verifyAfterSubmit({ promptText, screenText })).toBe(false);
    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: '❯ Try editing a file' })).toBe(false);
    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: '❯ [Pasted text #1' })).toBe(false);
  });

  it('treats a matching collapsed paste marker as a still-pending multiline prompt after Enter', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = Array.from({ length: 41 }, (_, index) => `line ${index}`).join('\n');

    expect(policy.shouldVerifyAfterSubmit(prompt)).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        'previous output',
        '❯ [Pasted text #1 +40 lines]',
        '────────────────────────',
        '⏵⏵ auto mode on',
      ].join('\n'),
    })).toBe(true);
    expect(policy.verifyBeforeSubmitStaging?.({
      promptText: prompt,
      screenText: '❯ [Pasted text #1 +40 lines]',
    })).toBe(true);
  });

  it('recognizes a native attachment paste as staged while protecting other drafts', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const promptText = Array.from({ length: 15 }, (_, index) => `Prompt line ${index + 1}`).join('\n');
    const images = '[Image #10][Image #11]';
    const markers = `${images}[Pasted text #12 +8 lines]`;
    const screen = (composer: string) => [
      '─'.repeat(80),
      `❯\u00a0${composer}`,
      '─'.repeat(80),
      '  ⏵⏵ bypass permissions on',
    ].join('\n');

    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: screen(markers) })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText: screen(markers) })).toBe(true);
    for (const otherDraft of [images, `${markers} unrelated draft`, '[Image #x][Pasted text #12 +8 lines]']) {
      expect(policy.verifyAfterSubmit({ promptText, screenText: screen(otherDraft) })).toBe(false);
    }
  });

  it('uses the canonical composer marker despite new footer content and presentation-only line counts', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = [
      'The provider may collapse this prompt independently of logical newline count.',
      'Claude line wrapping and paste rendering are presentation details.',
    ].join('\n');
    const capturedScreen = [
      'previous assistant output',
      '────────────────────────────────────────────────────────────────────────────────',
      '❯\u00a0[Pasted text #1 +7 lines]',
      '────────────────────────────────────────────────────────────────────────────────',
      '                                                                     /rc active',
      '  ⏵⏵ auto mode on (shift+tab to cycle)',
    ].join('\n');

    expect(policy.verifyBeforeSubmitStaging?.({
      promptText: prompt,
      screenText: capturedScreen,
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: capturedScreen,
    })).toBe(true);
  });

  it('verifies every non-empty single-line prompt after submit', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();

    expect(policy.shouldVerifyAfterSubmit('single line prompt')).toBe(true);
    expect(policy.shouldVerifyAfterSubmit('   ')).toBe(false);
  });

  it('detects a single-line prompt that remains exactly in the composer after submit', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = 'continue';

    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        'Please run /login · API Error: 401 Invalid authentication credentials',
        '❯ continue',
        '⏵⏵ auto mode on',
      ].join('\n'),
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        '❯ continue',
        'Claude acted on the submitted prompt.',
        '│ > │',
      ].join('\n'),
    })).toBe(false);
  });

  it('detects a single-line prompt that remains visually wrapped in the composer after submit', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = [
      'can you please give me a complete report as an assistant message of everything you analysed, all the reports,',
      'all the issues, improvements, suggestions, and your recommendations',
    ].join(' ');

    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        '─'.repeat(120),
        '❯ can you please give me a complete report as an assistant message of everything you analysed, all the reports,',
        '  all the issues, improvements, suggestions, and your recommendations',
        '─'.repeat(120),
      ].join('\n'),
    })).toBe(true);
  });

  it('recognizes a staged URL wrapped inside the token', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = `Check https://example.invalid/?q=${'a'.repeat(90)}`;

    expect(policy.verifyBeforeSubmitStaging?.({
      promptText: prompt,
      screenText: [
        `❯ Check https://example.invalid/?q=${'a'.repeat(50)}`,
        `  ${'a'.repeat(40)}`,
      ].join('\n'),
    })).toBe(true);
  });

  it('verifies a direct-rendered prompt with an intentional blank paragraph before submit', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = [
      'great, awesome! great work',
      '',
      'but seems like a lot of texts are still not translated?',
      'http://localhost:5173/zh-Hant',
    ].join('\n');

    expect(policy.verifyBeforeSubmitStaging({
      promptText: prompt,
      screenText: [
        '────────────────────────────────────────────────',
        '❯ great, awesome! great work',
        '',
        '  but seems like a lot of texts are still not translated?',
        '  http://localhost:5173/zh-Hant',
        '────────────────────────────────────────────────',
        '  ⏵⏵ auto mode on (shift+tab to cycle)',
      ].join('\n'),
    })).toBe(true);
  });

  it('recognizes the short matching tail exposed by a small terminal viewport', () => {
    // Claude Code 2.1.280, real tmux at 40x15: only the last three composer rows are visible.
    const promptText = `${'Review the message delivery implementation. '.repeat(10)}

Explain whether the message arrived, and report any remaining issue.`;
    const screenText = [
      '─'.repeat(40),
      '❯ Explain whether the message',
      '  arrived, and report any remaining',
      '  issue.',
      '─'.repeat(40),
      '  ⏸ plan mode on',
    ].join('\n');
    const policy = createClaudePromptSubmitVerificationPolicy();

    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText })).toBe(true);
    expect(() => policy.verifyBeforeSubmitStaging({
      promptText,
      screenText: screenText.replace('remaining', 'unrelated'),
    })).toThrow();
  });

  it('accepts a sufficiently long canonical visible composer window before and after submit', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const words = Array.from({ length: 90 }, (_, index) => `incident-word-${index}`);
    const prompt = words.join(' ');
    const visiblePrefixWords = words.slice(0, 24);
    const visibleSuffixWords = words.slice(-24);

    expect(visiblePrefixWords.join(' ').length).toBeGreaterThanOrEqual(256);
    expect(visibleSuffixWords.join(' ').length).toBeGreaterThanOrEqual(256);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        '─'.repeat(120),
        `❯ ${visiblePrefixWords.slice(0, 8).join(' ')}`,
        `  ${visiblePrefixWords.slice(8, 16).join(' ')}`,
        `  ${visiblePrefixWords.slice(16).join(' ')}`,
        '─'.repeat(120),
      ].join('\n'),
    })).toBe(true);
    expect(policy.verifyBeforeSubmitStaging?.({
      promptText: prompt,
      screenText: [
        '─'.repeat(120),
        `❯ ${visibleSuffixWords.slice(0, 8).join(' ')}`,
        `  ${visibleSuffixWords.slice(8, 16).join(' ')}`,
        `  ${visibleSuffixWords.slice(16).join(' ')}`,
        '─'.repeat(120),
      ].join('\n'),
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        '─'.repeat(120),
        `❯ ${visibleSuffixWords.slice(0, 8).join(' ')}`,
        `  ${visibleSuffixWords.slice(8, 16).join(' ')}`,
        `  ${visibleSuffixWords.slice(16).join(' ')}`,
        '─'.repeat(120),
      ].join('\n'),
    })).toBe(true);
    expect(policy.verifyBeforeSubmitStaging?.({
      promptText: prompt,
      screenText: `❯ ${prompt}`,
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: `❯ ${visibleSuffixWords.slice(-8).join(' ')}`,
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: `❯ ${'unrelated visible composer text '.repeat(12)}`,
    })).toBe(false);
  });

  it('recognizes Claude\'s count-free collapsed paste marker only in the current composer', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const prompt = `QA only: ${'single-line-pasted-content '.repeat(70)}`;

    expect(policy.verifyBeforeSubmitStaging({
      promptText: prompt,
      screenText: '❯ [Pasted text #1]',
    })).toBe(true);
    expect(policy.verifyAfterSubmit({
      promptText: prompt,
      screenText: [
        'previous assistant output',
        '❯ [Pasted text #1]',
        '',
        '│ > │',
      ].join('\n'),
    })).toBe(false);
  });

  it('verifies chunked native paste markers without accepting a mixed user draft or historical paste', () => {
    const policy = createClaudePromptSubmitVerificationPolicy();
    const promptText = 'large escaped prompt '.repeat(100_000);
    // Claude Code 2.1.287 renders separate Herdr IPC pastes as adjacent blocks.
    const markers = '[Pasted text #1][Pasted text #2][Pasted text #3 +7 lines]';
    expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: `❯ ${markers}` })).toBe(true);
    expect(policy.verifyAfterSubmit({ promptText, screenText: `❯ ${markers}` })).toBe(true);
    for (const composer of [`user draft ${markers}`, `${markers} user draft`, '[Pasted text #1][not a paste marker]']) {
      expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: `❯ ${composer}` })).toBe(false);
    }
    expect(policy.verifyAfterSubmit({
      promptText, screenText: `❯ ${markers}\n\n│ > │`,
    })).toBe(false);
  });
});

  describe('bash mode (prompt starting with "!")', () => {
    const RULE = '────────────────────────────────────────────────';
    const FOOTER = '  ! for shell mode';
    const bashScreen = (promptLine: string) => ['', RULE, promptLine, RULE, FOOTER].join('\n');
    const normalEmptyScreen = ['', RULE, '❯ ', RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');

    it('sees the prompt staged on the bash-mode prompt line, and still pending until the command ran', () => {
      const policy = createClaudePromptSubmitVerificationPolicy();
      const promptText = '! echo hi';

      expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: bashScreen('!  echo hi') })).toBe(true);
      expect(policy.verifyAfterSubmit({ promptText, screenText: bashScreen('!  echo hi') })).toBe(true);
      expect(policy.verifyAfterSubmit({ promptText, screenText: normalEmptyScreen })).toBe(false);
    });

    it('does not take other text on the bash-mode prompt line for the authorized prompt', () => {
      const policy = createClaudePromptSubmitVerificationPolicy();
      const promptText = '! echo hi';

      expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: bashScreen('!  ls') })).toBe(false);
      expect(policy.verifyBeforeSubmitStaging({ promptText, screenText: bashScreen('! Try "fix typecheck errors"') })).toBe(false);
    });

    it('does not read the footer hint as the staged prompt', () => {
      const policy = createClaudePromptSubmitVerificationPolicy();

      expect(policy.verifyBeforeSubmitStaging({
        promptText: '! for shell mode',
        screenText: bashScreen('! Try "fix typecheck errors"'),
      })).toBe(false);
    });

    it('rejects historical shell input when the active composer contains a foreign draft', () => {
      const screenText = [
        bashScreen('! echo hi'),
        '❯ a different current user draft',
        '  with a second paragraph',
        RULE,
        '  ? for shortcuts',
      ].join('\n');
      expect(() => createClaudePromptSubmitVerificationPolicy().verifyBeforeSubmitStaging({
        promptText: '! echo hi', screenText,
      })).toThrow('Claude composer changed');
    });

    it('verifies the complete visible shell draft including wrapped continuation lines', () => {
      const policy = createClaudePromptSubmitVerificationPolicy();
      const screenText = [RULE, '! echo hi', '  && echo another-command', RULE, FOOTER].join('\n');
      expect(policy.verifyBeforeSubmitStaging({ promptText: '! echo hi', screenText })).toBe(false);
      expect(policy.verifyBeforeSubmitStaging({
        promptText: '! echo hi && echo another-command', screenText,
      })).toBe(true);
    });

    it('requires an authorized shell request before accepting shell input', () => {
      expect(createClaudePromptSubmitVerificationPolicy().verifyBeforeSubmitStaging({
        promptText: 'echo hi', screenText: bashScreen('! echo hi'),
      })).toBe(false);
    });

    it('does not submit historical shell input while a permission dialog owns the terminal', () => {
      const screenText = [bashScreen('! echo hi'), 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n');
      expect(createClaudePromptSubmitVerificationPolicy().verifyBeforeSubmitStaging({
        promptText: '! echo hi', screenText,
      })).toBe(false);
    });
  });
