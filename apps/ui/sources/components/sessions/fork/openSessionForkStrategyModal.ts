import { Modal } from '@/modal';
import type { BaseModalConfig } from '@/modal/types';
import type { ImperativeRouter } from 'expo-router';
import { t } from '@/text';
import type { SessionForkStrategyAvailability } from '@/sync/domains/sessionFork/forkUiSupport';
import type { SessionForkStrategyRequest } from '@/sync/domains/sessionFork/useSessionForkStrategyFlow';

import {
    SESSION_FORK_STRATEGY_MODAL_TEST_ID,
    SessionForkStrategyModal,
} from './SessionForkStrategyModal';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

export type OpenSessionForkStrategyModalParams = Readonly<{
    commandBridge?: BaseModalConfig['commandBridge'];
    request: SessionForkStrategyRequest;
    availability: SessionForkStrategyAvailability;
    /** The computer the Session runs on, for the line that names it. */
    machineName: string | null;
    /** Short quotation of the message this fork branches from, when there is one. */
    sourcePreview?: string | null;
    navigate: (childSessionId: string, options?: Readonly<{ serverId?: string }>) => void | Promise<void>;
    navigation: Pick<ImperativeRouter, 'push'>;
    /**
     * Navigates to the canonical New Session screen with this fork point
     * attached, or `null` when `sessions.agentSwitching` is closed for this
     * Session's server and source-context continuation is not offered.
     */
    configureNewSession: (() => void) | null;
}>;

/**
 * The one launcher for the fork strategy modal. Both fork entry points — the
 * Session header and a transcript message — go through it, so neither can issue
 * a fork effect before the user has chosen a strategy.
 *
 * The backdrop does not close it: the modal owns a real, effectful operation and
 * a stray tap must not orphan it. Escape, native back and the card close button
 * stay available, so the surface is never a trap.
 */
export function openSessionForkStrategyModal(params: OpenSessionForkStrategyModalParams): string {
    return Modal.show({
        commandBridge: params.commandBridge,
        component: SessionForkStrategyModal,
        props: {
            request: params.request,
            availability: params.availability,
            machineName: params.machineName,
            sourcePreview: params.sourcePreview ?? null,
            navigate: params.navigate,
            navigation: params.navigation,
            onConfigureNewSession: params.configureNewSession ?? null,
        },
        chrome: {
            kind: 'card',
            title: t('session.forking.strategy.title'),
            // The framing always stays here. The quotation is unbounded user
            // content and the card subtitle has no line clamp, so the preview is
            // rendered clamped in the body instead of replacing this line.
            subtitle: params.request.forkPoint.type === 'seq'
                ? t('session.forking.strategy.subtitleFromMessage')
                : t('session.forking.strategy.subtitleLatest'),
            testID: SESSION_FORK_STRATEGY_MODAL_TEST_ID,
            phonePresentation: 'sheet',
            bodyScroll: 'auto',
            dimensions: { size: 'md', width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.86 },
        },
        closeOnBackdrop: false,
    });
}
