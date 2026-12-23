import { HappierSurfaceStateFrame } from '@happier-dev/plugin-ui/presentation';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { t } from '@/text';

/** An address that names no page: says so and offers Home. */
export function PageNotFound(props: Readonly<{ onHome: () => void; testID: string }>) {
    return (
        // Centred in the page like a page that could not load (the shared state frame), not held at the column's top.
        <PageFrame style={{ flex: 1 }}>
            <HappierSurfaceStateFrame>
                <EmptyState
                    layout="page"
                    namesPage
                    title={t('navigation.pageNotFound')}
                    primaryAction={{ label: t('common.home'), onPress: props.onHome }}
                    testID={props.testID}
                />
            </HappierSurfaceStateFrame>
        </PageFrame>
    );
}
