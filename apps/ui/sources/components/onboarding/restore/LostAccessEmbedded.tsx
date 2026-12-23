import * as React from 'react';

import { LostAccessView } from '@/components/account/restore/LostAccessView';

export const LostAccessEmbedded = React.memo(function LostAccessEmbedded(props: Readonly<{ onStartNew: () => void }>) {
    return <LostAccessView returnTo="/" onStartNew={props.onStartNew} />;
});
