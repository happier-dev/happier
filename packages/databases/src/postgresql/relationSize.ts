/** pg_class.relpages is a planner estimate. The physical size functions open
 * user relations with AccessShareLock and can stall catalog reads behind DDL. */
export function postgresqlEstimatedBytes(pages: string): string {
    return `((${pages})::bigint * pg_catalog.current_setting('block_size')::bigint)::text`;
}

// The caller supplies c. Aggregate only its indexes and its TOAST indexes.
export const postgresqlRelationSizeJoin = `
    LEFT JOIN pg_catalog.pg_class toast ON toast.oid = c.reltoastrelid
    LEFT JOIN LATERAL (
        SELECT sum(i.relpages) FILTER (WHERE ix.indrelid = c.oid) AS index_pages,
            sum(i.relpages) FILTER (WHERE ix.indrelid = toast.oid) AS toast_index_pages
        FROM pg_catalog.pg_index ix JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
        WHERE ix.indrelid IN (c.oid, toast.oid) AND ix.indislive
    ) indexes ON c.relkind <> 'v'
    CROSS JOIN LATERAL (
        SELECT c.relpages AS relation_pages, c.relpages::bigint + COALESCE(toast.relpages, 0)
            + COALESCE(indexes.toast_index_pages, 0) AS table_pages,
            COALESCE(indexes.index_pages, 0) AS index_pages
    ) pages
`;

export const postgresqlRelationTotalPages = 'pages.table_pages + pages.index_pages';

export const postgresqlRelationSizeColumns = `
    ${postgresqlEstimatedBytes('pages.relation_pages')} AS relation_bytes,
    ${postgresqlEstimatedBytes('pages.table_pages')} AS table_bytes,
    ${postgresqlEstimatedBytes('pages.index_pages')} AS index_bytes,
    ${postgresqlEstimatedBytes(postgresqlRelationTotalPages)} AS size_bytes`;
