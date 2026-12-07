import * as React from 'react';
import type { WorkflowRunWhenV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { workflowEditorStyles } from './workflowEditorStyles';

/**
 * The reader for an older definition's positional run-when edge (D9), kept so a draft that still carries one says so
 * in the gap above the block. Authoring no longer writes it: a block's own failure handling and retries are edited in
 * Step options (`WorkflowStepFailureOptions`), and an older edge updates through the canonical ordered-sequence
 * migration. The coordinator, not this presentation, owns the outcome predicate.
 *
 * The default ("if it succeeds") is the document's reading order and says nothing (lab `editor-E1`).
 */
function formatRunWhen(value: WorkflowRunWhenV1): string {
    return value === 'failure' ? t('workflows.runWhen.ifFailure')
        : value === 'always' ? t('workflows.runWhen.regardless') : t('workflows.runWhen.ifSuccess');
}

/** The gap's caption: nothing for the default edge, a quiet phrase otherwise. */
export function WorkflowRunWhenCaption(props: Readonly<{ value: WorkflowRunWhenV1 | undefined; testID: string }>): React.ReactElement | null {
    if (props.value === undefined || props.value === 'success') return null;
    return <Text testID={props.testID} numberOfLines={1} style={workflowEditorStyles.blockGapCaption}>{formatRunWhen(props.value)}</Text>;
}
