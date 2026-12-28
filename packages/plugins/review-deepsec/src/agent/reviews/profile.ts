import { DEEPSEC_OPENAI_ACCESS_PROGRAMS, DEEPSEC_REVIEW_MODES, DEEPSEC_THINKING_LEVELS } from './command.js';
import { DEEPSEC_COUNT_ACTION } from './countAction.js';
import { DEEPSEC_REVIEW_PROFILE_ID, DEEPSEC_SECURITY_AUDIT_PROFILE_ID } from './profileMode.js';

export const DEEPSEC_DEFAULT_CONCURRENCY = 5;

const DEEPSEC_THINKING_LEVEL_OPTIONS = [
  { value: 'minimal', label: { key: 'bundledPlugins.reviewDeepsec.text.minimal', fallback: 'minimal' } },
  { value: 'low', label: { key: 'bundledPlugins.reviewDeepsec.text.low', fallback: 'low' } },
  { value: 'medium', label: { key: 'bundledPlugins.reviewDeepsec.text.medium', fallback: 'medium' } },
  { value: 'high', label: { key: 'bundledPlugins.reviewDeepsec.text.high', fallback: 'high' } },
  { value: 'xhigh', label: { key: 'bundledPlugins.reviewDeepsec.text.xhigh', fallback: 'xhigh' } },
];

const DEEPSEC_OPENAI_ACCESS_OPTIONS = [
  { value: 'standard', label: { key: 'deepSec.options.openAiAccess.standard', fallback: 'Standard' } },
  { value: 'daybreak_blue', label: { key: 'deepSec.options.openAiAccess.daybreakBlue', fallback: 'Daybreak Blue' } },
  { value: 'daybreak_red', label: { key: 'deepSec.options.openAiAccess.daybreakRed', fallback: 'Daybreak Red' } },
];

const openAiAccessText = {
  title: { key: 'deepSec.options.openAiAccess.title', fallback: 'OpenAI security access' },
  description: { key: 'deepSec.options.openAiAccess.description', fallback: 'Choose a program only if OpenAI has enrolled your ChatGPT account in it. It does not work with an API key.' },
};

const deepSecCostConsentText = {
  title: { key: 'bundledPlugins.reviewDeepsec.text.acceptCharges', fallback: 'Accept DeepSec charges' },
  description: { key: 'bundledPlugins.reviewDeepsec.text.chargeAcknowledgement', fallback: 'Every DeepSec review uses paid model access. Accept the charges for this start only; never saved as a preference.' },
};

const changedOnlyText = {
  title: { key: 'deepSec.options.changedOnly.title', fallback: 'Only files changed since the last audit' },
  description: { key: 'deepSec.options.changedOnly.description', fallback: 'Reuse completed files from the last audit with this runner and model. DeepSec still reviews new files and files it could not finish.' },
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
    ...(repositoryAudit ? {
      actions: [{ kind: 'contributionAction' as const, action: DEEPSEC_COUNT_ACTION }],
      estimateAction: DEEPSEC_COUNT_ACTION,
    } : {}),
    defaults: {
      retention: 'ephemeral' as const,
      runClass: 'bounded' as const,
      io: 'streaming' as const,
    },
    compatibleAgents: ['deepsec'],
    metadata: { reviewScopes, reviewDefaultScopes: reviewScopes, reviewCostConsentOption: 'confirmedCostWarning', reviewCostConsentText: deepSecCostConsentText, savedReviewImport: true },
    optionsInputHints: { fields: [
      {
        path: 'concurrency',
        title: { key: 'bundledPlugins.reviewDeepsec.text.parallelBatches', fallback: 'Parallel batches' },
        description: { key: 'deepSec.options.concurrency.description', fallback: 'Set how many batches DeepSec can investigate at once.' },
        unsetLabel: { key: 'deepSec.options.concurrency.unset', fallback: `${DEEPSEC_DEFAULT_CONCURRENCY} batches` },
        widget: 'integer' as const,
      },
      ...(repositoryAudit ? [{
        path: 'limit',
        title: { key: 'deepSec.options.limit.title', fallback: 'First N files' },
        description: { key: 'deepSec.options.limit.description', fallback: 'Review at most this many files from the scan.' },
        unsetLabel: { key: 'deepSec.options.limit.unset', fallback: 'All files' },
        widget: 'integer' as const,
      }, { path: 'changedOnly', ...changedOnlyText, widget: 'boolean' as const }] : []),
      ...(repositoryAudit ? [{
        path: 'folder',
        title: { key: 'bundledPlugins.reviewDeepsec.text.folder', fallback: 'Folder' },
        unsetLabel: { key: 'deepSec.options.folder.unset', fallback: 'Whole repository' },
        widget: 'text' as const,
      }] : []),
      {
        path: 'thinkingLevel', title: { key: 'bundledPlugins.shared.reasoningEffort', fallback: 'Reasoning effort' }, widget: 'select' as const,
        description: { key: 'deepSec.options.thinkingLevel.description', fallback: 'Set how much reasoning the model uses during the review.' },
        unsetLabel: { key: 'deepSec.options.thinkingLevel.unset', fallback: 'xhigh (DeepSec default)' },
        options: DEEPSEC_THINKING_LEVEL_OPTIONS,
      },
      {
        path: 'openAiAccess', ...openAiAccessText, widget: 'select' as const,
        unsetLabel: { key: 'deepSec.options.openAiAccess.unset', fallback: 'Codex default' },
        visibleWhen: { op: 'eq' as const, path: 'reviewRunnerAgent', value: 'happier.agent.codex/codex' },
        options: DEEPSEC_OPENAI_ACCESS_OPTIONS,
      },
    ] },
    optionsSchema: {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: {
        concurrency: { type: 'integer' as const, minimum: 1, title: 'Parallel batches', description: `Set how many batches DeepSec can investigate at once. Leave blank for ${DEEPSEC_DEFAULT_CONCURRENCY}.` },
        ...(repositoryAudit ? {
          changedOnly: { type: 'boolean' as const, default: false, title: changedOnlyText.title.fallback, description: changedOnlyText.description.fallback },
          folder: { type: 'string' as const, minLength: 1, title: 'Folder' },
          limit: { type: 'integer' as const, minimum: 1, title: 'First N files', description: 'Review at most this many files from the scan. Leave blank to review all files.' },
        } : {}),
        mode: { type: 'string' as const, enum: DEEPSEC_REVIEW_MODES.filter(mode =>
          (mode === 'repository_security_audit') === repositoryAudit), title: 'Review scope' },
        profileId: { type: 'string' as const, enum: [repositoryAudit ? DEEPSEC_SECURITY_AUDIT_PROFILE_ID : DEEPSEC_REVIEW_PROFILE_ID] },
        thinkingLevel: { type: 'string' as const, enum: [...DEEPSEC_THINKING_LEVELS], title: 'Reasoning effort', description: 'Set how much reasoning the model uses. Leave blank for DeepSec’s default, xhigh in 2.3.16.' },
        openAiAccess: { type: 'string' as const, enum: [...DEEPSEC_OPENAI_ACCESS_PROGRAMS], title: openAiAccessText.title.fallback, description: openAiAccessText.description.fallback },
        confirmedCostWarning: { type: 'boolean' as const, title: deepSecCostConsentText.title.fallback, description: deepSecCostConsentText.description.fallback },
        preferredExecutablePath: { type: 'string' as const, title: 'Executable path' },
        executablePath: { type: 'string' as const },
      },
    },
  };
}
