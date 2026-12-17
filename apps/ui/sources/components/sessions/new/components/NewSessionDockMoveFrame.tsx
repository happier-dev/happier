import * as React from 'react';

import type { NewSessionDockMoveFrameProps } from './newSessionDockMove';

/** Only a desktop web dock moves (`NewSessionDockMoveFrame.web`); elsewhere it keeps its seat. */
export function NewSessionDockMoveFrame(props: NewSessionDockMoveFrameProps): React.ReactNode {
    return props.children;
}
