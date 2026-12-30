/** Recipient credential identity on one Home. A null Team is an Account share. */
export type TeamCredentialCatalogAddress = Readonly<{
    serverId: string;
    teamId: string | null;
}>;
