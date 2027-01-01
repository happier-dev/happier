import { findLast } from '@/utils/findLast';
import { Platform, Alert } from 'react-native';
import { t } from '@/text';
import { AlertButton, type ModalShowConfig, CustomModalConfig, IModal, type CustomModalShowConfig, type CustomModalComponentType, type CustomModalInjectedProps, type CustomModalCallerProps, type ConfirmModalToggle, type ConfirmModalToggleDecision } from './types';

type ModalProviderFunctions = Readonly<{
    isRoot?: boolean;
    showModal: (config: ModalShowConfig) => string;
    hideModal: (id: string) => void;
    hideAllModals: () => void;
    updateCustomModalProps: (id: string, props: Record<string, unknown>) => void;
}>;

type ModalProviderRegistration = Readonly<{
    id: number;
    functions: ModalProviderFunctions;
}>;

type ConfirmOptions = Parameters<IModal['confirm']>[2];
type ConfirmWithToggleOptions = NonNullable<ConfirmOptions> & { toggle: ConfirmModalToggle };

function usesHostedAlert(buttons: AlertButton[] | undefined): boolean {
    // React Native's Android Alert renders at most three buttons.
    return Platform.OS === 'web' || (Platform.OS === 'android' && (buttons?.length ?? 0) > 3);
}

class ModalManagerClass implements IModal {
    private showModalFn: ((config: ModalShowConfig) => string) | null = null;
    private hideModalFn: ((id: string) => void) | null = null;
    private providerRegistrations: ModalProviderRegistration[] = [];
    private nextProviderRegistrationId = 0;
    private confirmResolvers: Map<string, (confirmed: boolean, checked: boolean) => void> = new Map();
    private promptResolvers: Map<string, (value: string | null) => void> = new Map();
    private alertResolvers: Map<string, () => void> = new Map();

    constructor() {
        // Public methods are also passed directly as callbacks (for example Modal.alert).
        this.setFunctions = this.setFunctions.bind(this);
        this.registerProvider = this.registerProvider.bind(this);
        this.alert = this.alert.bind(this);
        this.alertAsync = this.alertAsync.bind(this);
        this.confirm = this.confirm.bind(this);
        this.prompt = this.prompt.bind(this);
        this.show = this.show.bind(this);
        this.update = this.update.bind(this);
        this.hide = this.hide.bind(this);
        this.hideAll = this.hideAll.bind(this);
        this.resolveConfirm = this.resolveConfirm.bind(this);
        this.resolveAlert = this.resolveAlert.bind(this);
        this.resolvePrompt = this.resolvePrompt.bind(this);
    }

    setFunctions(
        showModal: (config: ModalShowConfig) => string,
        hideModal: (id: string) => void,
        hideAllModals: () => void,
        updateCustomModalProps: (id: string, props: Record<string, unknown>) => void = () => {},
    ) {
        this.providerRegistrations = [{
            id: this.createProviderRegistrationId(),
            functions: {
                isRoot: true,
                showModal,
                hideModal,
                hideAllModals,
                updateCustomModalProps,
            },
        }];
        this.applyCurrentProviderRegistration();
    }

    registerProvider(functions: ModalProviderFunctions): () => void {
        const id = this.createProviderRegistrationId();
        this.providerRegistrations = [
            ...this.providerRegistrations,
            { id, functions },
        ];
        this.applyCurrentProviderRegistration();

        let isRegistered = true;

        return () => {
            if (!isRegistered) {
                return;
            }

            isRegistered = false;
            this.providerRegistrations = this.providerRegistrations.filter((registration) => registration.id !== id);
            this.applyCurrentProviderRegistration();
        };
    }

    private createProviderRegistrationId(): number {
        const id = this.nextProviderRegistrationId;
        this.nextProviderRegistrationId += 1;
        return id;
    }

    private applyCurrentProviderRegistration(): void {
        const currentRegistration = this.providerRegistrations[this.providerRegistrations.length - 1];

        this.showModalFn = currentRegistration?.functions.showModal ?? null;
        this.hideModalFn = currentRegistration?.functions.hideModal ?? null;
    }

