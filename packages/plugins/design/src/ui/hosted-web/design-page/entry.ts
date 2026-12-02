import { createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { mountDesignPage } from '../../mountDesignPage.js';

if (typeof document !== 'undefined') void createPluginUiRenderContext().then(mountDesignPage).catch(error => {
    document.querySelector<HTMLElement>('#status')!.textContent = error instanceof Error ? error.message : 'Design is unavailable.';
});
