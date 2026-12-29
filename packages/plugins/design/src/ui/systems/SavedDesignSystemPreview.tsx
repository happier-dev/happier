import { useMemo, type ComponentProps, type ReactNode } from 'react';

import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignSoulPreview, type DesignSoulPreviewProps } from './DesignSoulPreview.js';
import { DesignSystemLibrary } from './DesignSystemLibrary.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { savedDesignSystemOutcome } from './designSystemsModel.js';

export function DesignSystemsSurface({ phone, children }: Readonly<{ phone: boolean; children: ReactNode }>) {
    return (
        <div className={`dce dss${phone ? ' ph' : ''}`}>
            <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS} />
            {children}
        </div>
    );
}

export function SavedDesignSystemPreview({ document, ...props }: Readonly<
    Pick<DesignSoulPreviewProps, 'title' | 'executeAction' | 'presentFailure' | 'signal' | 'phone' | 'initialMode' | 'initialTab' | 'mainPage' | 'notice' | 'onBack' | 'onShare' | 'onDuplicate' | 'onComment'> & {
        document: ComponentProps<typeof DesignSystemLibrary>['document'];
    }
>) {
    const outcome = useMemo(() => savedDesignSystemOutcome(document.system), [document.system]);
    return <DesignSoulPreview {...props} outcome={outcome}
        renderComponents={mode => <DesignSystemLibrary document={document} mode={mode} />} />;
}
