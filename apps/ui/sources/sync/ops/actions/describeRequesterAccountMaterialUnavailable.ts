import { t } from '@/text';

export function describeRequesterAccountMaterialUnavailable(machine?: string | null): string {
    return t('errors.requesterAccountMaterialUnavailable', {
        machine: machine ?? t('machines.sharing.accessClass.thisMachine'),
    });
}
