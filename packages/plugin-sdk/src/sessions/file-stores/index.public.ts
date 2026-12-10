export { computeFileAppendWitness, computeFileBoundaryWitness, createStreamingFileAppendWitness, getFileBoundaryWitnessRanges, hashFileBoundaryWitness, readFileHandleRange, resumeStreamingFileAppendWitness, verifyFileAppendWitness } from '../fileStores/appendWitness.js';
export { createExternalSessionContentSearchControl, ExternalSessionContentSearchYield, prefilterExternalSessionContentPaths, searchExternalSessionContent } from '../fileStores/contentSearch.js';
export type { ContentPrefilterParams, ExternalSessionContentSearchControl, ExternalSessionContentSearchPageProgress } from '../fileStores/contentSearch.js';
export type { JsonlByteCursorV1 } from '../fileStores/boundedJsonlScanner.js';
export { MAX_SOURCE_DIAGNOSTIC_POSITIONS } from '../fileStores/boundedJsonlScanner.js';
export type { AgentAccountingJsonlState, AgentAccountingJsonlProjection } from '../fileStores/accountingJsonl.js';
export { readAgentAccountingJsonlSource, discoverAgentAccountingJsonlSource } from '../fileStores/accountingJsonl.js';
export type { JsonlForwardLine } from '../fileStores/index.js';
export type { JsonlParsedLine } from '../fileStores/index.js';
export type { JsonlScanBounds } from '../fileStores/index.js';
export type { JsonlScannerFileSystem } from '../fileStores/index.js';
export type { JsonlSessionFileDescriptor } from '../fileStores/index.js';
export type { JsonlSourceDiagnostic } from '../fileStores/index.js';
export type { SessionFileStoreDirSource } from '../fileStores/sessionDirResolver.js';
export type { SessionFileStoreHeaderDescriptor } from '../fileStores/index.js';
export type { SessionFileStoreProductDescriptor } from '../fileStores/index.js';
export type { SessionFileStoreResolution } from '../fileStores/index.js';
export type { SessionFileStoreResolutionInput } from '../fileStores/index.js';
export type { SessionFileStoreRootDescriptorV1 } from '../fileStores/sessionRootDescriptor.js';
export { crc32c } from '../fileStores/crc32c.js';
export { decodeIndexCursor } from '../fileStores/indexCursor.js';
export { decodeJsonlByteCursor } from '../fileStores/boundedJsonlScanner.js';
export { encodeIndexCursor } from '../fileStores/indexCursor.js';
export { encodeJsonlByteCursor } from '../fileStores/boundedJsonlScanner.js';
export { extractUserMessageText } from '../fileStores/records.js';
export { AGENT_UNSUPPORTED_CONTENT_TEXT, createExternalSessionUnsupportedTranscriptItem } from '../fileStores/records.js';
export { findNewestSessionFileInDir } from '../fileStores/files.js';
export { isBareSessionFileId } from '../fileStores/sessionFileNameCodec.js';
export { listSessionFileStoreRoots } from '../fileStores/sessionDirResolver.js';
export { parseDefaultSessionHeader } from '../fileStores/records.js';
export { parseSessionIdFromFileName } from '../fileStores/sessionFileNameCodec.js';
export { readJsonlAfterCursor } from '../fileStores/boundedJsonlScanner.js';
export { readJsonlFileBackwardPage } from '../fileStores/boundedJsonlScanner.js';
export { readJsonlFileForward } from '../fileStores/boundedJsonlScanner.js';
export { readJsonlFileForwardLines } from '../fileStores/boundedJsonlScanner.js';
export { readSessionIdFromFileHead } from '../fileStores/sessionFileNameCodec.js';
export { resolveSessionFileStoreDirs } from '../fileStores/sessionDirResolver.js';
export { resolveSessionFileStoreDirsSync } from '../fileStores/sessionDirResolver.js';
export { resolveSessionFileStoreLaunchEnvironment } from '../fileStores/sessionDirResolver.js';
export { readJsonlSessionLastActivityMs } from '../fileStores/boundedJsonlScanner.js';
export { scanJsonlSessionFile } from '../fileStores/boundedJsonlScanner.js';
export { sessionFileNameMatchesSessionId } from '../fileStores/sessionFileNameCodec.js';
export { scanJsonlTranscriptWindow } from '../fileStores/transcriptWindow.js';
export { hashExternalSessionTranscriptPrefix } from '../fileStores/transcriptPrefix.js';
export {
  foldPiV3SessionTree,
  isPiV3SessionFileRecord,
  isPiV3SessionJsonValue,
  projectPiV3SessionEntry,
  readPiV3TreeEntry,
  type PiV3SessionTreeEntry,
  type PiV3SessionTreeFold,
} from '../fileStores/piV3Session.js';

export {
  createOrderedChatBlobIndex,
  hashOrderedChatRecordPrefix,
  isOrderedChatSnapshotTailCurrent,
  OrderedChatBlobFormatError,
  pageOrderedChatRecords,
  projectOrderedChatBlobMessage,
  readAfterOrderedChatRecords,
  verifyOrderedChatRecordPrefix,
  type OrderedChatBlobMessage,
  type OrderedChatRecordSnapshot,
} from '../fileStores/orderedChatBlobs.js';
