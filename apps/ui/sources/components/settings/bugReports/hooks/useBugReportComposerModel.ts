import React from 'react';

import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

import {
  BUG_REPORT_DEFAULT_ISSUE_OWNER,
  BUG_REPORT_DEFAULT_ISSUE_REPO,
} from '@happier-dev/protocol/bugs/reports/types';

import type { Machine } from '@/sync/domains/state/storageTypes';
import type { Profile } from '@/sync/domains/profiles/profile';

import type { BugReportSessionTarget } from '../bugReportDiagnostics';
import type { BugReportLogSelection } from '@happier-dev/protocol/bugs/reports/machineDiagnostics';
import { usePreparedBugReportDiagnostics } from './usePreparedBugReportDiagnostics';
import type { BugReportsFeature } from '../bugReportFeatureDefaults';
import type {
  BugReportDeploymentType,
  BugReportFrequency,
  BugReportSeverity,
} from '../bugReportFallback';

import { useBugReportDiagnosticsPreview } from './useBugReportDiagnosticsPreview';
import { useBugReportDiagnosticsSelection } from './useBugReportDiagnosticsSelection';
import { useBugReportComposerDraftState } from './useBugReportComposerDraftState';
import { useBugReportComposerSubmit } from './useBugReportComposerSubmit';
import { useBugReportFallbackIssue } from './useBugReportFallbackIssue';
import { useBugReportSimilarIssues } from './useBugReportSimilarIssues';
import { getBugReportDraftFieldErrors,
  resolveBugReportSubmitHint, validateBugReportDraft, type BugReportDraftFieldErrors, type BugReportDraftValidation } from '../bugReportSubmissionFlow';

