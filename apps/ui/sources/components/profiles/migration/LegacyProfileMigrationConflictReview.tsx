import * as React from 'react';
import type { LegacyProfileMigrationConflictResolutionV1 } from '@happier-dev/protocol/providers/migrations/conflictsV1';
import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type {
    ProviderSettingsMigrationPendingConflictV1,
} from '@happier-dev/protocol/providers/settings/v1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import { MachineEnrollTextField } from '@/components/ui/forms/MachineEnrollTextField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import { randomUUID } from '@/platform/randomUUID';
import { providerErrorFromRpcFailure } from '@/providers/actions/client';
import { useProviderActionClient } from '@/providers/actions/useProviderActionClient';
import { providerRetryRecoveryForError } from '@/providers/connection/recovery';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

const conflictTitleKey = (kind: ProviderSettingsMigrationPendingConflictV1['kinds'][number]) => {
    switch (kind) {
        case 'credential_binding': return 'settingsProviders.migration.conflictCredential' as const;
        case 'manual_model': return 'settingsProviders.migration.conflictModels' as const;
        case 'edited_default_connection': return 'settingsProviders.migration.conflictEditedConnection' as const;
    }
};

type ReviewProps = Readonly<{
    profileName: string;
    conflict: ProviderSettingsMigrationPendingConflictV1;
    machineId: string;
    serverId: string | null;
    onConfirmed: (settingsVersion: number) => Promise<void>;
    onClose: () => void;
}>;

export const LegacyProfileMigrationConflictReview = React.memo(function LegacyProfileMigrationConflictReview(props: ReviewProps) {
    return <MachineConflictReview key={JSON.stringify([props.serverId, props.machineId, props.conflict.sourceProfileId])} {...props} />;
});

function MachineConflictReview(props: ReviewProps) {
    const { machineId, serverId, conflict: { sourceProfileId } } = props;
    const initiatingLifetime = React.useRef(captureActiveServerAccountScopeLifetime()).current;
    const { previewLegacyProfileMigration, confirmLegacyProfileMigrationConflict, ready } = useProviderActionClient(serverId, initiatingLifetime);
    const [preview, setPreview] = React.useState<ProviderSettingsMigrationPendingConflictV1 | ProviderErrorV1 | null>(null);
    const [attempt, retryPreview] = React.useReducer((value: number) => value + 1, 0);
    React.useEffect(() => {
        const controller = new AbortController();
        setPreview(null);
        if (!ready && initiatingLifetime?.isCurrent()) return;
        void previewLegacyProfileMigration({ serverId, request: { machineId, sourceProfileId } }, { signal: controller.signal }).then(
            (result) => {
                if (controller.signal.aborted) return;
                setPreview(result.status === 'error' ? result.error : 'conflict' in result && result.conflict.sourceProfileId === sourceProfileId
                    ? result.conflict
                    : createProviderErrorV1('provider_settings_invalid', { machineId, sourceProfileId }));
            },
            (error) => {
                if (!controller.signal.aborted) setPreview(providerErrorFromRpcFailure(error, { machineId, sourceProfileId }));
            },
        );
        return () => controller.abort();
    }, [attempt, initiatingLifetime, machineId, previewLegacyProfileMigration, ready, serverId, sourceProfileId]);

    if (preview && 'candidateFingerprint' in preview) {
        return <ConfirmMachineConflict
            key={preview.candidateFingerprint}
            {...props}
            conflict={preview}
            initiatingLifetime={initiatingLifetime}
            confirmLegacyProfileMigrationConflict={confirmLegacyProfileMigrationConflict}
        />;
    }
    return <ItemList style={{ paddingTop: 0 }}>
        <ItemGroup title={t('settingsProviders.migration.conflictReviewTitle')}>
            {preview
                ? <ProviderErrorItems error={preview} retry={retryPreview} />
                : <Item mode="info" title={t('common.loading')} loading showChevron={false} />}
            <Item title={t('common.cancel')} onPress={props.onClose} />
        </ItemGroup>
    </ItemList>;
}

