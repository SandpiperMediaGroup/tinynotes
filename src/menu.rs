//! The app's menu bar (macOS) or window menu (Windows, Linux). It replaces the old header
//! dropdown: views, the notes folder, topics, settings and help all live here.
//! Custom items are forwarded to the main window as a `menu` event carrying the item id.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// Items whose text or check mark follows the app's state.
pub struct MenuState {
    pub folder: MenuItem<Wry>,
    pub sidebar: CheckMenuItem<Wry>,
    pub props: CheckMenuItem<Wry>,
    pub wide: CheckMenuItem<Wry>,
    pub views: Vec<(String, CheckMenuItem<Wry>)>,
    pub modes: Vec<(String, CheckMenuItem<Wry>)>,
    pub groups: Vec<(String, CheckMenuItem<Wry>)>,
    pub orders: Vec<(String, CheckMenuItem<Wry>)>,
    pub sizes: Vec<(String, CheckMenuItem<Wry>)>,
}

// ⌃⌘S on a Mac, as in Notes; Ctrl+Shift+S elsewhere, since Ctrl+Ctrl can't be pressed.
#[cfg(target_os = "macos")]
const SIDEBAR_KEY: &str = "Ctrl+Cmd+S";
#[cfg(not(target_os = "macos"))]
const SIDEBAR_KEY: &str = "Ctrl+Shift+S";

