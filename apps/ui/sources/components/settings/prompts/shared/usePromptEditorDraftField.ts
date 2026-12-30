import * as React from 'react';

export type PromptEditorDraftField<T> = Readonly<{
    value: T;
    setValue: (next: T) => void;
    setPristineValue: (next: T) => void;
    applyExternalValue: (next: T, options?: Readonly<{ preserveDirty?: boolean }>) => void;
    acknowledgeValue: (saved: T, submitted?: T) => void;
    /** Whether the value differs from the last pristine value (the saved one), for a Save that waits for a change. */
    changed: boolean;
}>;

/**
 * Owns one locally-editable prompt-settings field whose seed can refresh from
 * synced/persisted data while the screen is open.
 *
 * Prompt editor screens receive periodic settings/artifact refreshes. Those
 * refreshes must update pristine fields, but must never overwrite fields the
 * user has edited locally; overwriting the markdown/code editor value forces the
 * editor surface to replace its document and can move the caret back to the top.
 */
export function usePromptEditorDraftField<T>(initialValue: T): PromptEditorDraftField<T> {
    const [field, setField] = React.useState({ value: initialValue, pristine: initialValue });
    const { value, pristine } = field;

    const setValue = React.useCallback((next: T) => {
        setField(current => Object.is(current.value, next) ? current : { ...current, value: next });
    }, []);

    const applyExternalValue = React.useCallback((next: T, options?: Readonly<{ preserveDirty?: boolean }>) => {
        setField(current => {
            const value = options?.preserveDirty === true && !Object.is(current.value, current.pristine)
                ? current.value : next;
            return Object.is(current.value, value) && Object.is(current.pristine, next)
                ? current : { value, pristine: next };
        });
    }, []);

    const setPristineValue = React.useCallback((next: T) => applyExternalValue(next), [applyExternalValue]);

    const acknowledgeValue = React.useCallback((saved: T, submitted: T = saved) => {
        setField(current => {
            const value = Object.is(current.value, submitted) ? saved : current.value;
            return Object.is(current.value, value) && Object.is(current.pristine, saved)
                ? current : { value, pristine: saved };
        });
    }, []);

    return React.useMemo(
        () => ({
            value,
            setValue,
            setPristineValue,
            applyExternalValue,
            acknowledgeValue,
            changed: !Object.is(value, pristine),
        }),
        [acknowledgeValue, applyExternalValue, pristine, setPristineValue, setValue, value],
    );
}
