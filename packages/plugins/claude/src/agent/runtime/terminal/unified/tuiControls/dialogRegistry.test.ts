import { describe, expect, it } from 'vitest';

import { parseClaudeScreenState } from '../screenState.js';
import {
  buildClaudeUnifiedDialogQuestion,
  buildClaudeUnifiedDialogTraceSummary,
  CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY,
  getClaudeUnifiedDialogIdentity,
  resolveClaudeUnifiedDialogBlockedReason,
  resolveClaudeUnifiedVisibleDialog,
} from './dialogRegistry.js';

const EFFORT_DIALOG = [
  '   Change effort level?',
  '   This conversation is cached for the current effort level. Switching to high means the full history gets',
  '   re-read on your next message.',
  '   ❯ 1. Yes, switch to high',
  '     2. No, go back',
].join('\n');

const EFFORT_DEFAULT_NUDGE_DIALOG = [
  '────────────────────────────────────────',
  ' Use Fable 5.1 at high effort by default?',
  '',
  '   high is the default effort for Fable 5.1 and is recommended for most',
  '   coding tasks; xhigh spends more tokens per task.',
  '',
  '   ❯ Keep xhigh',
  '     Switch Fable 5.1 to high effort',
  '',
].join('\n');

const SAFEGUARD_DIALOG = [
  'Session paused',
  "Fable 5's safeguards flagged this message.",
  '❯ 1. Switch to Opus 4.8',
  '  2. Edit prompt and retry with Fable 5',
].join('\n');

const UNKNOWN_DIALOG = [
  'This session is 18h 2m old and 560.4k tokens.',
  '',
  '❯ 1. Delete history',
  '  2. Continue anyway',
].join('\n');

const TRUST_FOLDER_DIALOG = [
  'Accessing workspace:',
  '/private/tmp/new-project',
  'Quick safety check: Is this a project you created or one you trust?',
  '❯ 1. Yes, I trust this folder',
  '  2. No, exit',
].join('\n');

const RESUME_DIALOG = [
  'This session is 18h 2m old and 560.4k tokens.',
  'To reduce startup time, Claude can resume from the saved summary or load the full session.',
  '',
  '❯ 1. Resume from summary',
  '  2. Resume full session',
].join('\n');

const CURRENT_USAGE_LIMIT_DIALOG = [
  "You've hit your session limit · resets 2:40am (Europe/Zurich)",
  'What do you want to do?',
  '> 1. Stop and wait for limit to reset',
  '  2. Switch to usage credits',
  '  3. Switch to Team plan',
].join('\n');

// Live Claude 2.1.170+ terminal capture can crop the trust question while retaining the exact
// numbered choices. Those choices still uniquely identify Claude's provider-owned trust gate.
const CROPPED_TRUST_FOLDER_DIALOG = [
  'execute files here.',
  'Security guide',
  '❯ 1. Yes, I trust this folder',
  '  2. No, exit',
].join('\n');

// Reconstructed from the 35-row native capture, including the Happier footer.
const VISIBLE_TRUST_FOLDER_ROWS = Array<string>(35).fill('');
VISIBLE_TRUST_FOLDER_ROWS[2] = ' Trust this folder';
VISIBLE_TRUST_FOLDER_ROWS[6] = ' Files may run code';
VISIBLE_TRUST_FOLDER_ROWS[8] = ' ❯ No, exit';
VISIBLE_TRUST_FOLDER_ROWS[9] = '   Yes, I trust this folder';
VISIBLE_TRUST_FOLDER_ROWS[11] = ' Enter to confirm · Esc to cancel';
VISIBLE_TRUST_FOLDER_ROWS[34] = ' happier claude';

