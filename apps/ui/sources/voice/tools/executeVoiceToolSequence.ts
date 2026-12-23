type VoiceToolSettlement<Result> = Readonly<{
  result: Result;
  permitsNextEffect: boolean;
}>;

type VoiceToolStep<Result> = Readonly<{
  readOnly: boolean;
  run: () => VoiceToolSettlement<Result> | Promise<VoiceToolSettlement<Result>>;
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
  const results: Result[] = [];
  let reads: Array<VoiceToolSettlement<Result> | Promise<VoiceToolSettlement<Result>>> = [];
  for (const step of steps) {
    if (signal?.aborted) break;
    if (step.readOnly) {
      reads.push(step.run());
      continue;
    }
    if (reads.length > 0) {
      const settledReads = await Promise.all(reads);
      reads = [];
      for (const read of settledReads) results.push(read.result);
      if (settledReads.some(read => !read.permitsNextEffect)) break;
    }
    if (signal?.aborted) break;
    const effect = await step.run();
    results.push(effect.result);
    if (!effect.permitsNextEffect) break;
  }
  if (reads.length > 0) {
    for (const read of await Promise.all(reads)) results.push(read.result);
  }
  for (const call of calls.slice(results.length)) results.push(cancelUnstarted(call));
  return results;
}