fn item(app: &AppHandle, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, text, true, accel)
}
fn check(app: &AppHandle, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<CheckMenuItem<Wry>> {
    CheckMenuItem::with_id(app, id, text, true, false, accel)
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let mac = cfg!(target_os = "macos");
    let menu = Menu::new(app)?;

    if mac {
        let about = item(app, "about", "About TinyNotes", None)?;
        let settings = item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?;
        let updates = item(app, "updates", "Check for Updates…", None)?;
        menu.append(&Submenu::with_items(app, "TinyNotes", true, &[
            &about, &settings, &updates, &sep()?,
            &PredefinedMenuItem::services(app, None)?, &sep()?,
            &PredefinedMenuItem::hide(app, None)?, &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?, &sep()?,
            &PredefinedMenuItem::quit(app, None)?,
        ])?)?;
    }

    let folder = MenuItem::with_id(app, "folder-path", "No folder chosen", false, None::<&str>)?;
    let file = Submenu::with_items(app, "File", true, &[
        &item(app, "new-note", "New Note", Some("CmdOrCtrl+N"))?,
        &item(app, "new-topic", "New Topic…", Some("CmdOrCtrl+Shift+N"))?,
        &item(app, "sticky", "Open as Sticky Note", Some("CmdOrCtrl+Alt+S"))?,
        &Submenu::with_items(app, "Sticky Notes", true, &[
            &item(app, "stickies-copy", "Copy All Sticky Notes", None)?,
            &item(app, "stickies-arrange", "Arrange Sticky Notes", None)?,
            &item(app, "stickies-toggle", "Hide or Show Sticky Notes", None)?,
        ])?,
        &sep()?,
        &MenuItem::with_id(app, "folder-label", "Notes Folder", false, None::<&str>)?,
        &folder,
        &item(app, "change-folder", "Change Folder…", None)?,
        &item(app, "reveal-folder", if mac { "Reveal in Finder" } else if cfg!(windows) { "Show in File Explorer" } else { "Open Notes Folder" }, None)?,
        &item(app, "organize", "Organize Topics…", None)?,
        &sep()?,
        &PredefinedMenuItem::close_window(app, Some("Close Window"))?,
    ])?;
    if !mac {
        file.append(&sep()?)?;
        file.append(&item(app, "settings", "Settings…", Some("CmdOrCtrl+,"))?)?;
        file.append(&item(app, "quit", "Quit TinyNotes", Some("CmdOrCtrl+Q"))?)?;
    }
    menu.append(&file)?;

    // Standard editing items; on macOS, copy and paste only work when these exist.
    menu.append(&Submenu::with_items(app, "Edit", true, &[
        &PredefinedMenuItem::undo(app, None)?, &PredefinedMenuItem::redo(app, None)?, &sep()?,
        &PredefinedMenuItem::cut(app, None)?, &PredefinedMenuItem::copy(app, None)?,
        &PredefinedMenuItem::paste(app, None)?, &PredefinedMenuItem::select_all(app, None)?, &sep()?,
        &item(app, "copy-note", "Copy Note", Some("CmdOrCtrl+Shift+C"))?, &sep()?,
        &item(app, "insert-table", "Insert Table", None)?, &sep()?,
        &item(app, "find", "Search Notes…", None)?,
        &item(app, "find-note", "Find in Note…", Some("CmdOrCtrl+F"))?,
        &item(app, "commands", "All Commands…", None)?,
    ])?)?;

    let views: Vec<(String, CheckMenuItem<Wry>)> = [("recent", "All Notes", "CmdOrCtrl+1"), ("starred", "Starred", "CmdOrCtrl+2"), ("agents", "From Agents", "CmdOrCtrl+3")]
        .iter().map(|(id, t, k)| Ok((id.to_string(), check(app, &format!("view:{id}"), t, Some(k))?))).collect::<tauri::Result<_>>()?;
    let sidebar = check(app, "toggle-sidebar", "Show Sidebar", Some(SIDEBAR_KEY))?;
    let props = check(app, "toggle-props", "Show Properties", Some("CmdOrCtrl+Alt+P"))?;
    let wide = check(app, "toggle-wide", "Wide Width", None)?;
    let modes: Vec<(String, CheckMenuItem<Wry>)> = [("rich", "Rich Text"), ("markdown", "Markdown"), ("code", "Code")]
        .iter().map(|(id, t)| Ok((id.to_string(), check(app, &format!("mode:{id}"), t, None)?))).collect::<tauri::Result<_>>()?;
    let groups: Vec<(String, CheckMenuItem<Wry>)> = [("updated", "Updated"), ("topic", "Topic"), ("agent", "Agent"), ("none", "None")]
        .iter().map(|(id, t)| Ok((id.to_string(), check(app, &format!("group:{id}"), t, None)?))).collect::<tauri::Result<_>>()?;
    let orders: Vec<(String, CheckMenuItem<Wry>)> = [("updated", "Updated"), ("title", "Title")]
        .iter().map(|(id, t)| Ok((id.to_string(), check(app, &format!("order:{id}"), t, None)?))).collect::<tauri::Result<_>>()?;
    let sizes: Vec<(String, CheckMenuItem<Wry>)> = [("small", "Small"), ("default", "Default"), ("large", "Large"), ("larger", "Larger")]
        .iter().map(|(id, t)| Ok((id.to_string(), check(app, &format!("size:{id}"), t, None)?))).collect::<tauri::Result<_>>()?;

    let view = Submenu::new(app, "View", true)?;
    for (_, v) in &views { view.append(v)?; }
    view.append(&sep()?)?;
    view.append(&sidebar)?;
    view.append(&props)?;
    view.append(&wide)?;
    let style = Submenu::new(app, "Editing Style", true)?;
    for (_, m) in &modes { style.append(m)?; }
    style.append(&sep()?)?;
    style.append(&item(app, "mode-next", "Next Style", Some("CmdOrCtrl+/"))?)?;
    view.append(&style)?;
    view.append(&sep()?)?;
    let group = Submenu::new(app, "Group By", true)?;
    for (_, g) in &groups { group.append(g)?; }
    group.append(&sep()?)?;
    group.append(&item(app, "group-reverse", "Reverse Group Order", None)?)?;
    view.append(&group)?;
    let order = Submenu::new(app, "Order By", true)?;
    for (_, o) in &orders { order.append(o)?; }
    order.append(&sep()?)?;
    order.append(&item(app, "order-reverse", "Reverse Note Order", None)?)?;
    view.append(&order)?;
    let size = Submenu::new(app, "Text Size", true)?;
    for (_, s) in &sizes { size.append(s)?; }
    size.append(&sep()?)?;
    size.append(&item(app, "size-up", "Bigger", Some("CmdOrCtrl+="))?)?;
    size.append(&item(app, "size-down", "Smaller", Some("CmdOrCtrl+-"))?)?;
    size.append(&item(app, "size-reset", "Default Size", Some("CmdOrCtrl+0"))?)?;
    view.append(&size)?;
    if mac {
        view.append(&sep()?)?;
        view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;
    }
    menu.append(&view)?;

    if mac {
        menu.append(&Submenu::with_items(app, "Window", true, &[
            &PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
        ])?)?;
    }

    menu.append(&Submenu::with_items(app, "Help", true, &[
        &item(app, "basics", "TinyNotes Basics", None)?,
        &item(app, "shortcuts", "Keyboard Shortcuts", None)?,
        &item(app, "agents", "Connect Your Agents…", None)?,
        &sep()?,
        &item(app, "github", "TinyNotes on GitHub", None)?,
    ])?)?;

    app.manage(MenuState { folder, sidebar, props, wide, views, modes, groups, orders, sizes });
    Ok(menu)
}

/// The whole menu, kept for the header's menu button on Windows and Linux.
pub struct AppMenu(pub Menu<Wry>);

/// Shows the menu: the menu bar on macOS. On Windows and Linux the main window draws its own
/// title bar, so the menu opens from a button in the header instead of a row under the title.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let menu = build(app)?;
    if cfg!(target_os = "macos") {
        app.set_menu(menu)?;
    } else {
        app.manage(AppMenu(menu));
    }
    app.on_menu_event(|app, e| {
        let id = e.id.as_ref().to_string();
        if id == "quit" { app.exit(0); return; }
        // Sticky note items (from the menu or the tray, whose items also come here) work without
        // bringing the main window forward.
        if id.starts_with("stickies-") { stickies_menu(app, &id); return; }
        if id == "copy-note" || id == "find-note" {
            // For the note in the window in front: a sticky note, or the main window.
            let front = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false))
                .map(|w| w.label().to_string()).unwrap_or_else(|| "main".into());
            let _ = app.emit(&id, front);
            return;
        }
        if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.set_focus(); }
        let _ = app.emit_to("main", "menu", id);
    });
    Ok(())
}

