import * as React from 'react';

import { Modal } from '@/modal';
import { t } from '@/text';

import type { AttachmentFilePickerHandle, AttachmentFilePickerProps } from './AttachmentFilePicker.types';
import { nativePickFiles } from '@/utils/files/nativePickFiles';
import { nativePickImages } from '@/utils/files/nativePickImages';

export const AttachmentFilePicker = React.forwardRef<AttachmentFilePickerHandle, AttachmentFilePickerProps>(
    function AttachmentFilePicker(props, ref) {
        const onPickedRef = React.useRef(props.onAttachmentsPicked);
        onPickedRef.current = props.onAttachmentsPicked;

        const openFiles = React.useCallback(() => {
            void nativePickFiles({ multiple: props.multiple }).then(
                picked => { if (picked.length > 0) onPickedRef.current(picked); },
                () => Modal.alert(t('common.addFile'), t('errors.tryAgain')),
            );
        }, [props.multiple]);

        const openImages = React.useCallback(() => {
            void nativePickImages({
                multiple: props.multiple,
                onPermissionDenied: () => Modal.alert(t('status.permissionRequired'), t('common.addImage')),
            }).then(
                picked => { if (picked.length > 0) onPickedRef.current(picked); },
                () => Modal.alert(t('common.addImage'), t('errors.tryAgain')),
            );
        }, [props.multiple]);

        const takePhoto = React.useCallback(() => {
            void nativePickImages({
                source: 'camera',
                onPermissionDenied: () => Modal.alert(t('status.permissionRequired'), t('common.cameraPermissionForPhoto')),
            }).then(
                picked => { if (picked.length > 0) onPickedRef.current(picked); },
                () => Modal.alert(t('common.error'), t('common.takePhotoFailed')),
            );
        }, []);

        const open = openFiles;

        React.useImperativeHandle(ref, () => ({ open, openFiles, openImages, takePhoto }), [open, openFiles, openImages, takePhoto]);

        return null;
    }
);
