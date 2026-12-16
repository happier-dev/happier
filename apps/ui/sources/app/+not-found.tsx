import { useRouter } from 'expo-router';

import { PageNotFound } from '@/components/navigation/PageNotFound';

export default function NotFoundRoute() {
    const router = useRouter();
    return <PageNotFound testID="app-not-found" onHome={() => router.replace('/')} />;
}
