import { ICON_REGISTRY, type IconName } from './iconRegistry.generated';

export function asIconName(value: string | null | undefined): IconName | undefined {
    return value != null && Object.hasOwn(ICON_REGISTRY, value) ? value as IconName : undefined;
}
