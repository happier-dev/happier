import { z } from '../../../zodRuntimePolicy.js';

/**
 * A list of what a Home supports. A newer Home may name something this release does not know: that entry is left
 * out, so one new name never makes the whole Home unreadable for an older App, CLI or daemon.
 */
export function knownValues<Value extends z.core.$ZodType>(value: Value) {
  return z.pipe(z.array(z.unknown()), z.transform((values): z.output<Value>[] => values.flatMap((candidate) => {
    const parsed = z.safeParse(value, candidate);
    return parsed.success ? [parsed.data] : [];
  })));
}
