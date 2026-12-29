import { useEffect, useState } from 'react';
import { defineUiSurface, Text, usePluginHostApi, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';

import { readQaOverview, type QaHomeOverview } from './overview.js';

function QaPage() {
    const hostApi = usePluginHostApi();
    const { active } = usePluginSurfaceActivity();
    const [overview, setOverview] = useState<QaHomeOverview>();

    useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const { signal } = controller;
        void readQaOverview([{ key: 'current', hostApi, checkouts: [] }], { active, signal }).then(([home]) => {
            if (!signal.aborted) setOverview(home);
        });
        return () => controller.abort();
    }, [active, hostApi]);

    return <Text value={overview && 'error' in overview.account ? 'QA overview unavailable' : 'QA overview'} />;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(QaPage);