export function useBugReportComposerModel(input: Readonly<{
  feature: BugReportsFeature;
  machines: Machine[];
  profile: Profile | null;
  serverUrlDefault: string;
  route: string;
  sessionTarget?: BugReportSessionTarget | null;
  reportServerId?: string;
}>): {
  title: string;
  setTitle: (value: string) => void;
  reporterGithubUsername: string;
  setReporterGithubUsername: (value: string) => void;
  summary: string;
  setSummary: (value: string) => void;
  currentBehavior: string;
  setCurrentBehavior: (value: string) => void;
  expectedBehavior: string;
  setExpectedBehavior: (value: string) => void;
  reproductionStepsText: string;
  setReproductionStepsText: (value: string) => void;
  whatChangedRecently: string;
  setWhatChangedRecently: (value: string) => void;
  frequency: BugReportFrequency;
  setFrequency: (value: BugReportFrequency) => void;
  severity: BugReportSeverity;
  setSeverity: (value: BugReportSeverity) => void;
  deploymentType: BugReportDeploymentType;
  setDeploymentType: (value: BugReportDeploymentType) => void;
  appVersion: string;
  setAppVersion: (value: string) => void;
  platformValue: string;
  setPlatformValue: (value: string) => void;
  osVersion: string;
  setOsVersion: (value: string) => void;
  deviceModel: string;
  setDeviceModel: (value: string) => void;
  serverUrl: string;
  setServerUrl: (value: string) => void;
  serverVersion: string;
  setServerVersion: (value: string) => void;
  logSelection: BugReportLogSelection;
  setLogSelection: (value: BugReportLogSelection) => void;
  collectionStatuses: ReturnType<typeof usePreparedBugReportDiagnostics>['collectionStatuses'];
  includeDiagnostics: boolean;
  setIncludeDiagnostics: (value: boolean) => void;
  diagnosticsKinds: string[];
  setDiagnosticsKinds: (value: string[]) => void;
  pastedCliDoctorSnapshotJson: string;
  setPastedCliDoctorSnapshotJson: (value: string) => void;
  acceptedPrivacyNotice: boolean;
  setAcceptedPrivacyNotice: (value: boolean) => void;
  submitting: boolean;
  existingIssueNumber: number | null;
  setExistingIssueNumber: (value: number | null) => void;
  previewingDiagnostics: boolean;
  previewDisabled: boolean;
  handlePreviewDiagnostics: () => Promise<void>;
  similarIssues: ReturnType<typeof useBugReportSimilarIssues>;
  validation: BugReportDraftValidation;
  submitHint: 'required' | 'problem' | null;
  fieldErrors: BugReportDraftFieldErrors;
  handleSubmit: () => Promise<void>;
  crashReportStatus: ReturnType<typeof useBugReportComposerDraftState>['crashReportStatus'];
  discardSavedCrash: () => Promise<void>;
  copySavedCrash: () => Promise<void>;
} {
  const draft = useBugReportComposerDraftState({
    profile: input.profile,
    serverUrlDefault: input.serverUrlDefault,
  });
  const { buildDraftInput, hasEditedText, ...draftFields } = draft;

  const {
    logSelection, setLogSelection,
    includeDiagnostics,
    setIncludeDiagnostics,
    diagnosticsKinds,
    setDiagnosticsKinds,
  } = useBugReportDiagnosticsSelection(input.feature);

  const [pastedCliDoctorSnapshotJson, setPastedCliDoctorSnapshotJson] = React.useState<string>('');
  const navigation = useNavigation();
  const { allowSavedNavigation } = useUnsavedDraftNavigationGuard({
    navigation,
    isDirty: hasEditedText || pastedCliDoctorSnapshotJson !== '',
    tag: 'BugReportComposer.leave',
  });

  const [existingIssueNumber, setExistingIssueNumber] = React.useState<number | null>(null);

  const openFallbackIssue = useBugReportFallbackIssue({
    route: input.route,
    title: draftFields.title,
    reporterGithubUsername: draftFields.reporterGithubUsername,
    summary: draftFields.summary,
    currentBehavior: draftFields.currentBehavior,
    expectedBehavior: draftFields.expectedBehavior,
    reproductionStepsText: draftFields.reproductionStepsText,
    whatChangedRecently: draftFields.whatChangedRecently,
    frequency: draftFields.frequency,
    severity: draftFields.severity,
  });

  const { collectDiagnosticsArtifacts, collectionStatuses } = usePreparedBugReportDiagnostics({
    machines: input.machines, includeDiagnostics, acceptedKinds: diagnosticsKinds,
    maxArtifactBytes: input.feature.maxArtifactBytes, contextWindowMs: input.feature.contextWindowMs,
    pastedCliDoctorSnapshotJson, sessionTarget: input.sessionTarget, logSelection,
  }, draft.crashReportStatus === 'discarded');

  const { submitting, handleSubmit } = useBugReportComposerSubmit({
    feature: input.feature,
    route: input.route,
    includeDiagnostics,
    diagnosticsKinds,
    issueOwner: BUG_REPORT_DEFAULT_ISSUE_OWNER,
    issueRepo: BUG_REPORT_DEFAULT_ISSUE_REPO,
    existingIssueNumber,
    openFallbackIssue,
    collectDiagnosticsArtifacts,
    sessionTarget: input.sessionTarget,
    reportServerId: input.reportServerId,
    onSubmitted: allowSavedNavigation,
    buildDraftInput,
  });

  const draftInput = React.useMemo(
    () => buildDraftInput({ includeDiagnostics, diagnosticsKinds }),
    [buildDraftInput, diagnosticsKinds, includeDiagnostics],
  );
  const validation = React.useMemo(() => validateBugReportDraft(draftInput), [draftInput]);
  const fieldErrors = React.useMemo(() => getBugReportDraftFieldErrors(draftInput), [draftInput]);
  const submitHint = React.useMemo(() => resolveBugReportSubmitHint(draftInput), [draftInput]);

  const diagnosticsPreview = useBugReportDiagnosticsPreview({
    disabled: submitting,
    includeDiagnostics,
    selectedKinds: diagnosticsKinds,
    collectDiagnosticsArtifacts,
  });

  const similarIssues = useBugReportSimilarIssues({
    enabled: input.feature.enabled,
    providerUrl: input.feature.providerUrl,
    owner: BUG_REPORT_DEFAULT_ISSUE_OWNER,
    repo: BUG_REPORT_DEFAULT_ISSUE_REPO,
    title: draftFields.title,
    summary: draftFields.summary,
    currentBehavior: draftFields.currentBehavior,
    expectedBehavior: draftFields.expectedBehavior,
    // Captured exception text stays on device until the user explicitly submits.
    disabled: submitting || existingIssueNumber !== null || draft.crashReportStatus !== 'none',
  });

  return {
    ...draftFields,
    logSelection, setLogSelection, collectionStatuses,
    includeDiagnostics,
    setIncludeDiagnostics,
    diagnosticsKinds,
    setDiagnosticsKinds,
    pastedCliDoctorSnapshotJson,
    setPastedCliDoctorSnapshotJson,
    submitting,
    existingIssueNumber,
    setExistingIssueNumber,
    previewingDiagnostics: diagnosticsPreview.previewing,
    previewDisabled: diagnosticsPreview.previewDisabled,
    handlePreviewDiagnostics: diagnosticsPreview.handlePreview,
    similarIssues,
    validation,
    submitHint,
    fieldErrors,
    handleSubmit,
  };
}