/// Sticky Notes items, from the menu or the tray.
pub fn stickies_menu(app: &AppHandle, id: &str) {
    match id {
        "stickies-copy" => { let _ = app.emit_to("main", "menu", id); }
        "stickies-arrange" => { let _ = crate::arrange::arrange_stickies(app.clone()); }
        "stickies-toggle" => { let _ = crate::arrange::set_stickies_visible(app.clone(), !crate::arrange::any_visible(app)); }
        _ => {}
    }
}

/// Opens the menu under the header's menu button (Windows and Linux).
#[tauri::command]
pub fn show_app_menu(window: tauri::Window, x: f64, y: f64) {
    let app = window.app_handle().clone();
    if let Some(m) = app.try_state::<AppMenu>() {
        let _ = window.popup_menu_at(&m.0, tauri::LogicalPosition::new(x, y));
    }
}

#[tauri::command]
pub fn quit_app(app: AppHandle) { app.exit(0); }

pub fn set_folder(app: &AppHandle, label: &str) {
    if let Some(m) = app.try_state::<MenuState>() { let _ = m.folder.set_text(label); }
}

/// Puts check marks where the main window's state says.
#[tauri::command]
pub fn sync_menu(app: AppHandle, view: String, sidebar: bool, props: bool, wide: bool, mode: String, group: String, order: String, size: String) {
    let Some(m) = app.try_state::<MenuState>() else { return };
    let _ = m.sidebar.set_checked(sidebar);
    let _ = m.props.set_checked(props);
    let _ = m.wide.set_checked(wide);
    for (list, cur) in [(&m.views, &view), (&m.modes, &mode), (&m.groups, &group), (&m.orders, &order), (&m.sizes, &size)] {
        for (id, item) in list.iter() { let _ = item.set_checked(id == cur); }
    }
}
