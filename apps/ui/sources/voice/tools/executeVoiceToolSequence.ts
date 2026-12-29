import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { VOICE_END_ACTION_ID_V1, VOICE_WATCH_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';

type VoiceToolSettlement<Result> = Readonly<{
  result: Result;
  permitsNextEffect: boolean;
}>;

type VoiceToolStep<Result> = Readonly<{
  readOnly: boolean;
  actionId?: ActionId;
  run: (endInReply: boolean) => VoiceToolSettlement<Result> | Promise<VoiceToolSettlement<Result>>;
}>;

/** Validate a whole response, then overlap reads between ordered effects. */
export async function executeVoiceToolSequence<Call, Result>(
  calls: readonly Call[],
  prepare: (call: Call) => VoiceToolStep<Result> | Readonly<{ refusal: Result }>,
  signal: AbortSignal | undefined,
  cancelUnstarted: (call: Call) => Result,
): Promise<Result[]> {
  if (signal?.aborted) return calls.map(cancelUnstarted);
  const steps = calls.map(prepare);
  if (!steps.every(step => 'run' in step)) {
    return calls.map((call, index) => {
      const step = steps[index]!;
      return 'refusal' in step ? step.refusal : cancelUnstarted(call);
    });
  }
  const indexed = steps.map((step, index) => ({ step, index }));
  const endIndex = steps.findIndex(step => step.actionId === VOICE_END_ACTION_ID_V1);
  const isWatch = (step: VoiceToolStep<Result>) => step.actionId === VOICE_WATCH_START_ACTION_ID_V1;
  const isEnd = (step: VoiceToolStep<Result>) => step.actionId === VOICE_END_ACTION_ID_V1;
  const ordered = [...indexed.filter(({ step }) => !isEnd(step)), ...indexed.filter(({ step }) => isEnd(step))];
  const results: VoiceToolSettlement<Result>[] = [];
  let reads: Promise<VoiceToolSettlement<Result>>[] = [];
  for (const { step, index } of ordered) {
    if (signal?.aborted) break;
    if (step.readOnly) {
      reads.push(Promise.resolve(step.run(false)).then(settlement => {
        results[index] = settlement;
        return settlement;
      }));
      continue;
    }
    if (reads.length > 0) {
      const settledReads = await Promise.all(reads);
      reads = [];
      if (settledReads.some(read => !read.permitsNextEffect)) break;
    }
    if (signal?.aborted) break;
    const effect = await step.run(endIndex >= 0 && isWatch(step));
    results[index] = effect;
    if (!effect.permitsNextEffect) break;
  }
  await Promise.all(reads);
  return calls.map((call, index) => {
    const settlement = results[index];
    return settlement ? settlement.result : cancelUnstarted(call);
  });
}
