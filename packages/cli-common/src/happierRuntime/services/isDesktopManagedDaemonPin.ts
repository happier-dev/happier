import type { HappierService } from '../types.js';

export function isDesktopManagedDaemonPin(service: HappierService): boolean {
    return service.targetMode === 'pinned' && service.managedBy === 'desktop';
}
