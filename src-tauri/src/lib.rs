mod fonts;
mod host;
mod legacy;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init())
        .invoke_handler(tauri::generate_handler![
            fonts::list_system_font_families,
            host::get_file_info,
            host::read_text_file,
            host::read_text_file_if_exists,
            host::remove_file_if_exists,
            host::rename_path,
            host::resolve_real_path,
            host::write_text_file_atomic,
            legacy::read_legacy_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Subtitle Translator application");
}
