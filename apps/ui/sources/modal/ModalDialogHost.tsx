import React, { useCallback } from 'react';
import type { ModalConfig } from './types';
import { Modal } from './ModalManager';
import { WebAlertModal } from './components/WebAlertModal';
import { WebPromptModal } from './components/WebPromptModal';
import { CustomModal } from './components/CustomModal';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type ModalDialogHostEntry = ModalConfig & Readonly<{
    visible: boolean;
}>;

export type ModalDialogHostProps = Readonly<{
    modal: ModalDialogHostEntry;
    active: boolean;
    index: number;
    topVisibleIndex: number;
    suspended: boolean;
    showBackdrop: boolean;
    modalZIndexBase: number;
    topPlacementDepth: number;
    shownOnPhone: boolean;
    hideModal: (id: string) => void;
    removeModalNow: (id: string) => void;
}>;

function HostedCustomModal({ config, hideModal, ...props }: Omit<React.ComponentProps<typeof CustomModal>, 'onClose'> & Readonly<{
    hideModal: (id: string) => void;
}>) {
    // Updating a dependent picker must not change its parent's injected close callback.
    // Otherwise the parent content rerenders and can publish fresh picker props back to this host.
    const onClose = useCallback(() => hideModal(config.id), [config.id, hideModal]);
    return <CustomModal {...props} config={config} onClose={onClose} />;
}

export function ModalDialogHost({
    modal,
    active,
    index,
    topVisibleIndex,
    suspended,
    showBackdrop,
    modalZIndexBase,
    topPlacementDepth,
    shownOnPhone,
    hideModal,
    removeModalNow,
}: ModalDialogHostProps): React.ReactElement | null {
    if (modal.type === 'alert') {
        return (
            <WebAlertModal
                key={modal.id}
                config={modal}
                onClose={() => {
                    Modal.resolveAlert(modal.id);
                    hideModal(modal.id);
                }}
                showBackdrop={showBackdrop}
                visible={modal.visible}
                onExited={() => removeModalNow(modal.id)}
                zIndexBase={modalZIndexBase}
            />
        );
    }

    if (modal.type === 'confirm') {
        return (
            <WebAlertModal
                key={modal.id}
                config={modal}
                onClose={() => {
                    Modal.resolveConfirm(modal.id, false);
                    hideModal(modal.id);
                }}
                onConfirm={(confirmed, checked) => {
                    Modal.resolveConfirm(modal.id, confirmed, checked);
                    hideModal(modal.id);
                }}
                showBackdrop={showBackdrop}
                visible={modal.visible}
                onExited={() => removeModalNow(modal.id)}
                zIndexBase={modalZIndexBase}
            />
        );
    }

    if (modal.type === 'prompt') {
        return (
            <WebPromptModal
                key={modal.id}
                config={modal}
                onClose={() => {
                    Modal.resolvePrompt(modal.id, null);
                    hideModal(modal.id);
                }}
                onConfirm={(value) => {
                    Modal.resolvePrompt(modal.id, value);
                    hideModal(modal.id);
                }}
                showBackdrop={showBackdrop}
                visible={modal.visible}
                onExited={() => removeModalNow(modal.id)}
                zIndexBase={modalZIndexBase}
            />
        );
    }

    if (modal.type === 'custom') {
        return (
            <PluginSurfaceFocusEligibilityProvider
                active={active && modal.visible && index === topVisibleIndex}
                presentationActive={active && modal.visible && !suspended}
                currentUiContextActive={active && modal.visible && index === topVisibleIndex}
            >
                <HostedCustomModal
                    key={modal.id}
                    config={modal}
                    hideModal={hideModal}
                    showBackdrop={showBackdrop}
                    visible={modal.visible}
                    onExited={() => removeModalNow(modal.id)}
                    zIndexBase={modalZIndexBase}
                    topPlacementDepth={topPlacementDepth}
                    shownOnPhone={shownOnPhone}
                />
            </PluginSurfaceFocusEligibilityProvider>
        );
    }

    return null;
}
