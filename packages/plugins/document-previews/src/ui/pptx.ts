import { previewOffice } from '../formats/office.js';
import { defineDocumentPreviewSurface } from './DocumentPreview.js';

export const renderSurface = defineDocumentPreviewSurface('pptx', (archive, signal) =>
    previewOffice('pptx', archive, signal));
