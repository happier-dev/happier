import { Modal } from '@/modal';
import { t } from '@/text';

import {
  StoreReportSheet,
  type StoreReportSheetProps,
} from './StoreReportSheet';

/** Opens Report as the question-headed card over the listing (a bottom sheet on a phone). */
export function showStoreReportSheet(
  props: Omit<StoreReportSheetProps, 'onClose' | 'setChrome'>,
): void {
  Modal.show({
    component: StoreReportSheet,
    props,
    chrome: {
      kind: 'card',
      header: 'question',
      title: t('capabilities.store.community.report.title', {
        name: props.name,
      }),
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: { size: 'md' },
      testID: 'store.report.modal',
    },
  });
}
