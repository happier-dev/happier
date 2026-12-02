import { createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { isRecord } from '@happier-dev/plugin-sdk';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';

async function mount() {
    const form = document.querySelector<HTMLFormElement>('#preferences')!;
    const status = document.querySelector<HTMLElement>('#status')!;
    const retry = document.querySelector<HTMLButtonElement>('#retry')!;
    const widths = form.querySelector<HTMLInputElement>('[name="breakpoints"]')!;
    const include = form.querySelector<HTMLInputElement>('[name="include"]')!;
    const submit = form.querySelector<HTMLButtonElement>('button')!;

    function showError(error: unknown) {
        status.textContent = error instanceof Error ? error.message : 'Design preferences are unavailable.';
    }
    const { hostApi, signal } = await createPluginUiRenderContext();
    const options = { signal };
    async function load() {
        retry.hidden = true;
        try {
            const result = await hostApi.executeAction(DESIGN_ACTION_IDS.settings, {}, options);
            if (!isRecord(result) || !isRecord(result.preferences)) throw new Error('Design preferences are unavailable.');
            const { breakpoints, alwaysIncludePersonalBreakpoints } = result.preferences;
            widths.value = Array.isArray(breakpoints) ? breakpoints.join(', ') : '';
            include.checked = alwaysIncludePersonalBreakpoints === true;
            form.hidden = false;
            status.textContent = '';
        } catch (error) {
            showError(error);
            retry.hidden = false;
        }
    }
    retry.addEventListener('click', () => { void load(); }, options);
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (submit.disabled) return;
        const value = widths.value.trim();
        const breakpoints = value ? value.split(',').map(part => Number(part.trim())) : null;
        if (breakpoints?.some(width => !Number.isSafeInteger(width) || width < 1)
            || (breakpoints && new Set(breakpoints).size !== breakpoints.length)) {
            status.textContent = 'Enter different positive whole-number widths.';
            return;
        }
        submit.disabled = true;
        void hostApi.executeAction(DESIGN_ACTION_IDS.updateSettings, {
            breakpoints, alwaysIncludePersonalBreakpoints: include.checked,
        }, options).then(() => { status.textContent = 'Design preferences saved.'; }, showError)
            .finally(() => { submit.disabled = false; });
    }, options);
    await load();
}

if (typeof document !== 'undefined') void mount().catch(error => {
    document.querySelector<HTMLElement>('#status')!.textContent = error instanceof Error ? error.message : 'Design preferences are unavailable.';
});
