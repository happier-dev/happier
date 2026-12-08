import * as React from 'react';
import { View, TouchableOpacity } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ToolViewProps } from '../core/_registry';
import { ToolSectionView } from '../../shell/presentation/ToolSectionView';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { knownTools } from '../../catalog';
import { resolvePermissionRequestId } from '../core/resolvePermissionRequestId';
import { sessionAllow, sessionAllowWithPermissionUpdates, sessionDeny, sessionRespondToPermission } from '@/sync/ops';
import { Modal } from '@/modal';
import { t } from '@/text';
import { Text, TextInput } from '@/components/ui/text/Text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { storage, useSession } from '@/sync/domains/state/storage';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        gap: 16,
    },
    planContainer: {
        paddingHorizontal: 8,
        marginTop: -10,
    },
    actionsContainer: {
        flexDirection: 'row',
        gap: 12,
        marginTop: 16,
        paddingHorizontal: 8,
        justifyContent: 'flex-end',
    },
    choiceActions: {
        flexWrap: 'wrap',
    },
    feedbackContainer: {
        paddingHorizontal: 8,
        gap: 10,
    },
    feedbackInput: {
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        minHeight: 88,
        color: theme.colors.text.primary,
        textAlignVertical: 'top',
    },
    feedbackActions: {
        flexDirection: 'row',
        gap: 12,
        justifyContent: 'flex-end',
    },
    approveButton: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: 20,
        paddingVertical: 12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minHeight: 44,
        flexGrow: 1,
    },
    approveMenuButton: {
        backgroundColor: theme.colors.button.primary.background,
        paddingHorizontal: 12,
        paddingVertical: 12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 44,
    },
    rejectButton: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        paddingHorizontal: 20,
        paddingVertical: 12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minHeight: 44,
    },
    buttonDisabled: {
        opacity: 0.5,
    },
    approveButtonText: {
        color: theme.colors.button.primary.tint,
        fontSize: 14,
        fontWeight: '600',
    },
    rejectButtonText: {
        color: theme.colors.text.primary,
        fontSize: 14,
        fontWeight: '600',
    },
    requestChangesButton: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minHeight: 44,
    },
    requestChangesButtonText: {
        color: theme.colors.text.primary,
        fontSize: 14,
        fontWeight: '600',
    },
    respondedContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 8,
        marginTop: 12,
    },
    respondedText: {
        fontSize: 14,
        color: theme.colors.text.secondary,
    },
}));

