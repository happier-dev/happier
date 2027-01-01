import type { BrowserFocusedCredentialTargetV1 } from '@happier-dev/protocol/browser/automation/v1';
import type {
  BrowserAutomationActionKindV1,
  BrowserAutomationActionStatusV1,
  BrowserAutomationErrorCodeV1,
  BrowserAutomationFidelityV1,
  BrowserSemanticAdapterKindV1,
  BrowserActiveTargetV1,
  BrowserInteractionResultV1,
} from '@happier-dev/protocol';
import type { BrowserAutomationActionInputV1, BrowserAutomationSecretFillRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { ConfidentialSecretFillTarget } from '../../../surfaces/confidentialSecretFill';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import type { BrowserCommandScope } from '../../control/types';

export type BrowserConfidentialFillPreparation = ConfidentialSecretFillTarget | Extract<SecretFillSettlementV1, { status: 'refused' }>;

/** Workflow leaves arrive without a page pin; the service supplies it before execution. CLI-local reads may remain unbound. */
export type BrowserAutomationExecutionRequest = BrowserAutomationActionInputV1;

/**
 * The leaf result a browser automation adapter produces for a single action. The
 * automation action runtime (`actions.ts`) wraps this into the full protocol
 * `BrowserAutomationActionResultV1` + timeline entry, applying navigation/epoch
 * accounting and redaction. Adapters only describe the outcome of the CDP/stream
 * boundary — they never own lease/timeline state.
 */
export type BrowserAutomationAdapterExecuteResult = Readonly<{
  status: BrowserAutomationActionStatusV1;
  fidelity: BrowserAutomationFidelityV1;
  trustedInput: boolean;
  errorCode?: BrowserAutomationErrorCodeV1;
  resultSummary?: Readonly<Record<string, unknown>>;
  protectedOperand?: true;
  protectedFieldLocator?: string;
  interactionResult?: BrowserInteractionResultV1;
  diagnostics?: Readonly<Record<string, unknown>>;
  /** Acknowledged input drain/cleanup, not a promise to undo already-dispatched effects. */
  interruptionCompletion?: 'stopped' | 'uncertain';
}>;

export type BrowserAutomationAdapterExecutionContext = BrowserCommandScope & Readonly<{
  onActiveTarget?: (target: BrowserActiveTargetV1) => void;
}>;

export type BrowserAutomationAdapter = Readonly<{
  adapterKind: BrowserSemanticAdapterKindV1;
  /** Release physical viewer input when its existing custody owner closes or yields control. */
  releaseInput?(view: Readonly<{ browserSessionId: string; viewId: string }>): Promise<void>;
  /**
   * The action kinds this adapter (i.e. this host/engine version) can actually perform. When
   * present, the daemon service
   * negotiates UP-FRONT: a request for an operation outside this set fails closed with
   * `unsupported_action` BEFORE any lease acquisition or dispatch, so a mixed host-version /
   * engine-skew can never silently mis-route a verb the host does not support. When omitted, the
   * adapter accepts every kind and surfaces its own per-action outcome (legacy/declared-fail-closed
   * adapters).
   */
  supportedOperations?: ReadonlySet<BrowserAutomationActionKindV1>;
  /** Read the engine-owned generation; automation never increments it from action success. */
  getNavigationGeneration?(view: Readonly<{ browserSessionId: string; viewId: string }>): number | null;
  /** The safe address observed for this exact Browser generation. */
  readReviewPageUrl?(view: Readonly<{ browserSessionId: string; viewId: string }>, generation: number): string | undefined;
  readCredentialTarget?(view: Readonly<{ browserSessionId: string; viewId: string }>, locator: string): Promise<BrowserFocusedCredentialTargetV1 | undefined>;
  prepareConfidentialFill?(request: BrowserAutomationSecretFillRequestV1): Promise<BrowserConfidentialFillPreparation>;
  execute(request: BrowserAutomationExecutionRequest, context?: BrowserAutomationAdapterExecutionContext): Promise<BrowserAutomationAdapterExecuteResult>;
}>;
