/** Set once the settings of the Electron releases have been imported. */
export const legacySettingsImportedKey = "legacy_electron_settings_imported";

/**
 * Clears every setting. The import marker is kept, so a reset does not bring
 * back the settings imported from the Electron version on the next launch.
 */
export function clearLocalSettings(): void {
  localStorage.clear();
  localStorage.setItem(legacySettingsImportedKey, "1");
}