    alert(title: string, message?: string, buttons?: AlertButton[], options?: Parameters<IModal['alert']>[3]): void {
        if (usesHostedAlert(buttons) || options?.commandBridge) {
            if (!this.showModalFn) {
                console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
                return;
            }

            this.showModalFn({
                type: 'alert',
                title,
                message,
                buttons: buttons || [{ text: t('common.ok') }],
                commandBridge: options?.commandBridge,
            } as ModalShowConfig);
        } else {
            // Use native alert
            Alert.alert(title, message, buttons);
        }
    }

    async alertAsync(title: string, message?: string, buttons?: AlertButton[], options?: Parameters<IModal['alertAsync']>[3]): Promise<void> {
        const signal = options?.signal;
        if (signal?.aborted) return;
        if (usesHostedAlert(buttons) || options?.commandBridge || signal) {
            if (!this.showModalFn) {
                console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
                return;
            }

            const hideModal = this.hideModalFn;
            const modalId = this.showModalFn({
                type: 'alert',
                title,
                message,
                buttons: buttons || [{ text: t('common.ok') }],
                commandBridge: options?.commandBridge,
            } as ModalShowConfig);

            return new Promise<void>((resolve) => {
                const abort = () => {
                    this.resolveAlert(modalId);
                    hideModal?.(modalId);
                };
                this.alertResolvers.set(modalId, () => {
                    signal?.removeEventListener('abort', abort);
                    resolve();
                });
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) abort();
            });
        }

