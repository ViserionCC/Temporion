/**
 * Fehlerklassen des Crypto-Moduls.
 *
 * DecryptionError enthält bewusst KEINE Details (kein Klartext, kein Schlüsselmaterial,
 * keine Unterscheidung „falscher Schlüssel“ vs. „manipuliert“), damit Fehlermeldungen
 * nicht als Orakel missbraucht werden können.
 */
export class DecryptionError extends Error {
  constructor(message = 'Daten konnten nicht entschlüsselt werden (Schlüssel falsch oder Daten manipuliert).') {
    super(message);
    this.name = 'DecryptionError';
  }
}

/** Konfigurationsfehler beim Laden der Master Keys (Meldung enthält nie Schlüsselmaterial). */
export class CryptoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CryptoConfigError';
  }
}
