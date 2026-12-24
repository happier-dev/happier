import { ROBOREV_EXPLICIT_RUNNER_REFUSAL, ROBOREV_PANEL_OPTION_HINT } from './access.js';

const ROBOREV_REVIEW_TYPES = ['exhaustive', 'security', 'design', 'lookahead', 'test-value'] as const;

const ROBOREV_REVIEW_TYPE_OPTIONS = [
  { value: 'exhaustive', label: { key: 'bundledPlugins.reviewPanels.text.exhaustive', fallback: 'exhaustive' } },
  { value: 'security', label: { key: 'bundledPlugins.reviewPanels.text.security', fallback: 'security' } },
  { value: 'design', label: { key: 'bundledPlugins.reviewPanels.text.design', fallback: 'design' } },
  { value: 'lookahead', label: { key: 'bundledPlugins.reviewPanels.text.lookahead', fallback: 'lookahead' } },
  { value: 'test-value', label: { key: 'bundledPlugins.reviewPanels.text.testValue', fallback: 'test-value' } },
];

export function createRoborevReviewExecutionProfile() {
  return {
    id: 'review', intent: 'review' as const, title: 'roborev',
    description: { key: 'bundledPlugins.reviewPanels.text.runASingleReviewerOrARepository', fallback: 'Run a single reviewer or a repository-configured native panel.' },
    promptAsset: 'review-prompt', compatibleAgents: ['roborev'],
    defaults: { retention: 'ephemeral' as const, runClass: 'bounded' as const, io: 'streaming' as const },
    optionsSchema: {
      type: 'object' as const, additionalProperties: false as const,
      properties: {
        panel: { type: 'string' as const, title: 'Panel', description: 'Panel name from repository configuration. Use none for one reviewer.' },
        reviewType: { type: 'string' as const, title: 'Review type', enum: [...ROBOREV_REVIEW_TYPES] },
        agent: { type: 'string' as const, title: 'Native agent', description: 'Executable Agent configured on this Machine, such as codex or claude-code.' },
        reasoning: { type: 'string' as const, title: 'Reasoning effort', enum: ['fast', 'standard', 'thorough', 'maximum', 'low', 'medium', 'high', 'xhigh', 'max'] },
      },
    },
    optionsInputHints: { fields: [
      ROBOREV_PANEL_OPTION_HINT,
      { path: 'reviewType', title: { key: 'bundledPlugins.reviewPanels.text.reviewType', fallback: 'Review type' }, widget: 'select' as const,
        options: ROBOREV_REVIEW_TYPE_OPTIONS },
    ] },
    metadata: { reviewScopes: ['worktree'], savedReviewImport: true, explicitReviewRunnerRefusal: ROBOREV_EXPLICIT_RUNNER_REFUSAL },
  };
}

/** Values have already crossed the shared profile options admission boundary. */
export type RoborevReviewOptions = Readonly<{ panel?: string; reviewType?: string; agent?: string; reasoning?: string }>;
