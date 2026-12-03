import { previewOffice } from '../formats/office.js';
import { defineDocumentPreviewSurface } from './DocumentPreview.js';

export const renderSurface = defineDocumentPreviewSurface('xlsx', (archive, signal) =>
    previewOffice('xlsx', archive, signal));
