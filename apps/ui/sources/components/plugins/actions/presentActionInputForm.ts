import * as React from 'react';
import { Modal } from '@/modal';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { PopoverAnchor } from '@/components/ui/popover';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import type { ActionInputFormHeading, ActionInputFormModalProps, ReadSubmittedActionOption, ValidateActionInput } from './ActionInputFormModal';
import type { ActionInputForm, ActionInputFormSubmissionResult } from './actionInputForm';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';

const LazyActionInputFormModalInner = retryableLazy(async () => ({
    default: (await import('./ActionInputFormModal')).ActionInputFormModal,
}));

function LazyActionInputFormModal(props: ActionInputFormModalProps): React.ReactElement {
    return React.createElement(
        React.Suspense,
        { fallback: null },
        React.createElement(LazyActionInputFormModalInner, props),
    );
}

type AnyActionInputForm = ActionInputForm<
    ActionInputFormSubmissionResult,
    string,
    string
>;

/** Presents one transient normalized form; dispatch and persistence stay with its submit owner. */
export function presentActionInputForm(params: Readonly<{
    form: AnyActionInputForm;
    validateInput?: ValidateActionInput;
    signal?: AbortSignal;
    pickerContext?: InputTypePickerHostContext;
    actionId?: string;
    anchor?: PopoverAnchor;
    onSubmitOptions?: (readOption: ReadSubmittedActionOption) => void;
    onConnectAccount?: ActionInputFormModalProps['onConnectAccount'];
    /** The host's own name for this form, in place of the Action's title and description. */
    heading?: ActionInputFormHeading;
}>): void {
    let modalId = '';
    let retired = false;
    let detachFormRetirement: (() => void) | null = null;
    const onAbort = () => retire();
    const detachAbort = () => params.signal?.removeEventListener('abort', onAbort);
    const retire = () => {
        if (retired) return;
        retired = true;
        detachAbort();
        detachFormRetirement?.();
        detachFormRetirement = null;
        params.form.retire();
        if (modalId) Modal.hide(modalId);
    };
    const cancel = () => {
        params.form.cancel();
        retire();
    };

    if (params.signal?.aborted) {
        retire();
        return;
    }
    params.signal?.addEventListener('abort', onAbort, { once: true });
    modalId = Modal.show({
        component: LazyActionInputFormModal,
        props: {
            form: params.form,
            validateInput: params.validateInput,
            pickerContext: params.pickerContext,
            actionId: params.actionId,
            anchor: params.anchor,
            onRetire: retire,
            onSubmitOptions: params.onSubmitOptions,
            onConnectAccount: params.onConnectAccount,
            heading: params.heading,
        },
        onRequestClose: cancel,
        onHostUnmount: retire,
        closeOnBackdrop: true,
        chrome: createAnchoredSheetChrome({
            header: 'question',
            title: params.heading?.title ?? params.form.presentation.inputHints.title ?? params.form.presentation.title,
            subtitle: (params.heading ? params.heading.description
                : params.form.presentation.inputHints.description ?? params.form.presentation.description) ?? undefined,
            anchor: params.anchor,
        }),
    });
    const unsubscribeFormRetirement = params.form.subscribe(() => {
        if (params.form.isRetired()) retire();
    });
    if (retired) unsubscribeFormRetirement();
    else detachFormRetirement = unsubscribeFormRetirement;
    if (!modalId || params.signal?.aborted || params.form.isRetired()) retire();
}
