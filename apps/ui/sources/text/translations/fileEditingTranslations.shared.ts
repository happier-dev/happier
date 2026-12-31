import { fileAiSuggestionsTranslations, fileAiSuggestionControls, fileNextEditTranslations } from './fileAiSuggestionsTranslations.shared';
// The file editor's states, conflict and compare choices, offline lines and phone keys (P4 U2/U3/U5/U6).
type Agent = { agent: string };
type Machine = { machine: string };
type Count = { count: number };
type FileName = { file: string | null };

const en = {
  aiSuggestions: { ...fileAiSuggestionsTranslations.en, ...fileAiSuggestionControls.en, ...fileNextEditTranslations.en },
  statusEditing: 'Editing',
  statusUnsaved: 'Unsaved',
  statusSaving: 'Saving',
  statusSaved: 'Saved',
  discardEdits: 'Discard edits',
  conflictByAgent: ({ agent }: Agent) => `${agent} changed this file.`,
  conflictOnDisk: 'This file changed on disk.',
  editsKept: 'Your edits are kept.',
  useMine: 'Use mine',
  useAgents: ({ agent }: Agent) => `Use ${agent}’s`,
  useTheirs: 'Use theirs',
  offline: 'Your edits are kept on this device; save when it’s back.',
  offlineSaving: 'Your edits are kept on this device and save when it’s back.',
  backOnline: ({ machine }: Machine) =>
    `${machine} is back. Your edits are ready to save.`,
  awaitingApproval: 'Waiting for approval to save. Your edits are kept.',
  saveFailed: 'Couldn’t save. Your edits are kept.',
  // An Agent asks to save, settle or drop the edits: the approval page, its cards and the editor's line.
  approval: {
    saveTitle: ({ file }: FileName) => file ? `Save your edits to ${file}` : 'Save your edits',
    saveSummary: 'Your edits replace the file on disk.',
    savedSummary: 'Your edits replaced the file on disk.',
    useMineTitle: ({ file }: FileName) => file ? `Use your version of ${file}` : 'Use your version',
    useMineSummary: 'The file changed on disk too. Your edits replace that version.',
    useTheirsTitle: ({ file }: FileName) => file ? `Use ${file} from disk` : 'Use the version on disk',
    useTheirsSummary: 'The version on disk replaces your unsaved edits in the editor.',
    discardTitle: ({ file }: FileName) => file ? `Discard your edits to ${file}` : 'Discard your edits',
    discardSummary: 'Your unsaved edits are lost. The file on disk stays as it is.',
    discardedSummary: 'Your unsaved edits were discarded. The file on disk stayed as it was.',
    changesOnDisk: 'What changes on disk',
    changesInEditor: 'What changes in your editor',
    diskToEdits: 'From the file on disk to your edits',
    editsToDisk: 'From your edits to the file on disk',
    changedSince: 'This file or your edits changed after the Agent asked. If you still want this, ask the Agent to try again.',
    notOpenHere: 'Your edits to this file aren’t open here. Open the file where you made them to see the change and decide.',
    refusedChangedSince: 'This file or your edits changed after the Agent asked, so nothing was done. Your edits are kept.',
  },
  draftNotStored: 'Your edits aren’t stored on this device. Save to keep them.',
  lineEndings: ({ ending }: { ending: string }) =>
    `Line endings will be saved as ${ending}.`,
  editsSetAside: 'Your edits were set aside',
  agentVersionReplaced: ({ agent }: Agent) => `${agent}’s version was replaced`,
  diskVersionReplaced: 'The version on disk was replaced',
  dismissNotice: 'Dismiss',
  placesDiffer: ({ count }: Count) =>
    count === 1 ? '1 place differs.' : `${count} places differ.`,
  useAllMine: 'Use all mine',
  useAllAgents: ({ agent }: Agent) => `Use all ${agent}’s`,
  useAllTheirs: 'Use all theirs',
  backToEditing: 'Back to editing',
  placeLine: ({ line }: { line: number }) => `Line ${line}`,
  placeLines: ({ start, end }: { start: number; end: number }) => `Lines ${start}–${end}`,
  onlyAgentChanged: ({ agent }: Agent) => `only ${agent} changed it`,
  onlyDiskChanged: 'only the version on disk changed it',
  yoursVsAgents: ({ agent }: Agent) => `yours vs ${agent}’s`,
  yoursVsDisk: 'yours vs the version on disk',
  usingAgents: ({ agent }: Agent) => `Using ${agent}’s`,
  usingTheirs: 'Using theirs',
  usingMine: 'Using mine',
  replacedLines: ({ count }: Count) =>
    count === 1 ? 'Replaced 1 line' : `Replaced ${count} lines`,
  addedLines: ({ count }: Count) =>
    count === 1 ? 'Added 1 line' : `Added ${count} lines`,
  removedLines: ({ count }: Count) =>
    count === 1 ? 'Removed 1 line' : `Removed ${count} lines`,
  youEditedThisChange: 'You edited this change',
  nextChange: 'Next change',
  previousChange: 'Previous change',
  changes: 'Changes',
  hideKeyboard: 'Hide keyboard',
  indent: 'Indent',
  outdent: 'Outdent',
  moveLeft: 'Move left',
  moveRight: 'Move right',
  insertText: ({ text }: { text: string }) => `Insert ${text}`,
  editorKeys: 'Editor keys',
  redo: 'Redo',
};

export type FileEditingTranslations = typeof en;

export const fileEditingTranslations: Pick<Record<
  | 'en'
  | 'ca'
  | 'de'
  | 'es'
  | 'fr'
  | 'it'
  | 'ja'
  | 'pl'
  | 'pt'
  | 'ru'
  | 'zh-Hans'
  | 'zh-Hant',
  FileEditingTranslations
>, 'en'> = {
  en,
};
