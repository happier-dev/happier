import { createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { mountDesignPage } from '../../mountDesignPage.js';

if (typeof document !== 'undefined') void createPluginUiRenderContext().then(mountDesignPage).catch(error => {
    const status = document.querySelector<HTMLElement>('#status')!;
    status.setAttribute('role', 'alert');
    status.setAttribute('aria-busy', 'false');
    status.textContent = error instanceof Error ? error.message : 'Design is unavailable.';
});
