import { TRANSCRIPT_TOOL_CALLS } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import { t } from '@/text';

export function transcriptToolCallsOptions() {
    return TRANSCRIPT_TOOL_CALLS.map((id) => ({ id, label: t(`session.toolCallActions.${id}`) }));
}

export function transcriptToolCallsOptionsWithDefault() {
    return [{ id: 'default' as const, label: t('common.default') }, ...transcriptToolCallsOptions()];
}
