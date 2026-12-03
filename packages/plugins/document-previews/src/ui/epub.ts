import { previewEpub } from '../formats/epub.js';
import { defineDocumentPreviewSurface } from './DocumentPreview.js';

export const renderSurface = defineDocumentPreviewSurface('epub', previewEpub);
