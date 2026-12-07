-- CreateTable
CREATE TABLE "CommunityIndexListing" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "publisherAccountId" TEXT,
    "publisherByline" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "markdownDescription" TEXT NOT NULL,
    "galleryKeys" JSONB NOT NULL,
    "tags" JSONB NOT NULL,
    "cover" TEXT,
    "category" TEXT,
    "license" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'live',
    "restrictionReason" TEXT,
    "restrictedBy" TEXT,
    "restrictedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityIndexListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityIndexVersion" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "changelog" TEXT,
    "payloadBytes" BYTEA NOT NULL,
    "assetPackMetadata" JSONB,
    "byteSize" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityIndexVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityIndexReport" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "reporterAccountId" TEXT,
    "kind" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityIndexReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityIndexUse" (
    "listingId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexUse_pkey" PRIMARY KEY ("listingId","accountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexLike" (
    "listingId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexLike_pkey" PRIMARY KEY ("listingId","accountId")
);

-- CreateTable
CREATE TABLE "CommunityIndexFollow" (
    "creatorAccountId" TEXT NOT NULL,
    "followerAccountId" TEXT NOT NULL,

    CONSTRAINT "CommunityIndexFollow_pkey" PRIMARY KEY ("creatorAccountId","followerAccountId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityIndexListing_slug_key" ON "CommunityIndexListing"("slug");

-- CreateIndex
CREATE INDEX "community_listing_publisher_order" ON "CommunityIndexListing"("publisherAccountId", "updatedAt", "id");

-- CreateIndex
CREATE INDEX "community_listing_discovery" ON "CommunityIndexListing"("status", "slug");

-- CreateIndex
CREATE INDEX "community_version_order" ON "CommunityIndexVersion"("listingId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "community_version_exact" ON "CommunityIndexVersion"("listingId", "version");

-- CreateIndex
CREATE INDEX "community_report_queue" ON "CommunityIndexReport"("status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "community_report_listing_status" ON "CommunityIndexReport"("listingId", "status");

-- CreateIndex
CREATE INDEX "community_use_account" ON "CommunityIndexUse"("accountId");

-- CreateIndex
CREATE INDEX "community_like_account" ON "CommunityIndexLike"("accountId");

-- CreateIndex
CREATE INDEX "community_follow_follower_first" ON "CommunityIndexFollow"("followerAccountId", "creatorAccountId");

-- AddForeignKey
ALTER TABLE "CommunityIndexListing" ADD CONSTRAINT "CommunityIndexListing_publisherAccountId_fkey" FOREIGN KEY ("publisherAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexVersion" ADD CONSTRAINT "CommunityIndexVersion_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexReport" ADD CONSTRAINT "CommunityIndexReport_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexReport" ADD CONSTRAINT "CommunityIndexReport_reporterAccountId_fkey" FOREIGN KEY ("reporterAccountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexUse" ADD CONSTRAINT "CommunityIndexUse_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexUse" ADD CONSTRAINT "CommunityIndexUse_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexLike" ADD CONSTRAINT "CommunityIndexLike_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexLike" ADD CONSTRAINT "CommunityIndexLike_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexFollow" ADD CONSTRAINT "CommunityIndexFollow_creatorAccountId_fkey" FOREIGN KEY ("creatorAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityIndexFollow" ADD CONSTRAINT "CommunityIndexFollow_followerAccountId_fkey" FOREIGN KEY ("followerAccountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