export const ExitPlanToolView = React.memo<ToolViewProps>(({ tool, sessionId, interaction }) => {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [isApproving, setIsApproving] = React.useState(false);
    const [isRejecting, setIsRejecting] = React.useState(false);
    const [isResponded, setIsResponded] = React.useState(false);
    const [isRequestingChanges, setIsRequestingChanges] = React.useState(false);
    const [changeRequestText, setChangeRequestText] = React.useState('');
    const isSendingChangeRequest = isRequestingChanges && isRejecting;
    const session = useSession(sessionId ?? '');

    const isRunning = tool.state === 'running';
    const canApprovePermissions = interaction?.canApprovePermissions ?? true;
    const permissionRequestId = resolvePermissionRequestId(tool);
    const activeRequest = permissionRequestId ? session?.agentState?.requests?.[permissionRequestId] : null;
    const hasActivePlanRequest = typeof activeRequest?.tool === 'string'
        && normalizeToolNameForView(activeRequest.tool) === 'ExitPlanMode';
    const requestInput = knownTools.ExitPlanMode.input.safeParse(hasActivePlanRequest ? activeRequest?.arguments : undefined);
    const transcriptInput = knownTools.ExitPlanMode.input.safeParse(tool.input);
    const choices = requestInput.success ? requestInput.data.choices : undefined;
    const planText = (choices && requestInput.success ? requestInput.data.plan : undefined)
        ?? (transcriptInput.success ? transcriptInput.data.plan : undefined);
    const plan = planText?.trim() ? planText : t('tools.exitPlanMode.planMissing');
    const canInteract = isRunning && !isResponded && sessionId && canApprovePermissions && hasActivePlanRequest;
    const hasLivePlanRequest = React.useCallback(() => {
        if (!sessionId || !permissionRequestId) return false;
        const request = storage.getState().sessions[sessionId]?.agentState?.requests?.[permissionRequestId];
        return typeof request?.tool === 'string' && normalizeToolNameForView(request.tool) === 'ExitPlanMode';
    }, [sessionId, permissionRequestId]);
    const disabledMessage =
        interaction?.permissionDisabledReason === 'public'
            ? t('session.sharing.permissionApprovalsDisabledPublic')
            : interaction?.permissionDisabledReason === 'readOnly'
                ? t('session.sharing.permissionApprovalsDisabledReadOnly')
                : t('session.sharing.permissionApprovalsDisabledNotGranted');

    const handleApprove = React.useCallback(async (mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', opts?: { updatedPermissions?: unknown }) => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }

        setIsApproving(true);
        try {
            if (opts?.updatedPermissions !== undefined) {
                await sessionAllowWithPermissionUpdates(sessionId, permissionId, {
                    mode,
                    updatedPermissions: opts.updatedPermissions,
                });
            } else if (mode) {
                await sessionAllow(sessionId, permissionId, mode);
            } else {
                await sessionAllow(sessionId, permissionId);
            }
            setIsResponded(true);
        } catch (error) {
            console.error('Failed to approve plan:', error);
        } finally {
            setIsApproving(false);
        }
    }, [sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting]);

    const handleApproveOptions = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;

        const suggestionsRaw = tool.permission?.suggestions;
        const suggestionList = Array.isArray(suggestionsRaw) ? suggestionsRaw : [];

        type SetModeSuggestion = Readonly<{
            type: 'setMode';
            mode: string;
            destination: 'session';
        }>;

        const isSetModeSuggestion = (value: unknown): value is SetModeSuggestion => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
            const rec = value as Record<string, unknown>;
            return (
                rec.type === 'setMode' &&
                typeof rec.mode === 'string' &&
                rec.destination === 'session'
            );
        };

        const setModeSuggestions = suggestionList.filter(isSetModeSuggestion);
        const suggestionByMode = new Map<string, SetModeSuggestion>();
        for (const suggestion of setModeSuggestions) {
            // Prefer first suggestion for a given mode to preserve provider ordering.
            if (!suggestionByMode.has(suggestion.mode)) {
                suggestionByMode.set(suggestion.mode, suggestion);
            }
        }

        const labelForMode = (mode: string): string => {
            if (mode === 'default') return t('agentInput.permissionMode.default');
            if (mode === 'acceptEdits') return t('agentInput.permissionMode.acceptEdits');
            if (mode === 'bypassPermissions') return t('agentInput.permissionMode.badgeBypassAllPermissions');
            return mode;
        };

        const standardModes = new Set(['default', 'acceptEdits', 'bypassPermissions']);
        const extraSetModeSuggestions = setModeSuggestions.filter((s) => !standardModes.has(s.mode));

        Modal.alert(t('tools.exitPlanMode.approve'), undefined, [
            ...extraSetModeSuggestions.map((suggestion) => ({
                text: `${t('tools.exitPlanMode.approve')} (${labelForMode(suggestion.mode)})`,
                onPress: () => handleApprove(undefined, { updatedPermissions: [suggestion] }),
            })),
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.default')})`,
                onPress: () => handleApprove('default', { updatedPermissions: [suggestionByMode.get('default') ?? { type: 'setMode', mode: 'default', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.acceptEdits')})`,
                onPress: () => handleApprove('acceptEdits', { updatedPermissions: [suggestionByMode.get('acceptEdits') ?? { type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }),
            },
            {
                text: `${t('tools.exitPlanMode.approve')} (${t('agentInput.permissionMode.badgeBypassAllPermissions')})`,
                onPress: () => handleApprove('bypassPermissions', { updatedPermissions: [suggestionByMode.get('bypassPermissions') ?? { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }] }),
                style: 'destructive',
            },
            {
                text: t('common.cancel'),
                style: 'cancel',
            },
        ]);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting, handleApprove, tool.permission?.suggestions]);

    const handleReject = React.useCallback(async () => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }

        setIsRejecting(true);
        try {
            await sessionDeny(sessionId, permissionId);
            setIsResponded(true);
        } catch (error) {
            console.error('Failed to reject plan:', error);
        } finally {
            setIsRejecting(false);
        }
    }, [sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting]);

    const handleRequestChanges = React.useCallback(() => {
        if (!canInteract || isApproving || isRejecting || !hasLivePlanRequest()) return;
        setIsRequestingChanges(true);
    }, [canInteract, hasLivePlanRequest, isApproving, isRejecting]);

    const handleCancelRequestChanges = React.useCallback(() => {
        if (isApproving || isRejecting) return;
        setIsRequestingChanges(false);
        setChangeRequestText('');
    }, [isApproving, isRejecting]);

    const handleSendChangeRequest = React.useCallback(async () => {
        if (!sessionId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        const permissionId = permissionRequestId;
        if (!permissionId) {
            Modal.alert(t('common.error'), t('errors.missingPermissionId'));
            return;
        }

        const trimmed = changeRequestText.trim();
        if (!trimmed) {
            Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesEmpty'));
            return;
        }

        setIsRejecting(true);
        try {
            await sessionDeny(sessionId, permissionId, undefined, undefined, undefined, trimmed);
            setIsResponded(true);
        } catch (error) {
            console.error('Failed to request plan changes:', error);
            Modal.alert(t('common.error'), t('tools.exitPlanMode.requestChangesFailed'));
        } finally {
            setIsRejecting(false);
        }
    }, [sessionId, permissionRequestId, canInteract, hasLivePlanRequest, isApproving, isRejecting, changeRequestText]);

    const handleChoice = async (choice: Readonly<{ id: string; approved: boolean }>) => {
        if (!sessionId || !permissionRequestId || isApproving || isRejecting || !canInteract || !hasLivePlanRequest()) return;
        setIsApproving(true);
        try {
            await sessionRespondToPermission({
                sessionId,
                request: {
                    id: permissionRequestId,
                    occurrenceId: activeRequest?.occurrenceId,
                    approved: choice.approved,
                    decision: choice.approved ? 'approved' : 'denied',
                    optionId: choice.id,
                },
            });
            setIsResponded(true);
        } catch (error) {
            console.error('Failed to send plan review choice:', error);
            Modal.alert(t('common.error'), t('errors.operationFailed'));
        } finally {
            setIsApproving(false);
        }
    };

    return (
        <ToolSectionView>
            <View style={styles.container}>
                <View style={styles.planContainer}>
                    <MarkdownView markdown={plan} agentTexMath />
                </View>

                {isResponded || tool.state === 'completed' ? (
                    <View style={styles.respondedContainer}>
                        <Icon
                            name="check-circle"
                            size={16}
                            color={theme.colors.text.secondary}
                        />
                        <Text style={styles.respondedText}>
                            {t('tools.exitPlanMode.responded')}
                        </Text>
                    </View>
                ) : canInteract && choices ? (
                    <View style={[styles.actionsContainer, styles.choiceActions]}>
                        {choices.map((choice) => (
                            <TouchableOpacity
                                key={choice.id}
                                testID={`exit-plan-option-${choice.id}`}
                                accessibilityRole="button"
                                style={[choice.approved ? styles.approveButton : styles.rejectButton, isApproving && styles.buttonDisabled]}
                                onPress={() => handleChoice(choice)}
                                disabled={isApproving}
                            >
                                <Text style={choice.approved ? styles.approveButtonText : styles.rejectButtonText}>{choice.label}</Text>
                            </TouchableOpacity>
                        ))}
                    </View>
                ) : canInteract ? (
                    <>
                        {isRequestingChanges ? (
                            <View style={styles.feedbackContainer}>
                                <TextInput
                                    testID="exit-plan-request-changes-input"
                                    style={styles.feedbackInput}
                                    value={changeRequestText}
                                    onChangeText={setChangeRequestText}
                                    placeholder={t('tools.exitPlanMode.requestChangesPlaceholder')}
                                    placeholderTextColor={theme.colors.input.placeholder}
                                    multiline
                                    editable={!isApproving && !isRejecting}
                                />
                                <View style={styles.feedbackActions}>
                                    <TouchableOpacity
                                        testID="exit-plan-request-changes-cancel"
                                        style={[
                                            styles.rejectButton,
                                            (isApproving || isRejecting) && styles.buttonDisabled,
                                        ]}
                                        onPress={handleCancelRequestChanges}
                                        disabled={isApproving || isRejecting}
                                        activeOpacity={0.7}
                                    >
                                        <Text style={styles.rejectButtonText}>
                                            {t('common.cancel')}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        testID="exit-plan-request-changes-send"
                                        style={[
                                            styles.approveButton,
                                            (isApproving || isRejecting || !changeRequestText.trim()) && styles.buttonDisabled,
                                        ]}
                                        onPress={handleSendChangeRequest}
                                        disabled={isApproving || isRejecting || !changeRequestText.trim()}
                                        activeOpacity={0.7}
                                    >
                                        {isSendingChangeRequest ? (
                                            <ActivitySpinner size="small" color={theme.colors.button.primary.tint} />
                                        ) : (
                                            <Text style={styles.approveButtonText}>
                                                {t('tools.exitPlanMode.requestChangesSend')}
                                            </Text>
                                        )}
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ) : (
                            <View style={styles.actionsContainer}>
                                <TouchableOpacity
                                    testID="exit-plan-reject"
                                    style={[
                                        styles.rejectButton,
                                        (isApproving || isRejecting) && styles.buttonDisabled,
                                    ]}
                                    onPress={handleReject}
                                    disabled={isApproving || isRejecting}
                                    activeOpacity={0.7}
                                >
                                    {isRejecting ? (
                                        <ActivitySpinner size="small" color={theme.colors.text.primary} />
                                    ) : (
                                        <>
                                            <Icon name="x" size={16} color={theme.colors.text.primary} />
                                            <Text style={styles.rejectButtonText}>
                                                {t('tools.exitPlanMode.reject')}
                                            </Text>
                                        </>
                                    )}
                                </TouchableOpacity>
                                <TouchableOpacity
                                    testID="exit-plan-request-changes"
                                    style={[
                                        styles.requestChangesButton,
                                        (isApproving || isRejecting) && styles.buttonDisabled,
                                    ]}
                                    onPress={handleRequestChanges}
                                    disabled={isApproving || isRejecting}
                                    activeOpacity={0.7}
                                >
                                    <Text style={styles.requestChangesButtonText}>
                                        {t('tools.exitPlanMode.requestChanges')}
                                    </Text>
                                </TouchableOpacity>
                                  <TouchableOpacity
                                      testID="exit-plan-approve"
                                      style={[
                                          styles.approveButton,
                                          (isApproving || isRejecting) && styles.buttonDisabled,
                                      ]}
                                      onPress={() => handleApprove()}
                                      disabled={isApproving || isRejecting}
                                      activeOpacity={0.7}
                                  >
                                      {isApproving ? (
                                          <ActivitySpinner size="small" color={theme.colors.button.primary.tint} />
                                    ) : (
                                        <>
                                            <Icon name="check" size={16} color={theme.colors.button.primary.tint} />
                                              <Text style={styles.approveButtonText}>
                                                  {t('tools.exitPlanMode.approve')}
                                              </Text>
                                          </>
                                      )}
                                  </TouchableOpacity>
                                  <TouchableOpacity
                                      testID="exit-plan-approve-menu"
                                      style={[
                                          styles.approveMenuButton,
                                          (isApproving || isRejecting) && styles.buttonDisabled,
                                      ]}
                                      onPress={handleApproveOptions}
                                      disabled={isApproving || isRejecting}
                                      activeOpacity={0.7}
                                  >
                                      <Icon name="caret-down" size={16} color={theme.colors.button.primary.tint} />
                                  </TouchableOpacity>
                              </View>
                          )}
                      </>
                  ) : (isRunning && !canApprovePermissions ? (
                    <View style={styles.respondedContainer}>
                        <Icon
                            name="lock"
                            size={16}
                            color={theme.colors.text.secondary}
                        />
                        <Text style={styles.respondedText}>
                            {disabledMessage}
                        </Text>
                    </View>
                ) : null)}
            </View>
        </ToolSectionView>
    );
});
