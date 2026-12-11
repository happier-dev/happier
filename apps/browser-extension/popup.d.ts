/** Public boundary of the browser extension's JavaScript popup. */
type PopupTabGroup = {
  key: string;
  sessionId: string | null;
  label: string;
  count: number;
  color: string;
  status: 'idle' | 'working' | 'paused' | 'skipped';
  activity: string;
  skippedCount: number;
};

type PopupNotice = {
  tone: 'amber' | 'error';
  title: string;
  body: string;
  actionLabel: string;
  tabId: number | null;
};

type PopupViewModel = {
  mode: 'offline' | 'capture_only' | 'empty' | 'groups';
  connected: boolean;
  supportsCdpAutomation: boolean;
  connectionText: string;
  captureDisabled: boolean;
  privacyText: string;
  notice: PopupNotice | null;
  groups: PopupTabGroup[];
  attachedCount: number;
  consoleErrorCount: number;
  destination: 'side_chat' | 'active_session';
  activeSessionLabel: string;
};

export function groupAttachedTabs(attachedTabs: unknown): PopupTabGroup[];

export function derivePopupViewModel(
  status: unknown,
  ui?: { destination?: unknown } | null,
): PopupViewModel;

export function resolveDestinationOptions(
  vm: Pick<PopupViewModel, 'groups' | 'activeSessionLabel'> | null | undefined,
): Array<{ value: string; sessionId: string; label: string }>;
