import type * as React from 'react';

import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

/** The phone's full-height Personalize sheet: its own head in the content, Skip · Back · Next in the frame's footer. */
export function personalizeSheetChrome(footer?: React.ReactNode): CustomModalChromeCardConfig {
    return {
        kind: 'card',
        header: 'none',
        title: t('personalize.flowTitle'),
        phonePresentation: 'sheet',
        scrollHost: 'body',
        testID: 'personalize-sheet.modal',
        ...(footer === undefined ? {} : { footer }),
    };
}
