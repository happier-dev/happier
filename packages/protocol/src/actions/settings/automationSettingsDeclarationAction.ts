import { AutomationV3SettingsSchema, type AutomationV3Settings, type AutomationV3SettingsUpdateRequest } from '../../automations/automationApiV3.js';

export type AutomationSettingsDeclarationOwner = Readonly<{
    read(): Promise<unknown>;
    /** Stores the named settings and returns the whole record. */
    write(settings: AutomationV3SettingsUpdateRequest): Promise<unknown>;
}>;

function refuse(errorCode: string) {
    return { ok: false as const, errorCode, error: errorCode };
}

/** Account-scoped Automation policy remains on its server owner, outside private Account preferences. */
export async function executeAutomationSettingDeclaration(input: Readonly<{
    actionId: 'settings.get' | 'settings.set';
    anchor: string;
    field: keyof AutomationV3Settings;
    value?: unknown;
    owner: AutomationSettingsDeclarationOwner;
    signal?: AbortSignal;
    isCurrent(): boolean | Promise<boolean>;
}>) {
    const isCurrent = async () => {
        input.signal?.throwIfAborted();
        const current = await input.isCurrent();
        input.signal?.throwIfAborted();
        return current;
    };
    if (!await isCurrent()) return refuse('setting_not_bound');
    let stored: unknown;
    if (input.actionId === 'settings.get') {
        stored = await input.owner.read();
    } else {
        const value = AutomationV3SettingsSchema.shape[input.field].safeParse(input.value);
        if (!value.success) return refuse('invalid_setting_value');
        // Only this setting: writing back the others would undo a save that overlaps this one.
        stored = await input.owner.write({ [input.field]: value.data });
    }
    if (!await isCurrent()) return refuse('setting_not_bound');
    return { anchor: input.anchor, value: AutomationV3SettingsSchema.parse(stored)[input.field] };
}
