import { Modal } from '@/modal';
import { t } from '@/text';

import {
  StorePublishSheet,
  type StorePublishSheetProps,
} from './StorePublishSheet';

/**
 * Opens Publish to Store as the large question-headed card over the item (a bottom sheet on a phone). The kind's owner
 * supplies the frozen publication; the share sheet is the usual way in.
 */
export function showStorePublishSheet(
  props: Omit<StorePublishSheetProps, 'onClose' | 'setChrome'>,
): void {
  Modal.show({
    component: StorePublishSheet,
    props,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      title: t('capabilities.store.community.publish.title'),
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: { size: 'lg' },
      testID: 'store.publish.modal',
    },
    closeOnBackdrop: false,
  });
}
