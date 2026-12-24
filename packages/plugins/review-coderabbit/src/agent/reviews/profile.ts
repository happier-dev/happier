export const CODERABBIT_REVIEW_SCOPES: readonly ('worktree' | 'paths')[] = ['worktree'];

const CODE_RABBIT_SEVERITY_GATE = ['critical', 'major', 'minor', 'trivial', 'info'] as const;

const CODE_RABBIT_SEVERITY_GATE_OPTIONS = [
  { value: 'critical', label: { key: 'bundledPlugins.reviewCoderabbit.text.critical', fallback: 'critical' } },
  { value: 'major', label: { key: 'bundledPlugins.reviewCoderabbit.text.major', fallback: 'major' } },
  { value: 'minor', label: { key: 'bundledPlugins.reviewCoderabbit.text.minor', fallback: 'minor' } },
  { value: 'trivial', label: { key: 'bundledPlugins.reviewCoderabbit.text.trivial', fallback: 'trivial' } },
  { value: 'info', label: { key: 'bundledPlugins.reviewCoderabbit.text.info', fallback: 'info' } },
];

export function createCodeRabbitReviewExecutionProfile() {
  return {
    id: 'review',
    intent: 'review' as const,
    title: { key: 'bundledPlugins.reviewCoderabbit.text.coderabbitReview', fallback: 'CodeRabbit review' },
    description: { key: 'bundledPlugins.reviewCoderabbit.text.reviewTheCurrentChangeWithCoderabbit', fallback: 'Review the current change with CodeRabbit.' },
    promptAsset: 'review-prompt',
    defaults: { retention: 'ephemeral' as const, runClass: 'bounded' as const, io: 'streaming' as const },
    compatibleAgents: ['coderabbit'],
    optionsSchema: {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: {
        configFiles: { type: 'array' as const, title: 'Instruction files', items: { type: 'string' as const } },
        gate: { type: 'string' as const, title: 'Severity gate', description: 'Request a fresh review and report findings at or above this severity as a blocked gate.', enum: [...CODE_RABBIT_SEVERITY_GATE] },
      },
    },
    optionsInputHints: { fields: [
      { path: 'configFiles', title: { key: 'bundledPlugins.reviewCoderabbit.text.instructionFiles', fallback: 'Instruction files' }, widget: 'text_list' as const, listSeparator: 'newline' as const },
      { path: 'gate', title: { key: 'bundledPlugins.reviewCoderabbit.text.severityGate', fallback: 'Severity gate' }, widget: 'select' as const,
        options: CODE_RABBIT_SEVERITY_GATE_OPTIONS },
    ] },
    metadata: { reviewScopes: CODERABBIT_REVIEW_SCOPES, reviewInstructionsInput: 'unsupported' },
  };
}
