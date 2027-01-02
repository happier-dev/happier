import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { HeaderActionsScope, useStackHeaderActionsPublisher } from '@/components/navigation/stackHeaderActions';
import { SessionPeekDetailsView } from '@/components/sessions/work/SessionPeekDetailsView';
import { WorkflowRunPeekDetailsView } from '@/components/sessions/work/WorkflowRunPeekDetailsView';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { t } from '@/text';

/** What a card of the Work view shows beside it, as a Session's Work does. A Task has a page of its own. */
export type WorkflowAssignmentPiece = Readonly<{ kind: 'session' | 'run'; id: string }>;

/** The Session or Run of one card beside the Board: its header leads to its whole page and carries this pane's close. */
export function WorkflowAssignmentPiecePane({ piece, serverId, onClose }: Readonly<{ piece: WorkflowAssignmentPiece; serverId: string; onClose: () => void }>): React.ReactElement {
    const scopeKey = `workflow-work-piece:${React.useId()}`;
    const renderClose = React.useCallback(() => <IconButton testID="workflow-work-piece-close" variant="plain" iconName="x"
        accessibilityLabel={t('common.close')} tooltip={t('common.close')} onPress={onClose} />, [onClose]);
    useStackHeaderActionsPublisher(scopeKey, renderClose);
    return <View testID="workflow-work-piece" style={styles.pane}>
        <HeaderActionsScope scopeKey={scopeKey}>
            {piece.kind === 'session' ? <SessionPeekDetailsView key={piece.id} sessionId={piece.id} serverId={serverId} active />
                : <WorkflowRunPeekDetailsView key={piece.id} runId={piece.id} serverId={serverId} active onClose={onClose} />}
        </HeaderActionsScope>
    </View>;
}

const styles = StyleSheet.create(() => ({ pane: { flex: 1, minHeight: 0, minWidth: 0 } }));
