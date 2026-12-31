import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import type { HostTaskShareRef } from './taskShareSheet.public.js';

export type HostTaskOwnWork = Readonly<{
  /** Offers a note for the Task, then opens the person's ordinary private composer with the Task instructions as plain text. Nothing in it links the Task. */
  open(input: Readonly<{ taskRef: HostTaskShareRef; title: string; notes?: string; howTested?: string }>): void;
}>;

/** Work on somebody else's Task in private; absent/older hosts return null so authors hide the entry. */
export function useHostTaskOwnWork(): HostTaskOwnWork | null {
  return useOptionalPluginUiPresentationHost()?.taskOwnWork ?? null;
}
