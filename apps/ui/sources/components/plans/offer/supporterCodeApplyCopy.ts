import { t } from '@/text';

export function supporterCodeApplyError(errorCode: string): string {
    switch (errorCode) {
        case 'invalid_parameters':
        case 'supporter_code_invalid': return t('planSurface.codeInvalid');
        case 'supporter_code_not_found': return t('planSurface.codeNotFound');
        case 'supporter_code_revoked': return t('planSurface.codeRevoked');
        case 'supporter_code_conflict': return t('planSurface.codeConflict');
        case 'supporter_code_in_use': return t('planSurface.codeInUse');
        case 'supporter_code_unsupported': return t('planSurface.codeUnsupported');
        default: return t('planSurface.checkFailed');
    }
}
