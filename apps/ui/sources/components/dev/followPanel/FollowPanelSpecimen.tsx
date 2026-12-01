import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { AccountSessionFollowEditor } from '@/components/sessions/follow/AccountSessionFollowEditor';
import type { AccountSessionFollowEditorSnapshot } from '@/components/sessions/follow/accountSessionFollowController';
import { FollowEditorPanel } from '@/components/sessions/follow/FollowEditorPanel';
import { ICON_SIZE } from '@/components/ui/icons/Icon';

/** A followed Session at Important with Voice off: the header chip's panel as the owner opens it. */
const IMPORTANT: AccountSessionFollowEditorSnapshot = {
    projection: {
        follow: { sessionId: 'session-a', following: true, notificationLevel: 'important', includeInVoice: false, policy: { preset: 'important', voice: false } },
        isSessionOwner: true,
        capabilities: { manageFollow: true },
        voiceInitialSnapshotPending: false,
    },
    draft: null, loading: false, saving: false, online: true, error: null, voiceInitialSnapshotPending: false,
};
const NOOP = () => {};
const NOTIFY_ONCE = { sourceTurnId: null, onOnce: NOOP };

/**
 * Dev-only: the Session header's Follow panel (the "Important" chip's popover), mounted through its real owners
 * (`AccountSessionFollowEditor` placed in `FollowEditorPanel`) with a fixture snapshot, open over a stand-in trigger.
 */
export function FollowPanelSpecimen() {
    const { theme } = useUnistyles();
    const anchorRef = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    // Opens after the anchor has laid out, so the panel measures a real trigger.
    React.useEffect(() => { setOpen(true); }, []);
    return (
        <View style={styles.page}>
            <View ref={anchorRef} collapsable={false} style={styles.anchor} />
            {open ? (
                <AccountSessionFollowEditor
                    state={IMPORTANT}
                    voiceReadiness="eligible"
                    archived={false}
                    onSet={NOOP} onRemove={NOOP} onRetry={NOOP} onOpenNotificationSettings={NOOP} onEditPolicy={NOOP}
                    notifyOnce={NOTIFY_ONCE}
                    // The header's mark as `FollowSessionMark` draws it: the Session's Agent at the identity size.
                    sessionMark={<SessionAgentCatalogIdentityIcon agentId="codex" machineId={null} serverId={null} color={theme.colors.text.primary} size={ICON_SIZE.md} />}
                    frame={(parts) => (
                        <FollowEditorPanel anchorRef={anchorRef} onRequestClose={NOOP} testID="follow-panel-specimen"
                            title={parts.title} subtitle={parts.subtitle} mark={parts.mark} footer={parts.footer}>
                            {parts.body}
                        </FollowEditorPanel>
                    )}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    anchor: { position: 'absolute', top: 24, right: 40, width: 120, height: 32 },
}));
