import type {
  SystemTaskJsonValue,
} from '@happier-dev/protocol';

import { type InteractiveSystemTaskKind, buildPromptEventData } from './interactiveTaskKinds.js';
import { SystemTaskExecutionError, type SystemTaskExecutionRunner } from './runSystemTask.js';

export function createExecutionRunnerFromKind(
  kind: InteractiveSystemTaskKind,
): SystemTaskExecutionRunner {
  return async function* runKind(params, context) {
    // Let the interactive owner settle cancellation while emitting events live.
    return await kind.run({
      taskId: context.taskId,
      params: params as SystemTaskJsonValue,
      signal: context.signal,
      emit: context.emit,
      async prompt(prompt) {
        context.emit({
          type: 'prompt',
          ...(prompt.stepId ? { stepId: prompt.stepId } : {}),
          message: prompt.message,
          data: buildPromptEventData(prompt),
        }, prompt);
        if (context.readPromptAnswer) return await context.readPromptAnswer(prompt);
        throw new SystemTaskExecutionError('prompt_required', prompt.message);
      },
    });
  };
}
