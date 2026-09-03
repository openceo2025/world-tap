/**
 * D1 schema for the hosted World Tap document-store adapter.
 *
 * The browser domain model intentionally remains path-based.  These tables
 * provide the durable backing without coupling the game UI to SQL details.
 */
export const worldTapTables = {
  documents: 'documents',
  leases: 'leases',
  events: 'events',
} as const;
