import { mountDesignPage } from '../../mountDesignPage.js';

if (typeof document !== 'undefined') void mountDesignPage().catch(error => {
    document.querySelector<HTMLElement>('#status')!.textContent = error instanceof Error ? error.message : 'Design is unavailable.';
});
