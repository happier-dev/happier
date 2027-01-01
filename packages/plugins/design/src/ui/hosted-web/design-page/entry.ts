import { createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { say, setDesignTranslations } from '../../designText.js';

async function openDesign() {
    const context = await createPluginUiRenderContext({ preferNewSessionRecord: true });
    setDesignTranslations(context.surface);
    document.documentElement.lang = context.surface.locale;
    document.querySelector('#status')!.textContent = say('plugins.design.ui.loadingDesignWork', 'Loading design work…');
    document.querySelector('#more')!.textContent = say('plugins.design.ui.loadMore', 'Load more');
    document.querySelector('#works')!.setAttribute('aria-label', say('plugins.design.ui.designWork', 'Design work'));
    document.querySelector('#work')!.setAttribute('aria-label', say('plugins.design.ui.selectedDesignWork', 'Selected design work'));
    // Loaded after the translations are set: Design's modules read their words while they load.
    const { mountDesignPage } = await import('../../mountDesignPage.js');
    await mountDesignPage(context);
}

if (typeof document !== 'undefined') void openDesign().catch(error => {
    const status = document.querySelector<HTMLElement>('#status')!;
    status.setAttribute('role', 'alert');
    status.setAttribute('aria-busy', 'false');
    status.textContent = error instanceof Error ? error.message : say('plugins.design.ui.designIsUnavailable', 'Design is unavailable.');
});
