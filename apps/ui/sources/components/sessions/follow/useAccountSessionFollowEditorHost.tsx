import * as React from 'react';
import { Pressable, View } from 'react-native';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { t } from '@/text';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { useIsTablet } from '@/utils/platform/responsive';

type AccountSessionFollowControlProps = React.ComponentProps<typeof import('./AccountSessionFollowControl')['AccountSessionFollowControl']>;
type FollowEditorPanelProps = React.ComponentProps<typeof import('./FollowEditorPanel')['FollowEditorPanel']>;

const LazyAccountSessionFollowControl = retryableLazy<AccountSessionFollowControlProps>(
    () => import('./AccountSessionFollowControl').then((module) => ({ default: module.AccountSessionFollowControl })),
);

const LazyFollowEditorPanel = retryableLazy<FollowEditorPanelProps>(
    () => import('./FollowEditorPanel').then((module) => ({ default: module.FollowEditorPanel })),
);

const DeferredAccountSessionFollowControl = React.memo(function DeferredAccountSessionFollowControl(props: AccountSessionFollowControlProps) {
    return (
        <React.Suspense fallback={null}>
            <LazyAccountSessionFollowControl {...props} />
        </React.Suspense>
    );
});

const DeferredFollowEditorPanel = React.memo(function DeferredFollowEditorPanel(props: FollowEditorPanelProps) {
    return (
        <React.Suspense fallback={null}>
            <LazyFollowEditorPanel {...props} />
        </React.Suspense>
    );
});

type FollowEditorTarget = Readonly<{ address: SessionAddress; archived?: boolean }>;

/** The three session action surfaces share presentation; the control owns all Follow state. */
export function useAccountSessionFollowEditorHost(params: Readonly<{
    serverId: string | null;
    sessionId: string;
    anchorRef?: React.RefObject<View | null>;
    triggerTestId?: string;
}>) {
    const ownAnchorRef = React.useRef<View>(null);
    const anchorRef = params.anchorRef ?? ownAnchorRef;
    const triggerRef = React.useRef<React.ComponentRef<typeof Pressable>>(null);
    const router = useRouter();
    const navigateWithFocusReturn = useNavigationFocusReturn();
    const featureEnabled = useFeatureEnabled('sessions.following', {
        scopeKind: 'spawn',
        serverId: params.serverId ?? '',
    });
    const enabled = Boolean(params.serverId?.trim()) && featureEnabled;
    const usePopover = useIsTablet();
    const [openedTarget, setOpenedTarget] = React.useState<(FollowEditorTarget & Pick<FollowEditorPanelProps, 'focusReturnRef'>) | null>(null);
    const pendingClose = React.useRef<(() => void) | null>(null);
    const settleClose = React.useCallback(() => {
        pendingClose.current?.();
        pendingClose.current = null;
    }, []);
    const close = React.useCallback(() => { setOpenedTarget(null); settleClose(); }, [settleClose]);

    React.useEffect(() => {
        if (!enabled) close();
    }, [close, enabled]);
    React.useEffect(() => settleClose, [settleClose]);

    const openEditor = React.useCallback((
        target: FollowEditorTarget,
        focusReturnRef?: FollowEditorPanelProps['focusReturnRef'],
        openerTestId = params.triggerTestId,
    ): Promise<void> => {
        if (!enabled || target.address.serverId !== params.serverId || target.address.sessionId !== params.sessionId) return Promise.resolve();
        if (usePopover) {
            settleClose();
            return new Promise(resolve => { pendingClose.current = resolve; setOpenedTarget({ ...target, focusReturnRef }); });
        }
        const href = buildScopedSessionRouteHref({
            ...target.address,
            suffix: '/follow',
            query: { archived: target.archived === true ? '1' : undefined },
        }) as Href;
        navigateWithFocusReturn.capture(openerTestId, () => restoreFocusToBestTarget(focusReturnRef ?? triggerRef))
            .navigate(() => router.pushRetainingCurrent(href));
        return Promise.resolve();
    }, [enabled, navigateWithFocusReturn, params.serverId, params.sessionId, params.triggerTestId, router, settleClose, usePopover]);

    const editor = openedTarget ? (
        <DeferredAccountSessionFollowControl address={openedTarget.address} archived={openedTarget.archived} onClose={close}
            onOpenNotificationSettings={() => {
                close();
                void import('./openFollowNotificationSettings').then((module) => module.openFollowNotificationSettings({
                    serverId: openedTarget.address.serverId,
                    navigate: () => router.push('/settings/notifications'),
                }));
            }}
            frame={(parts) => (
                <DeferredFollowEditorPanel anchorRef={anchorRef} focusReturnRef={openedTarget.focusReturnRef ?? triggerRef} onRequestClose={close}
                    testID="account-session-follow-popover" accessibilityLabel={t('session.follow.editor.title')}
                    title={parts.title} subtitle={parts.subtitle} mark={parts.mark} footer={parts.footer}>
                    {parts.body}
                </DeferredFollowEditorPanel>
            )}
        />
    ) : null;

    return { enabled, open: openedTarget !== null, anchorRef, triggerRef, openEditor, editor };
}
