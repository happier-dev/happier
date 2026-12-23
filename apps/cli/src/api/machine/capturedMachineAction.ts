import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import type { ActionId } from '@happier-dev/protocol/actions';

/** Admission belongs to the captured invoker; an acknowledged effect outlives its cancellation or retirement. */
export async function executeCapturedMachineAction<Result>(input: Readonly<{
  actionId: ActionId;
  assertCurrent: () => Promise<void>;
  assertDisclosureCurrent?: () => Promise<void>;
  invoke: (options: Readonly<{ timeoutMs?: null }>) => Promise<Result>;
}>): Promise<Result> {
  const spec = await loadActionSpecAsync(input.actionId);
  if (!spec) throw new Error(`Unknown action spec: ${input.actionId}`);
  await input.assertCurrent();
  try {
    return await input.invoke(spec.sideEffectClass === 'read' ? {} : { timeoutMs: null });
  } finally {
    // A refusal can contain Account facts too. Reads revalidate both response
    // and exception paths; acknowledged effects retain their settled result.
    if (spec.sideEffectClass === 'read') await (input.assertDisclosureCurrent ?? input.assertCurrent)();
  }
}
