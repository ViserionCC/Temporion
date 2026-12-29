/**
 * Master-Key-Rotation: wrappt alle Benutzer-DEKs mit dem aktiven MASTER_KEY (MASTER_KEY_ID) neu
 * und verschlüsselt System-Envelopes (E-Mail, LDAP-Bind-Passwort) neu. Idempotent, eine Transaktion.
 *
 * Ablauf (siehe docs/SECURITY.md):
 *   1. Neuen Key erzeugen (npm run genkey)
 *   2. .env: MASTER_KEY=<neu>, MASTER_KEY_ID=<neue id>, MASTER_KEYS_PREVIOUS=<alte id>:<alter key>
 *   3. npm run rotate-master-key   (Docker: docker compose exec app node .output/cli/rotate-master-key.mjs)
 *   4. Wenn "Verbleibend unter altem Key: 0": MASTER_KEYS_PREVIOUS leeren, App neu starten
 */
import { loadInfisicalOrExit } from '../src/server/infisical';

await loadInfisicalOrExit();
// Erst danach laden: diese Module lesen beim Import die Konfiguration
const { closeDb } = await import('../src/server/db');
const { getEncryptionStatus, initCrypto, rotateMasterKey } = await import('../src/server/crypto/index');

async function main(): Promise<void> {
  initCrypto();
  const r = await rotateMasterKey();
  const status = await getEncryptionStatus();
  console.log(`Aktiver Master Key:                 ${r.activeMasterKeyId}`);
  console.log(`Neu gewrappte Benutzerschlüssel:    ${r.rewrappedKeys}`);
  console.log(`Bereits aktuelle Benutzerschlüssel: ${r.alreadyCurrent}`);
  console.log(`Neu verschlüsselte Systemwerte:     ${r.systemReencrypted}`);
  console.log(`Aktualisierte E-Mail-Indizes:       ${r.emailHashesUpdated}`);
  console.log(`Verbleibend unter altem Key:        ${status.keysOnOldMaster}`);
  if (status.keysOnOldMaster === 0 && status.previousMasterKeyIds.length > 0) {
    console.log('Rotation abgeschlossen. MASTER_KEYS_PREVIOUS kann jetzt geleert werden (alten Key sicher archivieren).');
  }
}

main()
  .then(() => closeDb())
  .catch(async (err: unknown) => {
    // Nur die Meldung ausgeben – niemals Schlüsselmaterial oder Umgebungsvariablen.
    console.error(`Rotation fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
    await closeDb().catch(() => undefined);
    process.exitCode = 1;
  });
