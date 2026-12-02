/** Mounts the Project's Design tab into the plugin's hosted page; unmounts when the page's signal aborts. */
import { createRoot } from 'react-dom/client';

import { ProjectDesignPage, type ProjectDesignPageProps } from './ProjectDesignPage.js';

export function mountProjectDesignPage(input: ProjectDesignPageProps & Readonly<{ element: HTMLElement }>): () => void {
    const { element, ...props } = input;
    const root = createRoot(element);
    root.render(<ProjectDesignPage {...props} />);
    let mounted = true;
    const unmount = () => { if (mounted) { mounted = false; root.unmount(); } };
    props.signal.addEventListener('abort', unmount, { once: true });
    return unmount;
}
