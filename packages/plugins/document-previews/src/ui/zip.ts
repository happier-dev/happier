import { previewZip } from '../formats/zip.js';
import { ArchiveTree } from './ArchiveTree.js';
import { defineDocumentPreviewSurface } from './DocumentPreview.js';

export const renderSurface = defineDocumentPreviewSurface('zip', previewZip, ArchiveTree);
