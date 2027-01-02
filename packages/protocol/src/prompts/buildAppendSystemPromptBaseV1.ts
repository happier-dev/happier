import { isSessionHappierToolsEnabled } from '../reach/sessionCapabilityMetadataV1.js';
import { resolveCodingPromptBehaviorV1 } from './codingPromptBehaviorV1.js';
import { buildMemoryRecallGuidanceBlockV1 } from './memoryRecallGuidanceV1.js';
import { buildPromptPlanV1, renderPromptPlanV1, type PromptPlanV1 } from './promptPlanV1.js';
import { buildHappierBaseSystemPromptV1, HAPPIER_HOW_TO_TAKE_ON_WORK_V1, HAPPIER_WORKING_WITH_HELPERS_V1, type HappierSessionTaskGuidanceV1 } from './systemPromptBaseV1.js';

export function buildCodingSessionPromptPlanBaseV1(args: Readonly<{
  settings: Record<string, unknown> | null | undefined;
  base?: string;
  happierToolsAvailable?: boolean;
  memoryRecallGuidanceEnabled?: boolean;
  sessionTitleToolAvailable?: boolean;
  sessionCompactionToolAvailable?: boolean;
  sessionCompactionToolName?: string;
  sessionTaskGuidance?: HappierSessionTaskGuidanceV1;
  nativeQuestionTool?: 'AskUserQuestion';
  sessionMetadata?: unknown;
  sessionTitled?: boolean;
  createdAsBot?: boolean;
}>): PromptPlanV1 {
  const settings = args.settings && typeof args.settings === 'object' && !Array.isArray(args.settings)
    ? args.settings
    : null;
  const base = typeof args.base === 'string'
    ? args.base
    : buildHappierBaseSystemPromptV1({
        settings,
        sessionTitleToolAvailable: args.sessionTitleToolAvailable,
        sessionCompactionToolAvailable: args.sessionCompactionToolAvailable,
        sessionCompactionToolName: args.sessionCompactionToolName,
        sessionTaskGuidance: args.sessionTaskGuidance,
        nativeQuestionTool: args.nativeQuestionTool,
        sessionMetadata: args.sessionMetadata,
        ...(args.sessionTitled === undefined ? {} : { sessionTitled: args.sessionTitled }),
        createdAsBot: args.createdAsBot,
      });

  const baseText = base.trim();
  const blocks = [{
    id: 'coding.base',
    scope: 'session' as const,
    text: baseText,
  }];

  const happierToolsEnabled = isSessionHappierToolsEnabled(args.sessionMetadata);
  if (baseText && happierToolsEnabled && args.happierToolsAvailable !== false) {
    blocks.push({ id: 'coding.how_to_take_on_work', scope: 'session', text: HAPPIER_HOW_TO_TAKE_ON_WORK_V1 });
    if (resolveCodingPromptBehaviorV1(settings).workingWithHelpersGuidance) {
      blocks.push({ id: 'coding.working_with_helpers', scope: 'session', text: HAPPIER_WORKING_WITH_HELPERS_V1 });
    }
  }

  if (happierToolsEnabled && args.memoryRecallGuidanceEnabled === true) {
    blocks.push({
      id: 'coding.memory_recall',
      scope: 'session' as const,
      text: buildMemoryRecallGuidanceBlockV1('generic'),
    });
  }

  return buildPromptPlanV1({ modality: 'coding', blocks });
}

export function buildAppendSystemPromptBaseV1(args: Readonly<{
  settings: Record<string, unknown> | null | undefined;
  base?: string;
  memoryRecallGuidanceEnabled?: boolean;
  sessionTitleToolAvailable?: boolean;
  sessionCompactionToolAvailable?: boolean;
  sessionCompactionToolName?: string;
  sessionMetadata?: unknown;
  createdAsBot?: boolean;
}>): string {
  return renderPromptPlanV1(buildCodingSessionPromptPlanBaseV1(args));
}
