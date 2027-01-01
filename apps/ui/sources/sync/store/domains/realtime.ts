import type { StoreSet } from './_shared';
import type { AppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { HomeAdmissionVerdict } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import type { ApiSocketStatus } from '@/sync/api/session/apiSocket';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  createAccountSettingsIdleStatus,
  isAccountSettingsSyncAttentionStatus,
  type AccountSettingsSyncStatus,
} from '@/sync/domains/settings/accountSettingsSyncStatus';

/** The applied Home's socket status, as `apiSocket` publishes it (`paused` = an intentional visibility pause). */
export type SocketStatus = ApiSocketStatus;

export type SyncError = {
  message: string;
  retryable: boolean;
  kind: 'auth' | 'config' | 'network' | 'server' | 'unknown';
  at: number;
  serverId?: string;
  /** Present for socket lifecycle errors; ordinary sync-operation failures omit it. */
  source?: 'socket';
  failuresCount?: number;
  nextRetryAt?: number;
} | null;

export type NativeUpdateStatus = { available: boolean; updateUrl?: string } | null;

/**
 * The supervisor's `shutting_down` teardown phase is deliberately absent: it describes what WE are doing, not the
 * server, and it is resolved away by `bindManagedConnectionStateToRealtimeStore` before it can reach a connection
 * indicator. Omitting it here makes that invariant compiler-enforced rather than conventional.
 */
export type EndpointConnectivityStatus = 'idle' | 'offline' | 'connecting' | 'online' | 'auth_failed';

export type EndpointConnectivitySnapshot = Readonly<{
  status: EndpointConnectivityStatus;
  /** `connecting` only because we restarted supervision of an online endpoint: no evidence about the Home. */
  onlineRetained?: boolean;
  reason: string | null;
  attempt: number;
  nextRetryAt: number | null;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
  lastErrorMessage: string | null;
}>;

export type HomeAdmissionSnapshot = Readonly<{
  target: Pick<AppliedActiveServerSnapshot, 'serverId' | 'serverUrl' | 'generation'>;
  verdict: HomeAdmissionVerdict;
}>;

export type RealtimeDomain = {
  homeAdmission: HomeAdmissionSnapshot | null;
  setHomeAdmission: (snapshot: HomeAdmissionSnapshot | null) => void;
  socketStatus: SocketStatus;
  socketLastConnectedAt: number | null;
  socketLastDisconnectedAt: number | null;
  socketLastError: string | null;
  socketLastErrorAt: number | null;
  syncError: SyncError;
  accountSettingsSyncStatus: AccountSettingsSyncStatus;
  lastSyncAt: number | null;
  endpointStatus: EndpointConnectivityStatus;
  endpointOnlineRetained: boolean;
  endpointReason: string | null;
  endpointAttempt: number;
  endpointNextRetryAt: number | null;
  endpointLastConnectedAt: number | null;
  endpointLastDisconnectedAt: number | null;
  endpointLastErrorMessage: string | null;
  nativeUpdateStatus: NativeUpdateStatus;
  applyNativeUpdateStatus: (status: NativeUpdateStatus) => void;
  setSocketStatus: (status: SocketStatus) => void;
  setSocketError: (message: string | null) => void;
  setSyncError: (error: SyncError) => void;
  clearSyncError: () => void;
  setAccountSettingsSyncStatus: (status: AccountSettingsSyncStatus) => void;
  resetAccountSettingsSyncStatus: () => void;
  setLastSyncAt: (ts: number) => void;
  setEndpointConnectivity: (snapshot: EndpointConnectivitySnapshot) => void;
  resetEndpointConnectivity: () => void;
};

