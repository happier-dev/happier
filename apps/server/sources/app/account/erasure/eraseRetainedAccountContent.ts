import { readAccountOwnedProjectSourceIdsInTx } from '@/app/projects/sources/projectSourceQuery';
import { listOwnedSavedSecretConnectedAccountRefsInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readQualifiedConnectedAccountCredentialCustodiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { readHostedCredentialRef, readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import { projectManagedOneOffSetupIdentity } from '@/app/machines/managed/managedRows';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { updateRowsFromValuesInTx } from '@/storage/updateRowsFromValues';

type RetainedMachine = Parameters<typeof readHostedCredentialRef>[0] & Readonly<{ id: string; reviewedFacts: unknown }>;

/** Remove the Account-owned data whose final FK cascade must wait for outside cleanup. */
export async function eraseRetainedAccountContentInTx(
    tx: Tx, accountId: string, machines: readonly RetainedMachine[],
): Promise<void> {
    const { DbNull, JsonNull } = getActivePrismaRuntime();
    const owned = { accountId };
    const managedIds = machines.map(machine => machine.id);
    const savedSecretIds = machines.flatMap(machine => {
        const ref = readHostedCredentialRef(machine);
        return ref?.kind === 'saved_secret' ? [ref.resourceId] : [];
    });

    for (const ids of portableQueryChunks({ values: managedIds, bindingsPerValue: 1, fixedBindings: 8 })) {
        await tx.machine.updateMany({
            where: { ...owned, managedResource: { id: { in: [...ids] } } },
            data: { metadata: '', metadataBytes: null, daemonState: null, daemonStateBytes: null, dataEncryptionKey: null },
        });
        await tx.managedMachine.updateMany({ where: { id: { in: [...ids] } }, data: { machineSetup: DbNull } });
    }
    const admissions = machines.flatMap(machine => {
        const admitted = readManagedAdmissionState(machine.admittedInput);
        const { agentStart, ...homeCreation } = admitted.homeCreation ?? {};
        const computeInput = admitted.computeInput && projectManagedOneOffSetupIdentity(admitted.computeInput);
        const source = machine.reviewedFacts;
        let reviewedFacts: string | null | undefined;
        if (source && typeof source === 'object' && !Array.isArray(source) && Object.hasOwn(source, 'setup')) {
            const { setup: _setup, ...retained } = source as Record<string, unknown>;
            reviewedFacts = Object.keys(retained).length ? JSON.stringify(retained) : null;
        }
        const set = {
            ...(agentStart !== undefined || computeInput !== admitted.computeInput
                ? { admittedInput: JSON.stringify({ ...admitted, ...(agentStart === undefined ? {} : { homeCreation }), computeInput }) }
                : {}),
            ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
        };
        return Object.keys(set).length ? [{ where: { id: machine.id }, set }] : [];
    });
    if (admissions.length && !await updateRowsFromValuesInTx(tx, {
        table: 'ManagedMachine', rows: admissions, setTypes: { admittedInput: 'jsonb', reviewedFacts: 'jsonb' },
    })) {
        throw new Error('Retained Managed Machine admission changed during Account erasure');
    }

    // The erasure fence still reads the Account's encryption mode and public key binding.
    await tx.account.update({ where: { id: accountId }, data: {
        name: null, firstName: null, lastName: null, username: null, avatar: DbNull,
        settings: null, remoteAlertPolicy: DbNull, machineDriveReach: DbNull,
        encryptionOffStatement: null, deliveryMutes: null, preferredHomeServerIdentityId: null,
        plainBrokerSigningPublicKey: null, brokerSignerChange: DbNull,
        pqSigningPublicKey: null, pqRecoveryRotationProofV1: DbNull, pqRecoveryHistoryCapsule: null,
        xWingContentPublicKey: null, pqEnrollmentIncumbentSignature: null, pqEnrollmentPossessionSignature: null,
        pqEnrollmentPredecessorInstallations: DbNull, customerReferralCode: null,
        acceptedTermsVersion: null, acceptedTermsAt: null,
    }, select: { id: true } });
    await tx.accountPublicProfile.deleteMany({ where: owned });
    await tx.accountEmail.deleteMany({ where: owned });
    await tx.accountIdentity.deleteMany({ where: owned });
    await tx.accountPasswordCredential.deleteMany({ where: owned });
    await tx.accountSignIn.deleteMany({ where: owned });
    await tx.accountApiToken.deleteMany({ where: owned });
    await tx.terminalSignInMachine.deleteMany({ where: owned });
    await tx.authPairingSession.deleteMany({ where: owned });
    await tx.accountAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
    await tx.terminalAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
    await tx.accountSettingsSnapshot.deleteMany({ where: owned });
    await tx.accountLiveActivityTarget.deleteMany({ where: owned });
    await tx.accountLegalAcceptance.deleteMany({ where: owned });
    await tx.accountHomeDirectoryEntry.deleteMany({ where: owned });
    await tx.accountDirectoryLink.deleteMany({ where: owned });
    await tx.contributorRecord.deleteMany({ where: owned });

    // A failed object keeps its locator's required parent rows until the next pass.
    const ownedDiscussion = { ownerAccountId: accountId };
    await tx.discussionParticipant.deleteMany({ where: { discussion: ownedDiscussion } });
    const hasPendingAttachment = { removedByAccountId: null };
    await tx.discussionMessage.deleteMany({ where: {
        discussion: ownedDiscussion, attachments: { none: hasPendingAttachment },
    } });
    await tx.discussion.deleteMany({ where: { ...ownedDiscussion, messages: { none: {} } } });
    await tx.accountPetPackage.deleteMany({ where: { ...owned, assets: { none: {} } } });
    const ownedSources = await readAccountOwnedProjectSourceIdsInTx(tx, accountId);
    for (const ids of portableQueryChunks({ values: ownedSources.map(source => source.id), bindingsPerValue: 1 })) {
        await tx.deploymentVersion.deleteMany({ where: { environment: { projectSourceId: { in: [...ids] } } } });
    }
    await tx.deploymentVersion.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.deploymentVersionHistory.updateMany({ where: { actorAccountId: accountId }, data: { actorAccountId: null } });
    await tx.artifactRevisionAcceptance.deleteMany({ where: { artifact: owned } });
    await tx.artifactRevision.deleteMany({ where: { artifact: owned } });
    await tx.artifactDesignBuild.deleteMany({ where: { artifact: owned } });
    // These are now only the required FK parents of locators that remain.
    const emptyBytes = Buffer.alloc(0);
    await tx.artifact.updateMany({ where: owned, data: {
        header: emptyBytes, body: emptyBytes, dataEncryptionKey: emptyBytes, provenance: null,
        provenanceDataEncryptionKey: null, transcriptVisualPublication: DbNull,
    } });
    await tx.discussion.updateMany({ where: ownedDiscussion, data: {
        titleContent: JsonNull, dataEncryptionKey: emptyBytes, artifactWrappedKey: null, anchorV1: DbNull,
        creationEqualityEvidenceV1: JsonNull, settingsV1: DbNull, roundOutcomeV1: DbNull,
    } });
    await tx.discussionMessage.updateMany({ where: { discussion: ownedDiscussion }, data: {
        content: JsonNull, requestEqualityEvidenceV1: JsonNull, producerV1: DbNull, replyTargetV1: DbNull,
        addressingV1: DbNull, docEditProposalDispositionV1: DbNull, publicReviewGuestHash: null,
        publicReviewReplyGuestHash: null, publicReviewEmail: DbNull,
    } });
    await tx.accountPetPackage.updateMany({ where: owned, data: { manifest: JsonNull, origin: JsonNull } });

    // Preserve other people's content and clear authorship as the Account FK would.
    await tx.sessionMessage.updateMany({ where: { authorAccountId: accountId }, data: { authorAccountId: null } });
    await tx.sessionPendingMessage.updateMany({ where: { authorAccountId: accountId }, data: { authorAccountId: null } });
    await tx.discussion.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.discussionMessage.updateMany({ where: { authorAccountId: accountId }, data: { authorAccountId: null } });
    await tx.artifactGrant.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.discussionMessageMention.deleteMany({ where: owned });
    await tx.discussionReadState.deleteMany({ where: owned });
    await tx.messageReaction.deleteMany({ where: { actorId: accountId } });
    await tx.sessionDataKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.discussionKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.machineKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.artifactKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.taskKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.pluginCollectionKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.workflowRunDataKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.artifactGrant.deleteMany({ where: owned });
    await tx.artifactSharedFolderGrant.deleteMany({ where: { OR: [owned, { createdByAccountId: accountId }] } });
    await tx.artifactSharedFolder.deleteMany({ where: owned });
    await tx.artifactTemplateAcceptedVersion.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.taskGrant.deleteMany({ where: { OR: [owned, { createdByAccountId: accountId }] } });
    await tx.pluginCollectionGrant.deleteMany({ where: { OR: [owned, { createdByAccountId: accountId }] } });
    await tx.savedSecretAccountGrant.deleteMany({ where: { OR: [owned, { createdByAccountId: accountId }] } });
    await tx.savedSecretGroupGrant.deleteMany({ where: { createdByAccountId: accountId } });
    await tx.savedSecretTeamGrant.deleteMany({ where: { createdByAccountId: accountId } });
    await tx.savedSecretResourceKeyEnvelope.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.teamCredentialRecipientMaterial.deleteMany({ where: { recipientAccountId: accountId } });
    await tx.teamCredentialAccountGrant.deleteMany({ where: { accountId } });
    await tx.teamCredentialActivityEvent.deleteMany({ where: { ownerAccountId: accountId } });
    await tx.teamCredentialActivityEvent.updateMany({ where: { actorAccountId: accountId }, data: { actorAccountId: null } });
    await tx.teamProvisionedIdentity.updateMany({ where: { boundAccountId: accountId }, data: { boundAccountId: null } });

    await tx.userFeedItem.deleteMany({ where: { userId: accountId } });
    await tx.userRelationship.deleteMany({ where: { OR: [{ fromUserId: accountId }, { toUserId: accountId }] } });
    await tx.accountSessionFollow.deleteMany({ where: owned });
    await tx.sessionAttentionStanding.deleteMany({ where: owned });
    await tx.accountSessionReadState.deleteMany({ where: owned });
    await tx.sessionAppearance.deleteMany({ where: owned });
    await tx.sessionPin.deleteMany({ where: owned });
    await tx.sessionFolderAssignment.deleteMany({ where: owned });
    await tx.organizationFolderAssignment.deleteMany({ where: owned });
    await tx.sessionOrganizationFolder.deleteMany({ where: owned });
    await tx.sessionOrganizationTag.deleteMany({ where: owned });
    await tx.sessionTagAssignment.deleteMany({ where: owned });
    await tx.sessionOrganizationOrderEntry.deleteMany({ where: owned });
    await tx.sessionOrganizationLabel.deleteMany({ where: owned });
    await tx.sessionOrganizationCheckpoint.deleteMany({ where: owned });
    await tx.sessionSystemRecord.deleteMany({ where: owned });
    await tx.sessionSubagentCustody.deleteMany({ where: owned });
    await tx.sessionSubagentCustodyReceipt.deleteMany({ where: owned });
    await tx.sessionSubagentCustodyRetiredSource.deleteMany({ where: owned });
    await tx.resourceSpaceMembership.deleteMany({ where: owned });
    await tx.reviewRequestedReviewerAccount.deleteMany({ where: owned });
    await tx.reviewVerdict.deleteMany({ where: owned });
    await tx.reviewComment.deleteMany({ where: owned });
    await tx.reviewCommentEvent.deleteMany({ where: owned });
    await tx.reviewCommentPublicationCorrelation.deleteMany({ where: owned });

    await tx.automation.deleteMany({ where: owned });
    await tx.automationRun.deleteMany({ where: { linkedAccountId: accountId } });
    await tx.automationWorkerClaimReceipt.deleteMany({ where: owned });
    await tx.automationEventCatalogState.deleteMany({ where: owned });
    await tx.automationEventSourceCatalogStatus.deleteMany({ where: owned });
    await tx.accountPluginIntent.deleteMany({ where: owned });
    await tx.pluginWebhookEndpointOperation.deleteMany({ where: owned });
    await tx.pluginWebhookDelivery.deleteMany({ where: owned });
    await tx.pluginPermissionGrant.deleteMany({ where: owned });
    await tx.pluginPermissionGrantRequest.deleteMany({ where: owned });
    await tx.pluginPermissionGrantEvent.deleteMany({ where: owned });
    await tx.pluginCollectionCandidatePreparationStage.deleteMany({ where: owned });
    await tx.pluginCollectionRow.deleteMany({ where: owned });
    await tx.pluginCollectionAbsenceEpoch.deleteMany({ where: owned });
    await tx.pluginCollectionIndexState.deleteMany({ where: owned });
    await tx.pluginCollectionRelation.deleteMany({ where: owned });
    await tx.pluginCollectionUsage.deleteMany({ where: owned });
    await tx.pluginCollectionContractUsage.deleteMany({ where: owned });

    // Only the existing hosted deletion can use these provider credential references.
    const connectedRefs = await listOwnedSavedSecretConnectedAccountRefsInTx(tx, {
        ownerAccountId: accountId, resourceIds: savedSecretIds,
    });
    const connected = await readQualifiedConnectedAccountCredentialCustodiesInTx(
        tx, connectedRefs.map(ref => ({ accountId, ref })),
    );
    const retainedTokens = new Set(connected.flatMap(row => row ? [row.id] : []));
    if (retainedTokens.size === 0) {
        await tx.serviceAccountToken.deleteMany({ where: owned });
    } else {
        const tokens = await tx.serviceAccountToken.findMany({ where: owned, select: { id: true } });
        const removed = tokens.map(({ id }) => id).filter(id => !retainedTokens.has(id));
        for (const ids of portableQueryChunks({ values: removed, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.serviceAccountToken.deleteMany({ where: { ...owned, id: { in: [...ids] } } });
        }
    }

    const retainedSecrets = new Set([...savedSecretIds, ...connected.flatMap(row => row?.savedSecretResourceIds ?? [])]);
    const ownedSecrets = { ownerAccountId: accountId };
    if (retainedSecrets.size === 0) {
        await tx.savedSecretResource.deleteMany({ where: ownedSecrets });
    } else {
        const secrets = await tx.savedSecretResource.findMany({ where: ownedSecrets, select: { id: true } });
        const removed = secrets.map(({ id }) => id).filter(id => !retainedSecrets.has(id));
        for (const ids of portableQueryChunks({ values: removed, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.savedSecretResource.deleteMany({ where: { ...ownedSecrets, id: { in: [...ids] } } });
        }
    }
    await tx.connectedServiceAuthGroup.deleteMany({ where: owned });
    await tx.providerAccountUsageRecord.deleteMany({ where: owned });
    await tx.serviceAccountQuotaSnapshot.deleteMany({ where: owned });
    await tx.qualifiedConnectedAccountUsageRefusal.deleteMany({ where: owned });
    await tx.managedMachinePreset.deleteMany({ where: { custodianAccountId: accountId } });
    await tx.machinePool.deleteMany({ where: owned });
    const retainedManaged = new Set(managedIds);
    if (retainedManaged.size === 0) {
        await tx.hostedSandboxLease.deleteMany({ where: owned });
    } else {
        const leases = await tx.hostedSandboxLease.findMany({ where: owned, select: { id: true, managedMachineId: true } });
        const removed = leases.filter(({ managedMachineId }) => !retainedManaged.has(managedMachineId)).map(({ id }) => id);
        for (const ids of portableQueryChunks({ values: removed, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.hostedSandboxLease.deleteMany({ where: { ...owned, id: { in: [...ids] } } });
        }
    }
    await tx.sandboxCreditEntry.deleteMany({ where: owned });

    await tx.voiceSessionLease.deleteMany({ where: owned });
    await tx.voiceConversation.deleteMany({ where: owned });
    await tx.voicePackCreditEntry.deleteMany({ where: owned });
    await tx.usageAccountingProjection.deleteMany({ where: owned });
    await tx.usageCountedConversation.deleteMany({ where: owned });
    await tx.usageCountedSource.deleteMany({ where: owned });
    await tx.hostedUsageAttribution.deleteMany({ where: owned });
    await tx.usageGrant.deleteMany({ where: owned });
    await tx.planGrant.deleteMany({ where: owned });
    await tx.alwaysOnAddOnChange.deleteMany({ where: owned });
    await tx.billingRevenueEntry.updateMany({ where: owned, data: { accountId: null } });
    await tx.teamSeatRequest.deleteMany({ where: owned });
    await tx.accountReferralAttribution.deleteMany({ where: owned });
    await tx.customerReferralReward.deleteMany({ where: { referrerId: accountId } });
    await tx.appleReferralCodeAllocation.updateMany({ where: owned, data: { accountId: null } });
    await tx.teamInvitation.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.teamInvitation.updateMany({ where: { acceptedByAccountId: accountId }, data: { acceptedByAccountId: null } });
    await tx.identityProviderInstance.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.teamIdentityConnection.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
    await tx.gitHubAppRegistration.updateMany({ where: { createdByAccountId: accountId }, data: { createdByAccountId: null } });
}
