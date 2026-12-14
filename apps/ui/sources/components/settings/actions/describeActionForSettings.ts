import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

/** Person-facing row copy shares the Action form's description before falling back to tool text. */
export function describeActionForSettings(spec: Pick<ActionSpec, 'inputHints' | 'description' | 'title'>): string {
    return spec.inputHints?.description ?? spec.description ?? spec.title;
}
