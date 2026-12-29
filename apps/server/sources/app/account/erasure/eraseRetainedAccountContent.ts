import { listOwnedSavedSecretConnectedAccountRefsInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readQualifiedConnectedAccountCredentialCustodyInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { readHostedCredentialRef, readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';

type RetainedMachine = Parameters<typeof readHostedCredentialRef>[0] & Readonly<{ id: string }>;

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

    if (managedIds.length > 0) {
        await tx.machine.updateMany({
            where: { ...owned, managedResource: { id: { in: managedIds } } },
            data: { metadata: '', metadataBytes: null, daemonState: null, daemonStateBytes: null, dataEncryptionKey: null },
        });
        for (const machine of machines) {
            const admitted = readManagedAdmissionState(machine.admittedInput);
            const { agentStart, ...homeCreation } = admitted.homeCreation ?? {};
            await tx.managedMachine.update({
                where: { id: machine.id },
                data: {
                    machineSetup: DbNull,
                    ...(agentStart !== undefined ? { admittedInput: { ...admitted, homeCreation } } : {}),
                },
                select: { id: true },
            });
        }
    }

    // The erasure fence still reads the Account's encryption mode and public key binding.
    await tx.account.update({ where: { id: accountId }, data: {
        name: null, firstName: null, lastName: null, username: null, avatar: DbNull,
        settings: null, remoteAlertPolicy: DbNull, machineDriveReach: DbNull,
        encryptionOffStatement: null, deliveryMutes: null, preferredHomeServerIdentityId: null,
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
    await tx.artifactRevision.deleteMany({ where: { artifact: owned } });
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
    const connected = (await Promise.all(connectedRefs.map(ref =>
        readQualifiedConnectedAccountCredentialCustodyInTx(tx, { accountId, ref }),
    ))).flatMap(rows => rows ? [rows] : []);
    await tx.serviceAccountToken.deleteMany({ where: { ...owned, id: { notIn: connected.map(row => row.id) } } });
    await tx.savedSecretResource.deleteMany({ where: { ownerAccountId: accountId, id: {
        notIn: [...savedSecretIds, ...connected.flatMap(row => row.savedSecretResourceIds)],
    } } });
    await tx.connectedServiceAuthGroup.deleteMany({ where: owned });
    await tx.providerAccountUsageRecord.deleteMany({ where: owned });
    await tx.serviceAccountQuotaSnapshot.deleteMany({ where: owned });
    await tx.qualifiedConnectedAccountUsageRefusal.deleteMany({ where: owned });
    await tx.managedMachinePreset.deleteMany({ where: { custodianAccountId: accountId } });
    await tx.machinePool.deleteMany({ where: owned });
    await tx.hostedSandboxLease.deleteMany({ where: { ...owned, managedMachineId: { notIn: managedIds } } });
    await tx.sandboxCreditEntry.deleteMany({ where: owned });

    await tx.voiceSessionLease.deleteMany({ where: owned });
    await tx.voiceConversation.deleteMany({ where: owned });
    await tx.voicePackCreditEntry.deleteMany({ where: owned });
    await tx.usageAccountingProjection.deleteMany({ where: owned });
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
