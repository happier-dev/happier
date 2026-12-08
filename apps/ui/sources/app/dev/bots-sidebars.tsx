import * as React from 'react';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

const BotsSidebarsSpecimen = retryableLazy(() => import('@/components/dev/BotsSidebarsSpecimen'));

export default function BotsSidebarsDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><BotsSidebarsSpecimen /></React.Suspense>;
}
