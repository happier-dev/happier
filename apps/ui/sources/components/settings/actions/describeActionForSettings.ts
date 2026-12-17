import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveActionDescription } from '@/text/actionTitles';

/** People decide here what to allow, so an Action without a line of its own still shows the spec's text. */
export function describeActionForSettings(spec: Pick<ActionSpec, 'id' | 'inputHints' | 'description' | 'title'>): string {
    return resolveActionDescription(spec) ?? spec.inputHints?.description ?? spec.description ?? spec.title;
}