describe('Claude unified recognized dialog registry', () => {
  it('presents the exact current provider-owned usage-limit choices', () => {
    const visible = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(CURRENT_USAGE_LIMIT_DIALOG));

    expect(visible).toMatchObject({
      kind: 'recognized',
      dialogId: 'usage_limit',
      options: [
        { choice: '1', label: 'Stop and wait for limit to reset', answer: { text: '1' } },
        { choice: '2', label: 'Switch to usage credits', answer: { text: '2' } },
        { choice: '3', label: 'Switch to Team plan', answer: { text: '3' } },
      ],
    });
  });

  it('registers every recognized screen-state detector key exactly once', () => {
    expect(CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY.map((entry) => entry.detectorStateKey)).toEqual([
      'switchModelDialogVisible',
      'usageLimitDialogVisible',
      'resumeChoiceDialogVisible',
      'safeguardPauseDialogVisible',
      'effortChangeDialogVisible',
      'trustFolderPromptVisible',
    ]);
    expect(new Set(CLAUDE_UNIFIED_RECOGNIZED_DIALOG_REGISTRY.map((entry) => entry.detectorStateKey)).size).toBe(6);
  });

  it('derives effort choices and answer recipes from parsed screen state without re-matching text', () => {
    const visible = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(EFFORT_DIALOG));

    expect(visible).toMatchObject({
      kind: 'recognized',
      dialogId: 'effort_change',
      owner: {
        kind: 'slash_controls',
        controlKeys: ['reasoningEffort', 'launchOption'],
      },
      options: [
        { choice: 'confirm', answer: { kind: 'literal', text: '1' } },
        { choice: 'cancel', answer: { kind: 'literal', text: '2' } },
      ],
    });
    expect(resolveClaudeUnifiedDialogBlockedReason(parseClaudeScreenState(EFFORT_DIALOG))).toBe('effort_change_dialog');
  });

  it('answers the footer-less startup effort nudge (2.1.274) through the same effort entry by selection', () => {
    const visible = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(EFFORT_DEFAULT_NUDGE_DIALOG));

    expect(visible).toMatchObject({
      kind: 'recognized',
      dialogId: 'effort_change',
      options: [
        { choice: 'confirm', label: 'Switch to high', answer: { kind: 'selection', targetLabel: 'Switch Fable 5.1 to high effort' } },
        { choice: 'cancel', label: 'Keep current effort', answer: { kind: 'selection', targetLabel: 'Keep xhigh' } },
      ],
    });
  });

  it('publishes the verified choice when the other effort action requires the terminal', () => {
    const screen = EFFORT_DEFAULT_NUDGE_DIALOG.replace('Switch Fable 5.1 to high effort', 'Use the new default');
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(screen))!;

    const input = buildClaudeUnifiedDialogQuestion(dialog).input;
    expect(input).toMatchObject({
      happierDialog: { kind: 'recognized', dialogId: 'effort_change', hasTerminalOnlyOptions: true },
    });
    expect(input).toMatchObject({ questions: [{ options: [{ choice: 'cancel' }] }] });
  });

  it('publishes a terminal-only notice when no effort choice can be verified', () => {
    const screen = EFFORT_DEFAULT_NUDGE_DIALOG.replace('Switch Fable 5.1 to high effort', 'Use the new default')
      .replace('Keep xhigh', 'Something else');
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(screen))!;

    expect(buildClaudeUnifiedDialogQuestion(dialog).input).toMatchObject({
      happierDialog: { kind: 'unrecognized', mode: 'notice', action: 'open_terminal' },
      questions: [{ options: [] }],
    });
  });

  it('uses the same registry entry for the safeguard chooser', () => {
    const visible = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(SAFEGUARD_DIALOG));

    expect(visible).toMatchObject({
      kind: 'recognized',
      dialogId: 'safeguard_pause',
      owner: null,
      options: [
        { choice: 'switch_model', label: 'Switch to Opus 4.8', answer: { text: '1' } },
        { choice: 'edit_prompt_and_retry', label: 'Edit prompt and retry with Fable 5', answer: { text: '2' } },
      ],
    });
  });

  it('turns an unrecognized confirmation into a typed terminal-only notice', () => {
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(UNKNOWN_DIALOG));
    expect(dialog).toMatchObject({
      kind: 'unrecognized',
      mode: 'generic',
      dialogId: 'unrecognized_confirmation',
      owner: null,
      context: ['This session is 18h 2m old and 560.4k tokens.'],
      options: [
        { choice: '1', label: 'Delete history', answer: { kind: 'literal', text: '1' } },
        { choice: '2', label: 'Continue anyway', answer: { kind: 'literal', text: '2' } },
      ],
    });
    expect(buildClaudeUnifiedDialogQuestion(dialog!).input).toMatchObject({
      happierDialog: { kind: 'unrecognized', mode: 'generic' },
      questions: [{
        question: 'This session is 18h 2m old and 560.4k tokens.',
        options: [{ label: 'Delete history' }, { label: 'Continue anyway' }],
      }],
    });
    expect(buildClaudeUnifiedDialogTraceSummary(dialog!)).toEqual({
      kind: 'unrecognized', id: 'unrecognized_confirmation', mode: 'generic', itemCount: 1, optionCount: 2,
    });
    expect(resolveClaudeUnifiedDialogBlockedReason(parseClaudeScreenState(UNKNOWN_DIALOG)))
      .toBe('unrecognized_confirmation_dialog');
  });

  it('turns a hidden-index unknown confirmation into label-targeted choices', () => {
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState([
      'Allow external CLAUDE.md file imports?',
      '',
      'External imports:',
      '/home/test/shared/AGENTS.md',
      '',
      '❯ No, disable external imports',
      '  Yes, allow external imports',
      '',
      'Enter to confirm · Esc to cancel',
    ].join('\n')));

    expect(dialog).toMatchObject({
      kind: 'unrecognized',
      mode: 'generic',
      options: [
        { choice: 'option_1', label: 'No, disable external imports', answer: { kind: 'selection', targetLabel: 'No, disable external imports' } },
        { choice: 'option_2', label: 'Yes, allow external imports', answer: { kind: 'selection', targetLabel: 'Yes, allow external imports' } },
      ],
    });
  });

  it('includes context and exact visible options in dialog identity', () => {
    const first = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(UNKNOWN_DIALOG));
    const changedContext = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(
      UNKNOWN_DIALOG.replace('560.4k tokens', '561.0k tokens'),
    ));
    const changedOption = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(
      UNKNOWN_DIALOG.replace('Continue anyway', 'Keep history'),
    ));

    expect(first).not.toBeNull();
    expect(getClaudeUnifiedDialogIdentity(first!)).not.toBe(getClaudeUnifiedDialogIdentity(changedContext!));
    expect(getClaudeUnifiedDialogIdentity(first!)).not.toBe(getClaudeUnifiedDialogIdentity(changedOption!));
  });

  it('falls back to terminal-only presentation when a numbered block is ambiguous', () => {
    const ambiguous = [UNKNOWN_DIALOG, '', '❯ 1. A second block', '  2. Must not type'].join('\n');
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(ambiguous));

    expect(dialog).toMatchObject({ kind: 'unrecognized', mode: 'notice', options: [] });
    expect(buildClaudeUnifiedDialogQuestion(dialog!).input).toMatchObject({
      happierDialog: { kind: 'unrecognized', mode: 'notice', action: 'open_terminal' },
      questions: [{ options: [] }],
    });
  });

  it('requires an explicit trust-or-exit decision for Claude pre-hook workspace trust', () => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(TRUST_FOLDER_DIALOG))).toMatchObject({
      kind: 'recognized',
      dialogId: 'trust_folder',
      owner: null,
      questionId: 'claudeUnifiedTerminalTrustFolder',
      requestReason: 'claude_unified_terminal_trust_folder',
      options: [
        { choice: 'trust_once', answer: { kind: 'literal', text: '1' } },
        {
          choice: 'always_trust_happier_workspaces',
          answer: { kind: 'literal', text: '1' },
          settingMutation: {
            settingId: 'claudeUnifiedTerminalWorkspaceTrust',
            value: 'always_trust_happier_workspaces',
          },
        },
        { choice: 'reject_once', answer: { kind: 'literal', text: '2' } },
        {
          choice: 'always_reject_happier_workspaces',
          answer: { kind: 'literal', text: '2' },
        },
      ],
    });
  });

  it('offers one-shot and remembered policies through the same resume dialog registry', () => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(RESUME_DIALOG))).toMatchObject({
      kind: 'recognized',
      dialogId: 'resume_choice',
      options: [
        { choice: 'resume_from_summary', answer: { text: '1' } },
        {
          choice: 'always_resume_from_summary',
          answer: { text: '1' },
          settingMutation: {
            settingId: 'claudeUnifiedTerminalResumeChoice',
            value: 'resume_from_summary',
          },
        },
        { choice: 'resume_full_session', answer: { text: '2' } },
        {
          choice: 'always_resume_full_session',
          answer: { text: '2' },
          settingMutation: {
            settingId: 'claudeUnifiedTerminalResumeChoice',
            value: 'resume_full_session',
          },
        },
      ],
    });
  });

  it('recognizes the visible workspace trust dialog while No is focused', () => {
    const state = parseClaudeScreenState(VISIBLE_TRUST_FOLDER_ROWS.join('\n'));

    expect(state.trustFolderPromptVisible).toBe(true);
    expect(state.unrecognizedConfirmationDialogVisible).toBe(false);
    expect(resolveClaudeUnifiedVisibleDialog(state)).toMatchObject({
      kind: 'recognized',
      dialogId: 'trust_folder',
      options: expect.arrayContaining([
        expect.objectContaining({
          choice: 'trust_once',
          answer: { kind: 'selection', targetLabel: 'Yes, I trust this folder' },
        }),
      ]),
    });
  });

  it('does not offer workspace trust when only the exit choice is captured', () => {
    const rows = [...VISIBLE_TRUST_FOLDER_ROWS];
    rows[9] = '';
    const state = parseClaudeScreenState(rows.join('\n'));

    expect(state.trustFolderPromptVisible).toBe(false);
    expect(resolveClaudeUnifiedVisibleDialog(state)?.dialogId).not.toBe('trust_folder');
  });

  it('recognizes the live cropped trust screen from its exact numbered choices', () => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(CROPPED_TRUST_FOLDER_DIALOG))).toMatchObject({
      kind: 'recognized',
      dialogId: 'trust_folder',
      options: [
        { choice: 'trust_once', answer: { text: '1' } },
        { choice: 'always_trust_happier_workspaces', answer: { text: '1' } },
        { choice: 'reject_once', answer: { text: '2' } },
        { choice: 'always_reject_happier_workspaces', answer: { text: '2' } },
      ],
    });
  });

  it.each(['', ' Security guide'])('requests terminal attention for a clipped workspace trust exit with preceding row %j', (precedingRow) => {
    // Claude Code 2.1.336, 90 columns by 5 or 6 rows. The trust choice above the footer is clipped.
    const state = parseClaudeScreenState([
      precedingRow,
      '',
      ' ❯ No, exit',
      '',
      ' Enter to confirm · Esc to cancel',
      '',
    ].join('\n'));

    expect(state.inputBoxInteractive).toBe(false);
    const dialog = resolveClaudeUnifiedVisibleDialog(state);
    expect(dialog).toMatchObject({ kind: 'unrecognized', mode: 'notice', options: [] });
    expect(buildClaudeUnifiedDialogQuestion(dialog!).input).toMatchObject({
      happierDialog: { action: 'open_terminal' },
    });
  });

  it.each([
    ' Enter to confirm · Esc to cancel',
    ' ❯ No, exit later\n\n Enter to confirm · Esc to cancel',
    ' ❯ No, exit\n\n Enter to confirm · Esc to disable',
    ' ❯ No, exit\n\n Enter to confirm · Esc to cancel\n─────────\n❯ \n─────────',
  ])('does not request exit confirmation attention for %j', (text) => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState(text))).toBeNull();
  });

  it('uses the labels on a cropped trust chooser with the exit option first', () => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState([
      '❯ 1. No, exit',
      '  2. Yes, I trust this folder',
    ].join('\n')))).toMatchObject({
      dialogId: 'trust_folder',
      options: [
        { choice: 'trust_once', answer: { kind: 'literal', text: '2' } },
        { choice: 'always_trust_happier_workspaces', answer: { kind: 'literal', text: '2' } },
        { choice: 'reject_once', answer: { kind: 'literal', text: '1' } },
        { choice: 'always_reject_happier_workspaces', answer: { kind: 'literal', text: '1' } },
      ],
    });
  });

  it('offers only the terminal when the trust selection is incomplete', () => {
    const dialog = resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState([
      'Quick safety check: Is this a project you created or one you trust?',
      '',
      '❯ No, exit',
    ].join('\n')));

    expect(dialog).toMatchObject({ kind: 'unrecognized', mode: 'notice', options: [] });
    expect(buildClaudeUnifiedDialogQuestion(dialog!).input).toMatchObject({
      happierDialog: { action: 'open_terminal' },
    });
  });

  it('offers the existing security notes acknowledgement for a plain continuation footer', () => {
    expect(resolveClaudeUnifiedVisibleDialog(parseClaudeScreenState([
      ' Security notes:',
      '',
      ' 1. Claude can make mistakes.',
      ' 2. Due to prompt injection risks, only use it with code you trust',
      '',
      ' Press Enter to continue',
    ].join('\n')))).toMatchObject({
      kind: 'unrecognized',
      mode: 'generic',
      options: [{ choice: 'continue', answer: { kind: 'key', key: 'Enter' } }],
    });
  });
});
