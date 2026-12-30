/**
 * Handgeschriebene, präfixfähige Migrationen (001–007). Die Namen entsprechen den früheren
 * knex-Migrationen, damit bestehende Installationen (Ledger "<prefix>knex_migrations") nahtlos
 * weiterlaufen. Neue Migrationen hier anhängen – nie bestehende ändern.
 */
export interface Migration {
  name: string;
  /** SQL-Anweisungen; {p} wird durch DB_TABLE_PREFIX ersetzt. */
  statements: string[];
}

const T = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

export const migrations: Migration[] = [
  {
    name: '001_initial',
    statements: [
      `CREATE TABLE \`{p}app_settings\` (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
        admin_initialized TINYINT(1) NOT NULL DEFAULT 0,
        registration_enabled TINYINT(1) NOT NULL DEFAULT 1,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ${T}`,
      `CREATE TABLE \`{p}roles\` (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
        name VARCHAR(32) NOT NULL,
        UNIQUE KEY \`{p}roles_name_unique\` (name)
      ) ${T}`,
      `CREATE TABLE \`{p}users\` (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) NOT NULL,
        username_lower VARCHAR(64) NOT NULL,
        email_enc TEXT NULL,
        email_hash CHAR(64) NULL,
        password_hash VARCHAR(255) NULL,
        role_id TINYINT UNSIGNED NOT NULL,
        auth_source ENUM('local','ldap','ad') NOT NULL DEFAULT 'local',
        external_id_hash CHAR(64) NULL,
        active TINYINT(1) NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_login_at DATETIME NULL,
        UNIQUE KEY \`{p}users_username_lower_unique\` (username_lower),
        UNIQUE KEY \`{p}users_email_hash_unique\` (email_hash),
        KEY \`{p}users_external_id_hash_index\` (external_id_hash),
        CONSTRAINT \`{p}users_role_id_foreign\` FOREIGN KEY (role_id) REFERENCES \`{p}roles\` (id)
      ) ${T}`,
      `CREATE TABLE \`{p}sessions\` (
        id CHAR(64) NOT NULL PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        created_at DATETIME NOT NULL,
        last_seen_at DATETIME NOT NULL,
        expires_at DATETIME NOT NULL,
        ip VARCHAR(45) NULL,
        KEY \`{p}sessions_expires_at_index\` (expires_at),
        CONSTRAINT \`{p}sessions_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}encryption_keys\` (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        key_version INT NOT NULL,
        wrapped_dek TEXT NOT NULL,
        master_key_id VARCHAR(32) NOT NULL,
        status ENUM('active','retired') NOT NULL DEFAULT 'active',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        rotated_at DATETIME NULL,
        UNIQUE KEY \`{p}encryption_keys_user_id_key_version_unique\` (user_id, key_version),
        CONSTRAINT \`{p}encryption_keys_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}user_settings\` (
        user_id INT UNSIGNED NOT NULL PRIMARY KEY,
        payload_enc MEDIUMTEXT NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`{p}user_settings_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}work_entries\` (
        id CHAR(36) NOT NULL PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        day_key CHAR(64) NOT NULL,
        payload_enc TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY \`{p}work_entries_user_id_day_key_unique\` (user_id, day_key),
        CONSTRAINT \`{p}work_entries_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}work_intervals\` (
        id CHAR(36) NOT NULL PRIMARY KEY,
        entry_id CHAR(36) NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        kind ENUM('work','break') NOT NULL,
        position INT NOT NULL,
        payload_enc TEXT NOT NULL,
        CONSTRAINT \`{p}work_intervals_entry_id_foreign\` FOREIGN KEY (entry_id) REFERENCES \`{p}work_entries\` (id) ON DELETE CASCADE,
        CONSTRAINT \`{p}work_intervals_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}absences\` (
        id CHAR(36) NOT NULL PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        day_key CHAR(64) NOT NULL,
        payload_enc TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY \`{p}absences_user_id_day_key_unique\` (user_id, day_key),
        CONSTRAINT \`{p}absences_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
      `CREATE TABLE \`{p}ldap_settings\` (
        kind ENUM('ldap','ad') NOT NULL PRIMARY KEY,
        enabled TINYINT(1) NOT NULL DEFAULT 0,
        config_json TEXT NOT NULL,
        bind_password_enc TEXT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_by INT UNSIGNED NULL
      ) ${T}`,
      `CREATE TABLE \`{p}audit_logs\` (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        actor_user_id INT UNSIGNED NULL,
        action VARCHAR(64) NOT NULL,
        target_type VARCHAR(32) NULL,
        target_id VARCHAR(64) NULL,
        ip VARCHAR(45) NULL,
        details TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY \`{p}audit_logs_actor_user_id_index\` (actor_user_id),
        KEY \`{p}audit_logs_created_at_index\` (created_at)
      ) ${T}`,
      "INSERT INTO `{p}roles` (id, name) VALUES (1, 'admin'), (2, 'user')",
      'INSERT INTO `{p}app_settings` (id, admin_initialized, registration_enabled, updated_at) VALUES (1, 0, 1, UTC_TIMESTAMP())',
    ],
  },
  {
    // Frühere eigene Vorlagen pro Benutzer (heute ungenutzt; Tabelle bleibt für bestehende Installationen).
    name: '002_export_templates',
    statements: [
      `CREATE TABLE \`{p}export_templates\` (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        payload_enc MEDIUMTEXT NOT NULL,
        file_enc LONGTEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY \`{p}export_templates_user_id_index\` (user_id),
        CONSTRAINT \`{p}export_templates_user_id_foreign\` FOREIGN KEY (user_id) REFERENCES \`{p}users\` (id) ON DELETE CASCADE
      ) ${T}`,
    ],
  },
  {
    name: '003_branding',
    statements: [
      `CREATE TABLE \`{p}branding\` (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
        default_accent VARCHAR(7) NULL,
        logo_mime VARCHAR(32) NULL,
        logo_data MEDIUMBLOB NULL,
        logo_version INT UNSIGNED NOT NULL DEFAULT 0,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ${T}`,
      'INSERT INTO `{p}branding` (id, updated_at) VALUES (1, UTC_TIMESTAMP())',
    ],
  },
  {
    name: '004_features',
    statements: [
      'ALTER TABLE `{p}app_settings` ADD COLUMN feature_comp_time TINYINT(1) NOT NULL DEFAULT 1, ADD COLUMN feature_overtime TINYINT(1) NOT NULL DEFAULT 1',
    ],
  },
  {
    name: '005_app_name',
    statements: ['ALTER TABLE `{p}branding` ADD COLUMN app_name VARCHAR(60) NULL'],
  },
  {
    name: '006_org_templates',
    statements: [
      `CREATE TABLE \`{p}org_templates\` (
        id VARCHAR(36) NOT NULL PRIMARY KEY,
        payload_enc MEDIUMTEXT NOT NULL,
        file_enc LONGTEXT NOT NULL,
        created_by INT UNSIGNED NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT \`{p}org_templates_created_by_foreign\` FOREIGN KEY (created_by) REFERENCES \`{p}users\` (id) ON DELETE SET NULL
      ) ${T}`,
    ],
  },
  {
    // Bestehende Benutzer bleiben ohne Unternehmen, bestehende Vorlagen gelten weiter für alle (NULL).
    name: '007_organizations',
    statements: [
      `CREATE TABLE \`{p}organizations\` (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(80) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY \`{p}organizations_name_unique\` (name)
      ) ${T}`,
      `ALTER TABLE \`{p}users\` ADD COLUMN organization_id INT UNSIGNED NULL,
        ADD CONSTRAINT \`{p}users_organization_id_foreign\` FOREIGN KEY (organization_id) REFERENCES \`{p}organizations\` (id)`,
      `ALTER TABLE \`{p}org_templates\` ADD COLUMN organization_id INT UNSIGNED NULL,
        ADD CONSTRAINT \`{p}org_templates_organization_id_foreign\` FOREIGN KEY (organization_id) REFERENCES \`{p}organizations\` (id) ON DELETE CASCADE`,
      "INSERT INTO `{p}roles` (id, name) VALUES (3, 'org_admin')",
    ],
  },
];