function ConfirmMachineConflict(props: ReviewProps & Readonly<{
    initiatingLifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>;
    confirmLegacyProfileMigrationConflict: ReturnType<typeof useProviderActionClient>['confirmLegacyProfileMigrationConflict'];
}>) {
    const { initiatingLifetime, confirmLegacyProfileMigrationConflict } = props;
    const newConnectionId = React.useRef(ProviderConnectionIdSchema.parse(`pc_${randomUUID()}`)).current;
    const [displayName, setDisplayName] = React.useState(props.profileName);
    const [pendingDecision, setPendingDecision] = React.useState<'keep_existing' | 'create_named' | null>(null);
    const [modelSelection, setModelSelection] = React.useState<
        ProviderSettingsMigrationPendingConflictV1['modelChoices'][number]['selection'] | null | undefined
    >(undefined);
    const [operationError, setOperationError] = React.useState<Readonly<{
        error: ProviderErrorV1;
        retry?: () => Promise<void>;
    }> | null>(null);

    const finishConfirmedMigration = React.useCallback(async (settingsVersion: number): Promise<void> => {
        if (!initiatingLifetime?.isCurrent()) return;
        try {
            await props.onConfirmed(settingsVersion);
        } catch (caught) {
            const error = providerErrorFromRpcFailure(caught, {
                machineId: props.machineId,
                sourceProfileId: props.conflict.sourceProfileId,
            });
            setOperationError({
                error,
                retry: () => finishConfirmedMigration(settingsVersion),
            });
            return;
        }
        if (!initiatingLifetime.isCurrent()) return;
        setOperationError(null);
        props.onClose();
    }, [initiatingLifetime, props.conflict.sourceProfileId, props.machineId, props.onClose, props.onConfirmed]);

    const submit = React.useCallback(async (
        decision: LegacyProfileMigrationConflictResolutionV1['decision'],
    ): Promise<void> => {
        setPendingDecision(decision.kind);
        setOperationError(null);
        try {
            let result: Awaited<ReturnType<typeof confirmLegacyProfileMigrationConflict>>;
            try {
                result = await confirmLegacyProfileMigrationConflict({
                    serverId: props.serverId,
                    request: {
                        machineId: props.machineId,
                        sourceProfileId: props.conflict.sourceProfileId,
                        expectedCandidateFingerprint: props.conflict.candidateFingerprint,
                        decision,
                    },
                }, { presentUserConfirmation: { actionId: 'launch_profiles.legacy.resolve_conflict' } });
            } catch (caught) {
                const error = providerErrorFromRpcFailure(caught, {
                    machineId: props.machineId,
                    sourceProfileId: props.conflict.sourceProfileId,
                });
                setOperationError({
                    error,
                    ...providerRetryRecoveryForError(error, () => submit(decision)),
                });
                return;
            }
            if (result.status === 'error') {
                setOperationError({
                    error: result.error,
                    ...providerRetryRecoveryForError(result.error, () => submit(decision)),
                });
                return;
            }
            await finishConfirmedMigration(result.settingsVersion);
        } finally {
            setPendingDecision(null);
        }
    }, [confirmLegacyProfileMigrationConflict, finishConfirmedMigration, props.conflict.candidateFingerprint, props.conflict.sourceProfileId, props.machineId, props.serverId]);

    const trimmedDisplayName = displayName.trim();
    const hasModelConflict = props.conflict.kinds.includes('manual_model');

    return <ItemList style={{ paddingTop: 0 }} keyboardShouldPersistTaps="handled">
        <ItemGroup
            title={t('settingsProviders.migration.conflictReviewTitle')}
            description={t('settingsProviders.migration.conflictReviewFooter')}
        >
            <Item mode="info" title={props.profileName} showChevron={false} />
            {props.conflict.kinds.map((kind) => (
                <Item key={kind} mode="info" title={t(conflictTitleKey(kind))} showChevron={false} />
            ))}
        </ItemGroup>

        {hasModelConflict ? <ItemGroup
            title={t('settingsProviders.migration.modelOutcomeTitle')}
            description={t('settingsProviders.migration.modelOutcomeFooter')}
        >
            {props.conflict.modelChoices.map((choice) => {
                const selected = modelSelection?.agentTargetKey === choice.selection.agentTargetKey
                    && modelSelection.modelId === choice.selection.modelId;
                return <Item
                    key={`${choice.kind}:${choice.selection.agentTargetKey}:${choice.selection.modelId}`}
                    title={choice.kind === 'existing'
                        ? t('settingsProviders.migration.useExistingModel')
                        : t('settingsProviders.migration.preserveLegacyModel')}
                    subtitle={choice.kind === 'existing'
                        ? t('settingsProviders.migration.useExistingModelDescription')
                        : t('settingsProviders.migration.preserveLegacyModelDescription')}
                    detail={choice.label ?? choice.selection.modelId}
                    selected={selected}
                    onPress={() => setModelSelection(choice.selection)}
                    showChevron={false}
                />;
            })}
            <Item
                title={t('settingsProviders.migration.discardLegacyModel')}
                subtitle={t('settingsProviders.migration.discardLegacyModelDescription')}
                selected={modelSelection === null}
                onPress={() => setModelSelection(null)}
                showChevron={false}
            />
        </ItemGroup> : null}

        {props.conflict.existingConnectionId ? <ItemGroup>
            <Item
                title={t('settingsProviders.migration.keepExisting')}
                subtitle={t('settingsProviders.migration.keepExistingDescription')}
                loading={pendingDecision === 'keep_existing'}
                disabled={pendingDecision !== null || (hasModelConflict && modelSelection === undefined)}
                onPress={() => void submit({
                    kind: 'keep_existing',
                    existingConnectionId: props.conflict.existingConnectionId!,
                    ...(hasModelConflict ? { modelSelection } : {}),
                })}
            />
        </ItemGroup> : null}

        <ItemGroup
            title={t('settingsProviders.migration.createNamed')}
            description={t('settingsProviders.migration.createNamedDescription')}
        >
            <MachineEnrollTextField
                testID="profile-migration-conflict-name"
                label={t('settingsProviders.migration.separateConnectionName')}
                value={displayName}
                onChangeText={setDisplayName}
            />
            <Item
                title={t('settingsProviders.migration.createNamed')}
                loading={pendingDecision === 'create_named'}
                disabled={pendingDecision !== null || trimmedDisplayName.length === 0}
                onPress={() => void submit({
                    kind: 'create_named',
                    connectionId: newConnectionId,
                    displayName: trimmedDisplayName,
                })}
            />
        </ItemGroup>

        {operationError ? <ItemGroup>
            <ProviderErrorItems error={operationError.error} retry={operationError.retry} />
        </ItemGroup> : null}

        <ItemGroup>
            <Item title={t('common.cancel')} disabled={pendingDecision !== null} onPress={props.onClose} />
        </ItemGroup>
    </ItemList>;
}
