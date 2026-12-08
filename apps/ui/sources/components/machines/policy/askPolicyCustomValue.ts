import { Modal } from '@/modal';
import { t } from '@/text';

/** What a policy select's "Custom…" asks, and how the answer reads in the value's own unit and range (R43). */
export type PolicyCustomValue<T> = Readonly<{
    title: string;
    body: string;
    invalid: string;
    defaultValue: string;
    /** The entered value, or null when it is not one this policy value can hold. */
    parse: (raw: string) => T | null;
}>;

/** Asks for a custom value. Null when the prompt is dismissed, or the answer is refused (which it says). */
export async function askPolicyCustomValue<T>(custom: PolicyCustomValue<T>): Promise<T | null> {
    const raw = await Modal.prompt(custom.title, custom.body, { defaultValue: custom.defaultValue, confirmText: t('common.save') });
    if (raw === null) return null;
    const value = custom.parse(raw);
    if (value === null) Modal.alert(custom.title, custom.invalid);
    return value;
}
