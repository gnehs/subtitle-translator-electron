//! Settings left behind by the Electron releases of this app.
//!
//! Electron kept the UI's localStorage in Chromium's LevelDB under the app's
//! data folder. The webview build starts with an empty localStorage, so on
//! first launch the frontend asks for these entries and copies them over.

use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
};

use rusty_leveldb::{DB, LdbIterator, Options};
use tauri::{AppHandle, Manager};

/// Packaged Electron builds served the UI from `file://`; entries from dev
/// servers on other origins are not user settings.
const ORIGIN_PREFIX: &[u8] = b"_file://\x00";

const ELECTRON_DATA_FOLDERS: [&str; 2] = ["subtitle-translator-electron", "Subtitle Translator"];

/// Chromium prefixes each localStorage string with its encoding:
/// 0 for UTF-16LE, 1 for Latin-1.
fn decode_storage_string(bytes: &[u8]) -> Option<String> {
    match bytes.split_first()? {
        (0, rest) => {
            let (pairs, []) = rest.as_chunks::<2>() else {
                return None;
            };
            let units: Vec<u16> = pairs.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
            String::from_utf16(&units).ok()
        }
        (1, rest) => Some(rest.iter().map(|&byte| char::from(byte)).collect()),
        _ => None,
    }
}

fn copy_files(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if entry.file_type()?.is_file() && entry.file_name() != "LOCK" {
            fs::copy(entry.path(), to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

/// Reads a copy, so the Electron data is never modified and a running
/// Electron instance holding the lock does not block the import.
fn read_local_storage(leveldb: &Path) -> Result<HashMap<String, String>, String> {
    let copy = tempfile::tempdir().map_err(|error| error.to_string())?;
    copy_files(leveldb, copy.path()).map_err(|error| error.to_string())?;

    let options = Options {
        create_if_missing: false,
        ..Options::default()
    };
    let mut database = DB::open(copy.path(), options).map_err(|error| error.to_string())?;
    let mut iterator = database.new_iter().map_err(|error| error.to_string())?;

    let mut settings = HashMap::new();
    while let Some((key, value)) = iterator.next() {
        let Some(name) = key.strip_prefix(ORIGIN_PREFIX) else {
            continue;
        };
        if let (Some(name), Some(value)) =
            (decode_storage_string(name), decode_storage_string(&value))
        {
            settings.insert(name, value);
        }
    }
    Ok(settings)
}

fn find_electron_local_storage(app_data: &Path) -> Option<PathBuf> {
    ELECTRON_DATA_FOLDERS
        .iter()
        .map(|folder| app_data.join(folder).join("Local Storage").join("leveldb"))
        .find(|path| path.join("CURRENT").is_file())
}

#[tauri::command]
pub async fn read_legacy_settings(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let app_data = app.path().config_dir().map_err(|error| error.to_string())?;
    match find_electron_local_storage(&app_data) {
        Some(leveldb) => read_local_storage(&leveldb),
        None => Ok(HashMap::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn latin1(text: &str) -> Vec<u8> {
        std::iter::once(1).chain(text.bytes()).collect()
    }

    fn utf16(text: &str) -> Vec<u8> {
        std::iter::once(0)
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect()
    }

    fn storage_key(origin: &str, name: &[u8]) -> Vec<u8> {
        [b"_".as_slice(), origin.as_bytes(), b"\x00", name].concat()
    }

    #[test]
    fn reads_file_origin_settings_in_both_encodings() {
        let directory = tempfile::tempdir().unwrap();
        let leveldb = directory
            .path()
            .join("subtitle-translator-electron/Local Storage/leveldb");
        fs::create_dir_all(&leveldb).unwrap();
        {
            let mut database = DB::open(&leveldb, Options::default()).unwrap();
            database.put(b"VERSION", b"1").unwrap();
            database.put(b"META:file://", b"\x08\x01").unwrap();
            database
                .put(
                    &storage_key("file://", &latin1("api_host")),
                    &latin1("\"https://api.openai.com/v1\""),
                )
                .unwrap();
            database
                .put(
                    &storage_key("file://", &latin1("translate_lang")),
                    &utf16("\"繁體中文\""),
                )
                .unwrap();
            database
                .put(
                    &storage_key("http://localhost:5173", &latin1("model")),
                    &latin1("\"dev\""),
                )
                .unwrap();
            database.flush().unwrap();
        }

        let found = find_electron_local_storage(directory.path()).unwrap();
        let settings = read_local_storage(&found).unwrap();

        assert_eq!(settings.len(), 2);
        assert_eq!(settings["api_host"], "\"https://api.openai.com/v1\"");
        assert_eq!(settings["translate_lang"], "\"繁體中文\"");
    }

    #[test]
    fn missing_electron_data_is_not_an_error() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(find_electron_local_storage(directory.path()), None);
    }

    #[test]
    fn rejects_unknown_and_malformed_encodings() {
        assert_eq!(decode_storage_string(&[2, b'x']), None);
        assert_eq!(decode_storage_string(&[0, 0x41]), None);
        assert_eq!(decode_storage_string(&[]), None);
    }
}
