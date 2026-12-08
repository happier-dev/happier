import type { ComponentProps } from 'react';
import { ReactNode, ComponentType } from 'react';
import type { ModalCardDimensionOptions } from './components/card/useModalCardDimensions';
import type { ModalPortalTarget } from './portal/ModalPortalTarget';

export type ModalType = 'alert' | 'confirm' | 'prompt' | 'custom';

export interface AlertButton {
    text: string;
    onPress?: () => void;
    style?: 'default' | 'cancel' | 'destructive';
}

export interface BaseModalConfig {
    id: string;
    type: ModalType;
    webPortalTarget?: ModalPortalTarget;
}

export interface AlertModalConfig extends BaseModalConfig {
    type: 'alert';
    title: string;
    message?: string;
    buttons?: AlertButton[];
}

export interface ConfirmModalConfig extends BaseModalConfig {
    type: 'confirm';
    title: string;
    message?: string;
    cancelText?: string;
    confirmText?: string;
    destructive?: boolean;
}

export interface PromptModalConfig extends BaseModalConfig {
    type: 'prompt';
    title: string;
    message?: string;
    placeholder?: string;
    defaultValue?: string;
    cancelText?: string;
    confirmText?: string;
    inputType?: 'default' | 'secure-text' | 'email-address' | 'numeric';
}

export type CustomModalInjectedProps = Readonly<{
    onClose: () => void;
    setChrome?: (chrome: CustomModalChromeConfig | null) => void;
}>;

export type CustomModalComponentType<P extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> =
    ComponentType<CustomModalInjectedProps & P>;

type CustomModalComponentProps<C extends ComponentType<any>> = ComponentProps<C>;

export type CustomModalShowConfig<C extends CustomModalComponentType<any>> = Omit<
    CustomModalConfig<CustomModalComponentProps<C>>,
    'id' | 'type' | 'component' | 'props'
> & Readonly<{
    component: C;
    props?: Omit<CustomModalComponentProps<C>, keyof CustomModalInjectedProps>;
}>;

export type CustomModalChromeCardConfig = Readonly<{
    kind: 'card';
    leading?: ReactNode;
    title?: ReactNode;
    subtitle?: ReactNode;
    actions?: ReactNode;
    footer?: ReactNode;
    testID?: string;
    titleTestID?: string;
    subtitleTestID?: string;
    closeButtonTestID?: string;
    /**
     * `bar` (default) draws the titled header row. `floatingClose` draws no bar, only the close
     * button over the body's top-right corner, for content that carries its own headline; the
     * title then only names the dialog for assistive tech.
     */
    header?: 'bar' | 'floatingClose';
    layout?: 'fit' | 'fill';
    bodyScroll?: 'none' | 'auto';
    dimensions?: ModalCardDimensionOptions;
}>;

export type CustomModalChromeConfig = CustomModalChromeCardConfig;

export interface CustomModalConfig<P extends CustomModalInjectedProps = any> extends BaseModalConfig {
    type: 'custom';
    component: ComponentType<P>;
    props?: Omit<P, keyof CustomModalInjectedProps>;
    /**
     * Invoked when the modal is dismissed through shared close surfaces (backdrop/escape/close button).
     *
     * Notes:
     * - This callback is not a veto; the modal will still close after this is invoked.
     * - Prefer this over threading `onRequestClose` through component props.
     */
    onRequestClose?: () => void;
    chrome?: CustomModalChromeConfig;
    /**
     * Whether tapping the backdrop should close the modal.
     * Defaults to true.
     */
    closeOnBackdrop?: boolean;
    /**
     * `none` draws no scrim: the content floats over the page as it is (a corner card, a preview of
     * an in-place surface). The page underneath still does not take input while it is open.
     * Defaults to `scrim`.
     */
    backdrop?: 'scrim' | 'none';
}

export type ModalConfig = AlertModalConfig | ConfirmModalConfig | PromptModalConfig | CustomModalConfig<any>;

export interface ModalState {
    modals: ModalConfig[];
}

export interface ModalContextValue {
    hasOpenModal?: () => boolean;
    isKeyboardLiftSuppressedByModal: boolean;
    state: ModalState;
    showModal: (config: Omit<ModalConfig, 'id'>) => string;
    hideModal: (id: string) => void;
    hideAllModals: () => void;
    updateCustomModalProps: (id: string, props: Record<string, unknown>) => void;
}

export interface IModal {
    alert(title: string, message?: string, buttons?: AlertButton[]): void;
    alertAsync(title: string, message?: string, buttons?: AlertButton[]): Promise<void>;
    confirm(title: string, message?: string, options?: {
        cancelText?: string;
        confirmText?: string;
        destructive?: boolean;
    }): Promise<boolean>;
    prompt(title: string, message?: string, options?: {
        placeholder?: string;
        defaultValue?: string;
        cancelText?: string;
        confirmText?: string;
        inputType?: 'default' | 'secure-text' | 'email-address' | 'numeric';
    }): Promise<string | null>;
    show<C extends CustomModalComponentType<any>>(config: CustomModalShowConfig<C>): string;
    update<P extends CustomModalInjectedProps>(
        id: string,
        props: Partial<Omit<P, keyof CustomModalInjectedProps>>,
    ): void;
    hide(id: string): void;
    hideAll(): void;
}
