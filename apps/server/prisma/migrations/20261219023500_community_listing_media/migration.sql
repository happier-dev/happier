CREATE TABLE "CommunityIndexListingMedia" (
    "listingId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "contentBytes" BYTEA NOT NULL,
    "byteSize" BIGINT NOT NULL,
    PRIMARY KEY ("listingId", "key"),
    CONSTRAINT "CommunityIndexListingMedia_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "CommunityIndexListing" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
