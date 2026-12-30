import type { BrowserTabGroupStatus } from './tabGroupStatus.js';

/** Public boundary of the browser extension's JavaScript popup. */
type PopupTabGroup = {
  key: string;
  sessionId: string | null;
  sessionServerId?: string;
  label: string;
  count: number;
  color: string;
  status: BrowserTabGroupStatus;
  activity: string;
  skippedCount: number;
};

type PopupNotice = {
  tone: 'amber' | 'error';
  title: string;
  body: string;
  actionLabel: string;
  tabId?: number;
  groupKey?: string;
};

type PopupViewModel = {
  mode: 'offline' | 'capture_only' | 'empty' | 'groups';
  connected: boolean;
  connecting: boolean;
  supportsCdpAutomation: boolean;
  connectionText: string;
  captureDisabled: boolean;
  privacyText: string;
  notices: PopupNotice[];
  groups: PopupTabGroup[];
  canDetachAll: boolean;
  consoleErrorCount: number;
  agentPointerVisible: boolean;
  destination: 'side_chat' | 'active_session';
  activeSessionLabel: string;
};

export function presentTabGroups(groups: unknown, now?: number): PopupTabGroup[];

export function setupCommand(extensionId: string): string;

export function derivePopupViewModel(
  status: unknown,
  ui?: { destination?: unknown; now?: number } | null,
): PopupViewModel;

export function resolveDestinationOptions(
  vm: Pick<PopupViewModel, 'groups' | 'activeSessionLabel'> | null | undefined,
): Array<{ value: string; sessionId: string; label: string }>;
