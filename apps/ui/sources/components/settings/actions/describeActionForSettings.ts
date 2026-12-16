import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionDescription } from '@/text/actionTitles';

/** Person-facing row copy shares the Action form's description before falling back to tool text. */
export function describeActionForSettings(spec: Pick<ActionSpec, 'id' | 'inputHints' | 'description' | 'title'>): string {
    return resolveActionDescription(spec) ?? spec.title;
}
