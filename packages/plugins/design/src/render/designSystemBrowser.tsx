import { createRoot } from 'react-dom/client';

import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';

import { readDesignSystemSnapshot } from '../artifacts/projectDesignPrompt.js';
import { isDesignPhoneWidth } from '../ui/designAppearance.js';
import { DesignSystemsSurface, SavedDesignSystemPreview } from '../ui/systems/SavedDesignSystemPreview.js';

const designSystemBrowser: ArtifactReadOnlyViewerV1 = {
    label: 'Design system',
    mount(root, { body, title, signal }) {
        if (signal.aborted || !body) return null;
        const document = readDesignSystemSnapshot(body.kind === 'text' ? body.text : body);
        const view = root.ownerDocument.defaultView;
        if (!view) return null;

        const mount = root.ownerDocument.createElement('div');
        mount.style.cssText = 'height:100%;min-width:0;width:100%;';
        root.replaceChildren(mount);
        const reactRoot = createRoot(mount);
        let compact: boolean | undefined;
        let hostMode: 'light' | 'dark' | undefined;
        const render = () => {
            const phone = isDesignPhoneWidth(mount.clientWidth || view.innerWidth);
            const initialMode = view.getComputedStyle(root).colorScheme === 'dark' ? 'dark' : 'light';
            if (phone === compact && initialMode === hostMode) return;
            compact = phone;
            hostMode = initialMode;
            reactRoot.render(<DesignSystemsSurface phone={phone}>
                <SavedDesignSystemPreview document={document} title={title} signal={signal} phone={phone} initialMode={initialMode} />
            </DesignSystemsSurface>);
        };
        render();
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(render);
        resize?.observe(mount);
        // The app host updates the viewer's inline color scheme without remounting it.
        const appearance = new MutationObserver(render);
        appearance.observe(root, { attributes: true, attributeFilter: ['style'] });

        return () => {
            appearance.disconnect();
            resize?.disconnect();
            reactRoot.unmount();
            mount.remove();
        };
    },
};

export default designSystemBrowser;
