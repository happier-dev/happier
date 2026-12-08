import { previewOffice } from '../formats/office.js';
import { defineDocumentPreviewSurface } from './DocumentPreview.js';

export const renderSurface = defineDocumentPreviewSurface('docx', (archive, signal) =>
    previewOffice('docx', archive, signal));