        return new Promise<void>((resolve) => {
            let resolved = false;
            const resolveOnce = () => {
                if (resolved) return;
                resolved = true;
                resolve();
            };

            const safeButtons = (buttons && buttons.length > 0 ? buttons : [{ text: t('common.ok') }]).map((btn) => ({
                ...btn,
                onPress: () => {
                    try {
                        btn.onPress?.();
                    } finally {
                        resolveOnce();
                    }
                },
            }));

            Alert.alert(title, message, safeButtons, { cancelable: false });
        });
    }

    confirm(title: string, message: string | undefined, options: ConfirmWithToggleOptions): Promise<ConfirmModalToggleDecision>;
    confirm(title: string, message?: string, options?: ConfirmOptions): Promise<boolean>;
    async confirm(
        title: string,
        message?: string,
        options?: ConfirmOptions | ConfirmWithToggleOptions,
    ): Promise<boolean | ConfirmModalToggleDecision> {
        const signal = options?.signal;
        const toggle = options && 'toggle' in options ? options.toggle : undefined;
        const decision = (confirmed: boolean, checked = false) => toggle
            ? { confirmed, checked: confirmed && checked }
            : confirmed;
        if (signal?.aborted) return decision(false);
        if (Platform.OS === 'web' || toggle || options?.messageParagraphs || options?.facts || options?.factGroups || options?.people || options?.note || options?.beforeConfirm || signal || options?.commandBridge) {
            // Native alerts cannot be dismissed by their invocation's cancellation owner.
            // The existing app dialog owns cancellable and structured confirmations everywhere.
            if (!this.showModalFn) {
                console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
                return decision(false);
            }

            const hideModal = this.hideModalFn;
            const modalId = this.showModalFn({
                type: 'confirm',
                title,
                message,
                messageParagraphs: options?.messageParagraphs,
                facts: options?.facts,
                factValues: options?.factValues,
                factGroups: options?.factGroups,
                people: options?.people,
                note: options?.note,
                toggle,
                cancelText: options?.cancelText,
                confirmText: options?.confirmText,
                destructive: options?.destructive,
                beforeConfirm: options?.beforeConfirm,
                describeFailure: options?.describeFailure,
                focusReturnRef: options?.focusReturnRef,
                commandBridge: options?.commandBridge,
            } as ModalShowConfig);

            return new Promise<boolean | ConfirmModalToggleDecision>((resolve) => {
                const abort = () => {
                    this.resolveConfirm(modalId, false);
                    hideModal?.(modalId);
                };
                this.confirmResolvers.set(modalId, (confirmed, checked) => {
                    signal?.removeEventListener('abort', abort);
                    resolve(decision(confirmed, checked));
                });
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) abort();
            });
        } else {
            // Use native alert
            return new Promise<boolean>((resolve) => {
                Alert.alert(
                    title,
                    message,
                    [
                        {
                            text: options?.cancelText || t('common.cancel'),
                            style: 'cancel',
                            onPress: () => resolve(false)
                        },
                        {
                            text: options?.confirmText || t('common.ok'),
                            style: options?.destructive ? 'destructive' : 'default',
                            // The affirmative choice is the alert's primary, as the app dialog's is; a
                            // destructive one never is, so the safe choice stays the easy one.
                            isPreferred: !options?.destructive,
                            onPress: () => resolve(true)
                        }
                    ],
                    { cancelable: false }
                );
            });
        }
    }

    hasProvider(): boolean {
        return this.showModalFn !== null;
    }

    show<C extends CustomModalComponentType<any>>(config: CustomModalShowConfig<C>): string {
        const showModal = config.host === 'root'
            ? findLast(this.providerRegistrations, registration => registration.functions.isRoot === true)?.functions.showModal
            : this.showModalFn;
        if (!showModal) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return '';
        }

        const modalConfig: Omit<CustomModalConfig<CustomModalInjectedProps>, 'id'> = {
            type: 'custom',
            ...(config as unknown as Omit<CustomModalConfig<CustomModalInjectedProps>, 'id' | 'type'>),
        };

        return showModal(modalConfig as ModalShowConfig);
    }

    update<P extends CustomModalInjectedProps>(
        id: string,
        props: Partial<CustomModalCallerProps<P>>,
    ): void {
        if (this.providerRegistrations.length === 0) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return;
        }

        for (const registration of this.providerRegistrations) {
            registration.functions.updateCustomModalProps(id, props as Record<string, unknown>);
        }
    }

    hide(id: string): void {
        if (!this.hideModalFn) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return;
        }

        for (const registration of this.providerRegistrations) {
            registration.functions.hideModal(id);
        }
    }

    /** Close every dialog in every host, except one placed in the root host to outlive its page. */
    hideAll(): void {
        for (const registration of this.providerRegistrations) {
            registration.functions.hideAllModals();
        }
    }

    resolveConfirm(id: string, confirmed: boolean, checked = false): void {
        const resolver = this.confirmResolvers.get(id);
        if (resolver) {
            resolver(confirmed, checked);
            this.confirmResolvers.delete(id);
        }
    }

    resolveAlert(id: string): void {
        const resolver = this.alertResolvers.get(id);
        if (resolver) {
            resolver();
            this.alertResolvers.delete(id);
        }
    }

    resolvePrompt(id: string, value: string | null): void {
        const resolver = this.promptResolvers.get(id);
        if (resolver) {
            resolver(value);
            this.promptResolvers.delete(id);
        }
    }

    async prompt(
        title: string,
        message?: string,
        options?: Parameters<IModal['prompt']>[2]
    ): Promise<string | null> {
        // Use custom modal everywhere (iOS/Android/web) so behavior is consistent.
        if (!this.showModalFn) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return null;
        }

        const modalId = this.showModalFn({
            type: 'prompt',
            title,
            message,
            placeholder: options?.placeholder,
            defaultValue: options?.defaultValue,
            cancelText: options?.cancelText,
            confirmText: options?.confirmText,
            inputType: options?.inputType,
            commandBridge: options?.commandBridge,
            onConfirmContext: options?.onConfirmContext,
            onAnswer: options?.onAnswer,
            beforeConfirm: options?.beforeConfirm,
            describeFailure: options?.describeFailure,
        } as ModalShowConfig);

        return new Promise<string | null>((resolve) => {
            this.promptResolvers.set(modalId, resolve);
        });
    }
}

export const Modal = new ModalManagerClass();
