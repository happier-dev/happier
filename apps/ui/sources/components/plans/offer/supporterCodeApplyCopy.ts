import type { SupporterCodeApplyResult } from '@/sync/domains/purchases/purchaseFlow';
import { t } from '@/text';

/** What a person reads after pasting a supporter code; null once it applied. One wording for every paste field. */
export function supporterCodeApplyError(result: SupporterCodeApplyResult): string | null {
    switch (result) {
        case 'applied': return null;
        case 'invalid': return t('planSurface.codeInvalid');
        case 'not_found': return t('planSurface.codeNotFound');
        case 'conflict': return t('planSurface.codeConflict');
        case 'failed': return t('planSurface.checkFailed');
    }
}
