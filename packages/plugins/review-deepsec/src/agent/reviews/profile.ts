import { DEEPSEC_REVIEW_MODES, DEEPSEC_THINKING_LEVELS } from './command.js';
import { DEEPSEC_REVIEW_PROFILE_ID, DEEPSEC_SECURITY_AUDIT_PROFILE_ID } from './profileMode.js';

export const DEEPSEC_AGENT_CLIS = ['claude', 'codex', 'both'] as const;

const DEEPSEC_CHANGE_MODE_LABELS = {
  current_diff: 'Current changes',
  staged: 'Staged changes',
  working_tree: 'Working tree',
} as const;

const DEEPSEC_CHANGE_MODE_OPTIONS = DEEPSEC_REVIEW_MODES
  .filter(mode => mode !== 'repository_security_audit' && mode !== 'selected_files')
  .map(value => ({ value, label: DEEPSEC_CHANGE_MODE_LABELS[value] }));

export type DeepSecReviewProfileKind = 'review' | 'repository_security_audit';
export function createDeepSecReviewExecutionProfile(kind: DeepSecReviewProfileKind) {
  const repositoryAudit = kind === 'repository_security_audit';
  const reviewScopes = repositoryAudit ? ['repository'] : ['worktree', 'paths'];
  return {
    id: repositoryAudit ? 'repository-security-audit' : 'review',
    intent: 'review' as const,
    title: repositoryAudit ? 'DeepSec repository security audit' : 'DeepSec review',
    description: repositoryAudit
      ? 'Run a repository-wide DeepSec security audit.'
      : 'Review the current change with DeepSec.',
    promptAsset: repositoryAudit ? 'repository-security-audit-prompt' : 'review-prompt',
    defaults: {
      retention: 'ephemeral' as const,
      runClass: 'bounded' as const,
      io: 'streaming' as const,
    },
    compatibleAgents: ['deepsec'],
    metadata: { reviewScopes, reviewDefaultScopes: reviewScopes, reviewCostConsentOption: 'confirmedCostWarning', reviewInstructionsInput: 'unsupported', savedReviewImport: true },
    optionsInputHints: { fields: [
      ...(!repositoryAudit ? [{
        path: 'mode', title: 'Review scope', widget: 'select' as const,
        options: DEEPSEC_CHANGE_MODE_OPTIONS,
      }] : []),
      {
        path: 'thinkingLevel', title: 'Reasoning effort', widget: 'select' as const,
        options: DEEPSEC_THINKING_LEVELS.map(value => ({ value, label: value })),
      },
    ] },
    optionsSchema: {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: {
        mode: { type: 'string' as const, enum: [...DEEPSEC_REVIEW_MODES], title: 'Review scope' },
        profileId: { type: 'string' as const, enum: [DEEPSEC_REVIEW_PROFILE_ID, DEEPSEC_SECURITY_AUDIT_PROFILE_ID] },
        thinkingLevel: { type: 'string' as const, enum: [...DEEPSEC_THINKING_LEVELS], title: 'Reasoning effort' },
        confirmedCostWarning: { type: 'boolean' as const, title: 'Accept DeepSec charges', description: 'Every DeepSec review uses paid model access. Accept the charges for this start only; never saved as a preference.' },
        preferredExecutablePath: { type: 'string' as const, title: 'Executable path' },
        executablePath: { type: 'string' as const },
      },
    },
  };
}
