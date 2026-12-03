/** Mounts the Project's Design tab into the plugin's hosted page; unmounts when the page's signal aborts. */
import { createRoot } from 'react-dom/client';

import { useDesignAppearance, type DesignAppearanceSource } from '../designAppearance.js';
import { ProjectDesignPage, type ProjectDesignPageProps } from './ProjectDesignPage.js';

type MountedProjectDesignPageProps = Omit<ProjectDesignPageProps, 'phone' | 'mode'> & Readonly<{ appearance: DesignAppearanceSource }>;

/** The tab composes for the host's current appearance: a theme switch or a resize re-renders it in place. */
function MountedProjectDesignPage({ appearance, ...props }: MountedProjectDesignPageProps) {
    const { phone, mode } = useDesignAppearance(appearance);
    return <ProjectDesignPage {...props} phone={phone} mode={mode} />;
}

export function mountProjectDesignPage(input: MountedProjectDesignPageProps & Readonly<{ element: HTMLElement }>): () => void {
    const { element, ...props } = input;
    const root = createRoot(element);
    root.render(<MountedProjectDesignPage {...props} />);
    let mounted = true;
    const unmount = () => { if (mounted) { mounted = false; root.unmount(); } };
    props.signal.addEventListener('abort', unmount, { once: true });
    return unmount;
}
