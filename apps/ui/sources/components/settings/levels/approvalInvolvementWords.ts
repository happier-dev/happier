import type { ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';

import { t, type TranslationKeyNoParams } from '@/text';

const LABELS: Readonly<Record<ApprovalInvolvementV1, TranslationKeyNoParams>> = {
    ask: 'leveledSettings.involvement.ask',
    imp: 'leveledSettings.involvement.imp',
    own: 'leveledSettings.involvement.own',
};

export const approvalInvolvementWords = {
    field: (value: ApprovalInvolvementV1): string => t(LABELS[value]),
};
