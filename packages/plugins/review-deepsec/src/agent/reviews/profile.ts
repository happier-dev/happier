import { DEEPSEC_REVIEW_MODES, DEEPSEC_THINKING_LEVELS } from './command.js';
import { DEEPSEC_REVIEW_PROFILE_ID, DEEPSEC_SECURITY_AUDIT_PROFILE_ID } from './profileMode.js';

export const DEEPSEC_AGENT_CLIS = ['claude', 'codex', 'both'] as const;

const DEEPSEC_THINKING_LEVEL_OPTIONS = [
  { value: 'minimal', label: { key: 'bundledPlugins.reviewDeepsec.text.minimal', fallback: 'minimal' } },
  { value: 'low', label: { key: 'bundledPlugins.reviewDeepsec.text.low', fallback: 'low' } },
  { value: 'medium', label: { key: 'bundledPlugins.reviewDeepsec.text.medium', fallback: 'medium' } },
  { value: 'high', label: { key: 'bundledPlugins.reviewDeepsec.text.high', fallback: 'high' } },
  { value: 'xhigh', label: { key: 'bundledPlugins.reviewDeepsec.text.xhigh', fallback: 'xhigh' } },
];

const deepSecCostConsentText = {
  title: { key: 'bundledPlugins.reviewDeepsec.text.acceptCharges', fallback: 'Accept DeepSec charges' },
  description: { key: 'bundledPlugins.reviewDeepsec.text.chargeAcknowledgement', fallback: 'Every DeepSec review uses paid model access. Accept the charges for this start only; never saved as a preference.' },
};

export type DeepSecReviewProfileKind = 'review' | 'repository_security_audit';
export function createDeepSecReviewExecutionProfile(kind: DeepSecReviewProfileKind) {
  const repositoryAudit = kind === 'repository_security_audit';
  const reviewScopes = repositoryAudit ? ['repository'] : ['worktree', 'paths'];
  return {
    id: repositoryAudit ? 'repository-security-audit' : 'review',
    intent: 'review' as const,
    title: repositoryAudit ? { key: 'bundledPlugins.reviewDeepsec.text.deepsecRepositorySecurityAudit', fallback: 'DeepSec repository security audit' } : { key: 'bundledPlugins.reviewDeepsec.text.deepsecReview', fallback: 'DeepSec review' },
    description: repositoryAudit
      ? { key: 'bundledPlugins.reviewDeepsec.text.runARepositoryWideDeepsecSecurityAudit', fallback: 'Run a repository-wide DeepSec security audit.' }
      : { key: 'bundledPlugins.reviewDeepsec.text.reviewTheCurrentChangeWithDeepsec', fallback: 'Review the current change with DeepSec.' },
    promptAsset: repositoryAudit ? 'repository-security-audit-prompt' : 'review-prompt',
    defaults: {
      retention: 'ephemeral' as const,
      runClass: 'bounded' as const,
      io: 'streaming' as const,
    },
    compatibleAgents: ['deepsec'],
    metadata: { reviewScopes, reviewDefaultScopes: reviewScopes, reviewCostConsentOption: 'confirmedCostWarning', reviewCostConsentText: deepSecCostConsentText, savedReviewImport: true },
    optionsInputHints: { fields: [
      { path: 'concurrency', title: { key: 'bundledPlugins.reviewDeepsec.text.parallelBatches', fallback: 'Parallel batches' }, widget: 'integer' as const },
      ...(repositoryAudit ? [{
        path: 'limit',
        title: { key: 'deepSec.options.limit.title', fallback: 'First N files' },
        description: { key: 'deepSec.options.limit.description', fallback: 'Review at most this many files from the scan.' },
        unsetLabel: { key: 'deepSec.options.limit.unset', fallback: 'All files' },
        widget: 'integer' as const,
      }] : []),
      ...(repositoryAudit ? [{ path: 'folder', title: { key: 'bundledPlugins.reviewDeepsec.text.folder', fallback: 'Folder' }, widget: 'text' as const }] : []),
      {
        path: 'thinkingLevel', title: { key: 'bundledPlugins.shared.reasoningEffort', fallback: 'Reasoning effort' }, widget: 'select' as const,
        options: DEEPSEC_THINKING_LEVEL_OPTIONS,
      },
    ] },
    optionsSchema: {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: {
        concurrency: { type: 'integer' as const, minimum: 1, title: 'Parallel batches' },
        ...(repositoryAudit ? {
          folder: { type: 'string' as const, minLength: 1, title: 'Folder' },
          limit: { type: 'integer' as const, minimum: 1, title: 'First N files', description: 'Review at most this many files from the scan. Leave blank to review all files.' },
        } : {}),
        mode: { type: 'string' as const, enum: [...DEEPSEC_REVIEW_MODES], title: 'Review scope' },
        profileId: { type: 'string' as const, enum: [DEEPSEC_REVIEW_PROFILE_ID, DEEPSEC_SECURITY_AUDIT_PROFILE_ID] },
        thinkingLevel: { type: 'string' as const, enum: [...DEEPSEC_THINKING_LEVELS], title: 'Reasoning effort' },
        confirmedCostWarning: { type: 'boolean' as const, title: deepSecCostConsentText.title.fallback, description: deepSecCostConsentText.description.fallback },
        preferredExecutablePath: { type: 'string' as const, title: 'Executable path' },
        executablePath: { type: 'string' as const },
      },
    },
  };
}
