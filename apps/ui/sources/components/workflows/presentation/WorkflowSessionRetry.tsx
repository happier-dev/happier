import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

import type { workflowSessionMenuState } from './workflowSessionChoice';

export function WorkflowSessionRetry(props: Readonly<{
    item: NonNullable<ReturnType<typeof workflowSessionMenuState>['retryItem']>;
    onRetry: () => void;
}>) {
    return <SurfaceStateCard size="line" kind="error" testID={props.item.id}
        title={props.item.title} action={{ label: props.item.subtitle, onPress: props.onRetry }} />;
}
