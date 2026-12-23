type FillableField = Readonly<{ fill(value: string): Promise<void> }>;

/** Fill a credential. Playwright's own failure quotes the typed value in its message, call log and stack. */
export async function fillSecretField(field: FillableField, value: string, name: string): Promise<void> {
    try {
        await field.fill(value);
    } catch (error) {
        throw new Error(`Could not fill ${name} (${error instanceof Error ? error.name : 'unknown'})`);
    }
}
