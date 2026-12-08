import type { ReactElement } from 'react';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/plugin-sdk/ui';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { ErrorState } from './State.js';

export type PassiveDocumentProps = Readonly<{
    title: string;
    bundle: ArtifactHtmlBundleV1;
    testID?: string;
}>;

/** Present the already-read bundle in the mounted Files host's passive document frame. */
export function PassiveDocument(props: PassiveDocumentProps): ReactElement {
    const host = useOptionalPluginUiPresentationHost();
    return <>{host?.renderPassiveDocument?.(props) ?? <ErrorState
        title="Preview unavailable" kind="unavailable" testID={props.testID}
    />}</>;
}
