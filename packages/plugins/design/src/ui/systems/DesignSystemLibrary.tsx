import { useMemo, useState, type ReactNode } from 'react';
import { useFirstSeen } from '../editor/useFirstSeen.js';
import { designLibraryBlockDetail, designLibraryCategories } from '../designLibraryCategories.js';
import type { DesignSystemSnapshot } from '../../artifacts/projectDesignPrompt.js';
import { designLibraryPreviews } from '../editor/designLibraryPreviews.js';
import { say } from '../designText.js';

export function DesignSystemLibrary({ document, mode }: Readonly<{
    document: DesignSystemSnapshot;
    mode: 'light' | 'dark';
}>) {
    const categories = useMemo(() => designLibraryCategories(designLibraryPreviews(document, 120, mode)), [document, mode]);
    return (
        <section aria-label={say('plugins.design.ui.componentLibrary', 'Component library')}>
            {categories.size === 0 ? <p className="dce-hint">{say('plugins.design.ui.noComponentsYet', 'No components yet')}</p> : null}
            {[...categories].map(([category, blocks]) => (
                <section key={category} className="dss-rule">
                    <div className="rh"><b>{category}</b></div>
                    {blocks.map(block => (
                        <div key={block.id} className="dss-facts">
                            <div className="f"><b>{block.title}</b><span>{designLibraryBlockDetail(block.revision, block.parameterCount)}</span></div>
                            <LibraryPreview>{block.preview}</LibraryPreview>
                        </div>
                    ))}
                </section>
            ))}
        </section>
    );
}

function LibraryPreview({ children }: { children: ReactNode }) {
    const [seen, setSeen] = useState(false);
    const ref = useFirstSeen(() => setSeen(true));
    return <div ref={ref} aria-hidden style={{ minHeight: 120 }}>{seen ? children : null}</div>;
}