export function createRealtimeDomain<S extends RealtimeDomain>({
  set,
}: {
  set: StoreSet<S>;
}): RealtimeDomain {
  const setSyncError = (error: SyncError) => set((state) =>
    sameStrictJsonValue(state.syncError, error) ? state : { ...state, syncError: error });
  const setEndpointConnectivity = (snapshot: EndpointConnectivitySnapshot) => set((state) => {
    const endpointOnlineRetained = snapshot.onlineRetained === true;
    if (state.endpointStatus === snapshot.status
      && state.endpointOnlineRetained === endpointOnlineRetained
      && state.endpointReason === snapshot.reason
      && state.endpointAttempt === snapshot.attempt
      && state.endpointNextRetryAt === snapshot.nextRetryAt
      && state.endpointLastConnectedAt === snapshot.lastConnectedAt
      && state.endpointLastDisconnectedAt === snapshot.lastDisconnectedAt
      && state.endpointLastErrorMessage === snapshot.lastErrorMessage) return state;
    return { ...state,
      endpointStatus: snapshot.status,
      endpointOnlineRetained,
      endpointReason: snapshot.reason,
      endpointAttempt: snapshot.attempt,
      endpointNextRetryAt: snapshot.nextRetryAt,
      endpointLastConnectedAt: snapshot.lastConnectedAt,
      endpointLastDisconnectedAt: snapshot.lastDisconnectedAt,
      endpointLastErrorMessage: snapshot.lastErrorMessage,
    };
  });
  return {
    homeAdmission: null,
    setHomeAdmission: (homeAdmission) => set((state) =>
      state.homeAdmission === homeAdmission ? state : { ...state, homeAdmission }),
    socketStatus: 'disconnected',
    socketLastConnectedAt: null,
    socketLastDisconnectedAt: null,
    socketLastError: null,
    socketLastErrorAt: null,
    syncError: null,
    accountSettingsSyncStatus: createAccountSettingsIdleStatus(),
    lastSyncAt: null,
    endpointStatus: 'idle',
    endpointOnlineRetained: false,
    endpointReason: null,
    endpointAttempt: 0,
    endpointNextRetryAt: null,
    endpointLastConnectedAt: null,
    endpointLastDisconnectedAt: null,
    endpointLastErrorMessage: null,
    nativeUpdateStatus: null,
    applyNativeUpdateStatus: (status) =>
      set((state) => sameStrictJsonValue(state.nativeUpdateStatus, status) ? state : ({
        ...state,
        nativeUpdateStatus: status,
      })),
    setSocketStatus: (status) =>
      set((state) => {
        if (state.socketStatus === status
          && (status !== 'connected' || (state.socketLastError === null && state.socketLastErrorAt === null))) return state;
        const now = Date.now();
        const updates: Partial<RealtimeDomain> = { socketStatus: status };

        // Update timestamp based on status
        if (status === 'connected') {
          updates.socketLastConnectedAt = now;
          updates.socketLastError = null;
          updates.socketLastErrorAt = null;
        } else if (status === 'disconnected' || status === 'error') {
          updates.socketLastDisconnectedAt = now;
        }

        return {
          ...state,
          ...updates,
        };
      }),
    setSocketError: (message) =>
      set((state) => {
        if (!message) {
          if (state.socketLastError === null && state.socketLastErrorAt === null) return state;
          return {
            ...state,
            socketLastError: null,
            socketLastErrorAt: null,
          };
        }
        return {
          ...state,
          socketLastError: message,
          socketLastErrorAt: Date.now(),
        };
      }),
    setSyncError,
    clearSyncError: () => setSyncError(null),
    setAccountSettingsSyncStatus: (status) => set((state) => {
      const lastSyncedAt = state.accountSettingsSyncStatus.lastSyncedAt;
      const next = lastSyncedAt != null && isAccountSettingsSyncAttentionStatus(status)
        ? { ...status, lastSyncedAt } : status;
      return sameStrictJsonValue(state.accountSettingsSyncStatus, next) ? state : { ...state, accountSettingsSyncStatus: next };
    }),
    resetAccountSettingsSyncStatus: () => set((state) => state.accountSettingsSyncStatus.state === 'idle'
      && state.accountSettingsSyncStatus.lastSyncedAt === null ? state
      : { ...state, accountSettingsSyncStatus: createAccountSettingsIdleStatus() }),
    setLastSyncAt: (ts) => set((state) => state.lastSyncAt === ts ? state : { ...state, lastSyncAt: ts }),
    setEndpointConnectivity,
    resetEndpointConnectivity: () => setEndpointConnectivity({
      status: 'idle', reason: null, attempt: 0, nextRetryAt: null,
      lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null,
    }),
  };
}
