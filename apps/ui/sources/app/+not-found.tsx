import { useRouter } from 'expo-router';

import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { t } from '@/text';

export default function NotFoundRoute() {
    const router = useRouter();
    return (
        <PageFrame>
            <EmptyState
                layout="page"
                namesPage
                title={t('navigation.pageNotFound')}
                primaryAction={{
                    label: t('common.home'),
                    onPress: () => router.replace('/'),
                }}
                testID="app-not-found"
            />
        </PageFrame>
    );
}
