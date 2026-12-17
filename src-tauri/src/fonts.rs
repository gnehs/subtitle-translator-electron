//! Installed font families for the ASS font picker. WebKit has no
//! `queryLocalFonts`, so the list comes from the system font directories.

use std::collections::BTreeSet;

#[tauri::command]
pub async fn list_system_font_families() -> Vec<String> {
    let mut database = fontdb::Database::new();
    database.load_system_fonts();
    database
        .faces()
        .filter_map(|face| face.families.first())
        .map(|(family, _language)| family.trim().to_owned())
        .filter(|family| !family.is_empty() && !family.starts_with('.'))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}
