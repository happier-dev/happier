import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useDeviceType } from '@/utils/platform/responsive';
import { Modal } from '@/modal';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '@/modal/types';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { t } from '@/text';

import type { AgentSignInTerminalTarget } from './signInTerminalHost';

const LazyAgentSignInTerminal = retryableLazy(() =>
    import('./AgentSignInTerminal').then((module) => ({ default: module.AgentSignInTerminal })),
);

/**
 * The agent's own sign-in for surfaces with no bottom pane (Home's composer popover, phones): the same
 * view in the shared card — a bottom sheet on phones (link first, terminal behind a disclosure, lab T1p),
 * the terminal-and-panel layout in a large card on wide screens. The view names itself, so the card adds no title band.
 */
export function showAgentSignInTerminalSheet(target: AgentSignInTerminalTarget): void {
    Modal.show({
        component: AgentSignInTerminalModal,
        props: { target },
        chrome: buildChrome(target, false),
    });
}

function buildChrome(target: AgentSignInTerminalTarget, phone: boolean): CustomModalChromeCardConfig {
    return {
        kind: 'card',
        phonePresentation: 'sheet',
        header: 'none',
        material: 'solid',
        title: t('machineAgents.signInTitle', { agent: target.agentTitle }),
        testID: 'agent-sign-in-sheet',
        // Phone: the sheet fits its content and scrolls inside the viewport bound. Wide: the terminal fills the card.
        scrollHost: phone ? 'bounded' : 'body',
        ...(phone ? {} : { bodyScroll: 'none' as const }),
        dimensions: { size: 'lg' },
    };
}

function AgentSignInTerminalModal(props: Readonly<{ target: AgentSignInTerminalTarget; onClose: () => void }> & CustomModalInjectedProps) {
    const phone = useDeviceType() === 'phone';
    useModalCardChrome(props.setChrome, React.useMemo(() => buildChrome(props.target, phone), [props.target, phone]));
    return (
        <View style={phone ? null : styles.pane}>
            <React.Suspense fallback={null}>
                <LazyAgentSignInTerminal {...props.target} layout={phone ? 'sheet' : 'pane'} onClose={props.onClose} />
            </React.Suspense>
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    // The terminal-and-panel layout fills the card; this is its floor, as the machine terminal card's.
    pane: {
        flex: 1,
        minHeight: 360,
        minWidth: 0,
    },
}));
