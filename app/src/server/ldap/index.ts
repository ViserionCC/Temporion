/**
 * LDAP/AD-Modul – öffentliche Schnittstelle (Vertrag: docs/ARCHITECTURE.md, Abschnitt 7).
 *
 * Hinweis für die Login-Route: `ldapAuthenticate` legt KEINE Benutzer an. Die Login-Route
 * provisioniert LDAP/AD-Benutzer beim ersten Login ausschließlich mit Rolle `user`
 * (nie automatisch `admin`), auch wenn noch kein anderer Benutzer existiert.
 */
export { getLdapConfig, getLdapConfigView, saveLdapConfig, isDirectoryLoginEnabled, defaultLdapConfig, ldapConfigInputSchema } from './config';
export type { LdapRuntimeConfig } from './config';
export { ldapAuthenticate, escapeFilterValue, normalizeLoginName } from './auth';
export type { DirectoryUser } from './auth';
export { testLdapConnection } from './test';
export { ldapAdminRouter } from './routes';
