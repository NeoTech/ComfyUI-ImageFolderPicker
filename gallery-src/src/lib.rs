//! Thumbnail gallery for the ImageFolderPicker node, compiled to wasm and mounted on a canvas by web/js/imageFolderPicker.js.

use std::sync::{Arc, Mutex};

use eframe::egui::{
    self, Align2, Color32, CornerRadius, FontId, Rect, RichText, Sense, Stroke, StrokeKind, vec2,
};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

const TABS: usize = 5;
const THUMB_SIZES: [u32; 5] = [64, 128, 192, 256, 320];
const SORTS: [(&str, &str); 3] = [("name", "Az"), ("date_desc", "New"), ("date_asc", "Old")];

const BG: Color32 = Color32::from_rgb(20, 23, 28);
const PANEL: Color32 = Color32::from_rgb(28, 32, 39);
const RAISE: Color32 = Color32::from_rgb(38, 43, 52);
const LINE: Color32 = Color32::from_rgb(50, 57, 68);
const TEXT: Color32 = Color32::from_rgb(213, 218, 226);
const DIM: Color32 = Color32::from_rgb(135, 145, 160);
const ACCENT: Color32 = Color32::from_rgb(76, 141, 255);

/// Everything that is saved with the workflow. Python reads folders/selected/overrides; the rest is UI state.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(default)]
struct Saved {
    folders: Vec<String>,
    selected: Vec<String>,
    overrides: Vec<String>,
    sorts: Vec<String>,
    tab: usize,
    thumb: u32,
    hide_folders: bool,
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            folders: vec![String::new(); TABS],
            selected: vec![String::new(); TABS],
            overrides: vec![String::new(); TABS],
            sorts: vec!["name".into(); TABS],
            tab: 0,
            thumb: 128,
            hide_folders: false,
        }
    }
}

impl Saved {
    fn normalized(mut self) -> Self {
        for list in [&mut self.folders, &mut self.selected, &mut self.overrides] {
            list.resize(TABS, String::new());
        }
        self.sorts.resize(TABS, "name".into());
        self.tab = self.tab.min(TABS - 1);
        if !THUMB_SIZES.contains(&self.thumb) {
            self.thumb = 128;
        }
        self
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Listing {
    parent: String,
    subfolders: Vec<Subfolder>,
    images: Vec<ImageInfo>,
}

#[derive(Deserialize, Clone)]
struct Subfolder {
    name: String,
    path: String,
}

#[derive(Deserialize, Clone)]
struct ImageInfo {
    filename: String,
    width: Option<u32>,
    height: Option<u32>,
}

#[derive(Default)]
struct TabView {
    /// Folder the current listing was loaded from
    folder: String,
    listing: Listing,
    loading: bool,
    request: u64,
}

enum Msg {
    Listed { tab: usize, request: u64, result: Result<Listing, String> },
    Deleted { ok: bool },
}

enum Action {
    Select(String),
    OpenFolder(String),
    Preview(usize),
    Delete(String),
}

struct Gallery {
    ctx: egui::Context,
    base: String,
    emit: js_sys::Function,
    resolve_input: js_sys::Function,
    inbox: Arc<Mutex<Vec<Msg>>>,
    saved: Saved,
    last_saved_json: String,
    tabs: Vec<TabView>,
    busy: bool,
    path_edit: String,
    path_synced: (usize, String),
    confirm_delete: Option<String>,
    scroll_to_selected: bool,
}

fn encode(s: &str) -> String {
    js_sys::encode_uri_component(s).into()
}

impl Gallery {
    fn new(cc: &eframe::CreationContext<'_>, base: String, emit: js_sys::Function, resolve_input: js_sys::Function) -> Self {
        egui_extras::install_image_loaders(&cc.egui_ctx);
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = BG;
        visuals.extreme_bg_color = PANEL;
        visuals.widgets.noninteractive.bg_fill = PANEL;
        visuals.widgets.inactive.weak_bg_fill = RAISE;
        visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, LINE);
        visuals.widgets.hovered.weak_bg_fill = RAISE;
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, ACCENT);
        visuals.selection.bg_fill = ACCENT;
        for w in [&mut visuals.widgets.inactive, &mut visuals.widgets.hovered, &mut visuals.widgets.active] {
            w.corner_radius = CornerRadius::same(6);
        }
        cc.egui_ctx.set_visuals(visuals);

        let saved = Saved::default();
        Self {
            ctx: cc.egui_ctx.clone(),
            base,
            emit,
            resolve_input,
            inbox: Arc::default(),
            last_saved_json: serde_json::to_string(&saved).unwrap_or_default(),
            saved,
            tabs: (0..TABS).map(|_| TabView::default()).collect(),
            busy: false,
            path_edit: String::new(),
            path_synced: (usize::MAX, String::new()),
            confirm_delete: None,
            scroll_to_selected: false,
        }
    }

    fn url(&self, route: &str) -> String {
        format!("{}/imagefolderpicker/{route}", self.base)
    }

    /// Folder a tab reads from: navigation override, then a connected input, then the typed path.
    fn effective_folder(&self, tab: usize) -> String {
        if !self.saved.overrides[tab].is_empty() {
            return self.saved.overrides[tab].clone();
        }
        let connected = self.resolve_input.call1(&JsValue::NULL, &JsValue::from(tab as u32)).ok().and_then(|v| v.as_string());
        connected.filter(|s| !s.is_empty()).unwrap_or_else(|| self.saved.folders[tab].clone())
    }

    fn load(&mut self, tab: usize) {
        let folder = self.effective_folder(tab);
        let view = &mut self.tabs[tab];
        view.request += 1;
        view.folder = folder.clone();
        if folder.is_empty() {
            view.listing = Listing::default();
            view.loading = false;
            return;
        }
        view.loading = true;
        let request = view.request;
        let url = format!("{}?folder={}&sort={}", self.url("list"), encode(&folder), encode(&self.saved.sorts[tab]));
        let (inbox, ctx) = (self.inbox.clone(), self.ctx.clone());
        ehttp::fetch(ehttp::Request::get(url), move |response| {
            let result = response
                .map_err(|e| e.to_string())
                .and_then(|r| if r.ok { serde_json::from_slice::<Listing>(&r.bytes).map_err(|e| e.to_string()) } else { Err(format!("HTTP {}", r.status)) });
            inbox.lock().unwrap().push(Msg::Listed { tab, request, result });
            ctx.request_repaint();
        });
        self.post("watch", serde_json::json!({ "folder": folder }));
    }

    fn post(&self, route: &str, body: serde_json::Value) {
        let mut request = ehttp::Request::post(self.url(route), body.to_string().into_bytes());
        request.headers.insert("Content-Type", "application/json");
        ehttp::fetch(request, |_| {});
    }

    fn switch_tab(&mut self, tab: usize) {
        if tab == self.saved.tab {
            return;
        }
        let previous = self.tabs[self.saved.tab].folder.clone();
        self.saved.tab = tab;
        if !previous.is_empty() && previous != self.effective_folder(tab) {
            self.post("unwatch", serde_json::json!({ "folder": previous }));
        }
        self.load(tab);
    }

    fn navigate(&mut self, path: String) {
        let tab = self.saved.tab;
        self.saved.overrides[tab] = path.clone();
        self.saved.folders[tab] = path;
        self.saved.selected[tab].clear();
        self.load(tab);
    }

    fn apply_path(&mut self) {
        let tab = self.saved.tab;
        self.saved.folders[tab] = self.path_edit.trim().to_owned();
        self.saved.overrides[tab].clear();
        self.ctx.forget_all_images();
        self.load(tab);
    }

    fn process_inbox(&mut self) {
        let messages = std::mem::take(&mut *self.inbox.lock().unwrap());
        for message in messages {
            match message {
                Msg::Listed { tab, request, result } => {
                    if self.tabs[tab].request != request {
                        continue;
                    }
                    let view = &mut self.tabs[tab];
                    view.loading = false;
                    view.listing = result.unwrap_or_default();
                    if tab == self.saved.tab && view.listing.images.iter().any(|i| i.filename == self.saved.selected[tab]) {
                        self.scroll_to_selected = true;
                    }
                }
                Msg::Deleted { ok } => {
                    if ok {
                        self.load(self.saved.tab);
                    }
                }
            }
        }
    }

    fn emit(&self, kind: &str, payload: &str) {
        let _ = self.emit.call2(&JsValue::NULL, &kind.into(), &payload.into());
    }

    fn apply(&mut self, action: Action) {
        let tab = self.saved.tab;
        match action {
            Action::Select(name) => self.saved.selected[tab] = name,
            Action::OpenFolder(path) => self.navigate(path),
            Action::Preview(index) => {
                let files: Vec<&str> = self.tabs[tab].listing.images.iter().map(|i| i.filename.as_str()).collect();
                let payload = serde_json::json!({ "folder": self.tabs[tab].folder, "files": files, "index": index });
                self.emit("preview", &payload.to_string());
            }
            Action::Delete(name) => self.confirm_delete = Some(name),
        }
    }

    fn ui_tabs(&mut self, ui: &mut egui::Ui) {
        let spacing = ui.spacing().item_spacing.x;
        let width = (ui.available_width() - spacing * (TABS as f32 - 1.0)) / TABS as f32;
        ui.horizontal(|ui| {
            for i in 0..TABS {
                let marked = if self.saved.selected[i].is_empty() { "" } else { " ✓" };
                let active = i == self.saved.tab;
                let label = RichText::new(format!("Tab {}{marked}", i + 1)).color(if active { Color32::WHITE } else { DIM });
                let button = egui::Button::new(label).fill(if active { ACCENT } else { PANEL }).min_size(vec2(width, 26.0));
                if ui.add(button).clicked() {
                    self.switch_tab(i);
                }
            }
        });
    }

    fn ui_path(&mut self, ui: &mut egui::Ui) {
        let tab = self.saved.tab;
        // Only overwrite the box when the folder it shows changes, so typed text survives until Load is pressed
        let shown = if self.tabs[tab].folder.is_empty() { self.saved.folders[tab].clone() } else { self.tabs[tab].folder.clone() };
        if self.path_synced != (tab, shown.clone()) {
            self.path_edit = shown.clone();
            self.path_synced = (tab, shown);
        }
        ui.horizontal(|ui| {
            let load = ui.add(egui::Button::new(RichText::new("Load").color(Color32::WHITE)).fill(ACCENT).min_size(vec2(56.0, 26.0)));
            let width = ui.available_width();
            let edit = ui.add_sized(
                [width, 26.0],
                egui::TextEdit::singleline(&mut self.path_edit).hint_text("Folder path"),
            );
            if load.clicked() || (edit.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter))) {
                self.apply_path();
            }
        });
    }

    fn ui_controls(&mut self, ui: &mut egui::Ui) {
        let tab = self.saved.tab;
        ui.horizontal_wrapped(|ui| {
            if ui.add_enabled(!self.tabs[tab].listing.parent.is_empty(), egui::Button::new("↑")).on_hover_text("Parent folder").clicked() {
                self.navigate(self.tabs[tab].listing.parent.clone());
            }
            for (key, label) in SORTS {
                if ui.selectable_label(self.saved.sorts[tab] == key, label).clicked() && self.saved.sorts[tab] != key {
                    self.saved.sorts[tab] = key.into();
                    self.load(tab);
                }
            }
            egui::ComboBox::from_id_salt("thumb_size").selected_text(format!("{}px", self.saved.thumb)).width(70.0).show_ui(ui, |ui| {
                for size in THUMB_SIZES {
                    ui.selectable_value(&mut self.saved.thumb, size, format!("{size}px"));
                }
            });
            ui.toggle_value(&mut self.saved.hide_folders, "Dirs").on_hover_text("Show or hide subfolders");
            let has_selection = !self.saved.selected[tab].is_empty();
            if ui.add_enabled(has_selection, egui::Button::new("Sel")).on_hover_text("Scroll to the selected image").clicked() {
                self.scroll_to_selected = true;
            }
            ui.label(RichText::new(self.tabs[tab].listing.images.len().to_string()).color(DIM)).on_hover_text("Images in this folder");
        });
    }

    fn ui_grid(&mut self, ui: &mut egui::Ui) -> Vec<Action> {
        let tab = self.saved.tab;
        let scroll_to_selected = std::mem::take(&mut self.scroll_to_selected);
        let view = &self.tabs[tab];
        let folders: &[Subfolder] = if self.saved.hide_folders { &[] } else { &view.listing.subfolders };
        let images = &view.listing.images;
        let total = folders.len() + images.len();
        let mut actions = Vec::new();

        let frame = egui::Frame::new().fill(BG).stroke(Stroke::new(1.0, LINE)).corner_radius(8).inner_margin(6);
        frame.show(ui, |ui| {
            if view.loading && total == 0 {
                ui.centered_and_justified(|ui| ui.label(RichText::new("Loading…").color(DIM)));
                return;
            }
            if total == 0 {
                ui.centered_and_justified(|ui| ui.label(RichText::new("No images or folders").color(DIM)));
                return;
            }
            let gap = 6.0;
            let thumb = self.saved.thumb as f32;
            let cell = vec2(thumb + 8.0, thumb + 8.0 + 30.0);
            let columns = (((ui.available_width() - 14.0 + gap) / (cell.x + gap)) as usize).max(1);
            let rows = total.div_ceil(columns);
            let selected = &self.saved.selected[tab];

            let mut area = egui::ScrollArea::vertical().auto_shrink([false, false]);
            if scroll_to_selected {
                if let Some(position) = images.iter().position(|i| &i.filename == selected) {
                    area = area.vertical_scroll_offset(((folders.len() + position) / columns) as f32 * (cell.y + gap));
                }
            }
            area.show_rows(ui, cell.y + gap, rows, |ui, range| {
                ui.spacing_mut().item_spacing = vec2(gap, gap);
                for row in range {
                    ui.horizontal(|ui| {
                        for index in row * columns..((row + 1) * columns).min(total) {
                            let folder_url = view.folder.as_str();
                            if let Some(sub) = folders.get(index) {
                                folder_cell(ui, cell, thumb, sub, &mut actions);
                            } else {
                                let image = &images[index - folders.len()];
                                let url = format!(
                                    "{}?folder={}&filename={}&size={}",
                                    self.url("thumbnail"),
                                    encode(folder_url),
                                    encode(&image.filename),
                                    self.saved.thumb
                                );
                                image_cell(ui, cell, thumb, image, index - folders.len(), &url, &image.filename == selected, &mut actions);
                            }
                        }
                    });
                }
            });
        });
        actions
    }

    fn ui_confirm_delete(&mut self, ctx: &egui::Context) {
        let Some(name) = self.confirm_delete.clone() else { return };
        let mut close = false;
        egui::Modal::new(egui::Id::new("confirm_delete")).show(ctx, |ui| {
            ui.set_max_width(260.0);
            ui.heading("Delete file?");
            ui.label(RichText::new(&name).color(DIM));
            ui.label(RichText::new("This cannot be undone.").color(Color32::from_rgb(255, 138, 138)));
            ui.add_space(6.0);
            ui.horizontal(|ui| {
                if ui.button("Cancel").clicked() {
                    close = true;
                }
                if ui.add(egui::Button::new(RichText::new("Delete").color(Color32::WHITE)).fill(Color32::from_rgb(170, 51, 51))).clicked() {
                    close = true;
                    let tab = self.saved.tab;
                    if self.saved.selected[tab] == name {
                        self.saved.selected[tab].clear();
                    }
                    let (inbox, ctx) = (self.inbox.clone(), self.ctx.clone());
                    let mut request = ehttp::Request::post(
                        self.url("delete"),
                        serde_json::json!({ "folder": self.tabs[tab].folder, "filename": name }).to_string().into_bytes(),
                    );
                    request.headers.insert("Content-Type", "application/json");
                    ehttp::fetch(request, move |response| {
                        inbox.lock().unwrap().push(Msg::Deleted { ok: response.map(|r| r.ok).unwrap_or(false) });
                        ctx.request_repaint();
                    });
                }
            });
        });
        if close {
            self.confirm_delete = None;
        }
    }
}

fn paint_name(ui: &egui::Ui, rect: Rect, text: &str, color: Color32) {
    let painter = ui.painter().with_clip_rect(rect);
    let galley = painter.layout_no_wrap(text.to_owned(), FontId::proportional(10.0), color);
    let anchor = if galley.size().x > rect.width() { rect.left_center() } else { rect.center() };
    let align = if galley.size().x > rect.width() { Align2::LEFT_CENTER } else { Align2::CENTER_CENTER };
    painter.text(anchor, align, text, FontId::proportional(10.0), color);
}

fn folder_cell(ui: &mut egui::Ui, cell: egui::Vec2, thumb: f32, sub: &Subfolder, actions: &mut Vec<Action>) {
    let (rect, response) = ui.allocate_exact_size(cell, Sense::click());
    let painter = ui.painter();
    painter.rect_filled(rect, 8, PANEL);
    if response.hovered() {
        painter.rect_stroke(rect, 8, Stroke::new(2.0, LINE), StrokeKind::Inside);
    }
    let thumb_rect = Rect::from_min_size(rect.min + vec2(4.0, 4.0), vec2(thumb, thumb));
    painter.rect_filled(thumb_rect, 5, Color32::from_rgb(43, 42, 34));
    let icon = Rect::from_center_size(thumb_rect.center(), vec2(thumb * 0.5, thumb * 0.38));
    let gold = Color32::from_rgb(218, 176, 47);
    painter.rect_filled(Rect::from_min_size(icon.min - vec2(0.0, icon.height() * 0.18), vec2(icon.width() * 0.4, icon.height() * 0.3)), 3, gold);
    painter.rect_filled(icon, 4, gold);
    paint_name(ui, Rect::from_min_size(rect.min + vec2(4.0, thumb + 8.0), vec2(thumb, 14.0)), &sub.name, TEXT);
    if response.double_clicked() {
        actions.push(Action::OpenFolder(sub.path.clone()));
    }
    response.on_hover_text("Double-click to open");
}

#[allow(clippy::too_many_arguments)]
fn image_cell(ui: &mut egui::Ui, cell: egui::Vec2, thumb: f32, image: &ImageInfo, index: usize, url: &str, selected: bool, actions: &mut Vec<Action>) {
    let (rect, response) = ui.allocate_exact_size(cell, Sense::click());
    let hovered = ui.rect_contains_pointer(rect);
    let painter = ui.painter();
    painter.rect_filled(rect, 8, if selected { RAISE } else { PANEL });
    if selected {
        painter.rect_stroke(rect, 8, Stroke::new(2.0, ACCENT), StrokeKind::Inside);
    } else if hovered {
        painter.rect_stroke(rect, 8, Stroke::new(2.0, LINE), StrokeKind::Inside);
    }
    let thumb_rect = Rect::from_min_size(rect.min + vec2(4.0, 4.0), vec2(thumb, thumb));
    painter.rect_filled(thumb_rect, 5, RAISE);
    ui.put(thumb_rect, egui::Image::from_uri(url.to_owned()).max_size(vec2(thumb, thumb)));
    paint_name(ui, Rect::from_min_size(rect.min + vec2(4.0, thumb + 8.0), vec2(thumb, 14.0)), &image.filename, TEXT);
    if let (Some(w), Some(h)) = (image.width, image.height) {
        paint_name(ui, Rect::from_min_size(rect.min + vec2(4.0, thumb + 22.0), vec2(thumb, 12.0)), &format!("{w}×{h}"), DIM);
    }

    let mut delete_clicked = false;
    if hovered {
        let button = Rect::from_center_size(thumb_rect.right_top() + vec2(-12.0, 12.0), vec2(18.0, 18.0));
        let delete = ui.interact(button, response.id.with("delete"), Sense::click());
        let fill = if delete.hovered() { Color32::from_rgb(204, 68, 68) } else { Color32::from_rgba_unmultiplied(20, 23, 28, 220) };
        ui.painter().circle_filled(button.center(), 9.0, fill);
        ui.painter().text(button.center(), Align2::CENTER_CENTER, "✕", FontId::proportional(10.0), Color32::from_rgb(255, 138, 138));
        if delete.clicked() {
            actions.push(Action::Delete(image.filename.clone()));
            delete_clicked = true;
        }
    }
    if !delete_clicked {
        if response.double_clicked() {
            actions.push(Action::Preview(index));
        } else if response.clicked() {
            actions.push(Action::Select(image.filename.clone()));
        }
    }
}

impl eframe::App for Gallery {
    fn as_any_mut(&mut self) -> Option<&mut dyn std::any::Any> {
        Some(self)
    }

    fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
        self.process_inbox();
        let ctx = ui.ctx().clone();
        let mut actions = Vec::new();

        egui::CentralPanel::default().frame(egui::Frame::new().fill(BG)).show(ui, |ui| {
            ui.add_enabled_ui(!self.busy && self.confirm_delete.is_none(), |ui| {
                ui.spacing_mut().item_spacing = vec2(6.0, 6.0);
                self.ui_tabs(ui);
                self.ui_path(ui);
                self.ui_controls(ui);
                actions = self.ui_grid(ui);
            });
        });
        for action in actions {
            self.apply(action);
        }
        self.ui_confirm_delete(&ctx);

        let json = serde_json::to_string(&self.saved).unwrap_or_default();
        if json != self.last_saved_json {
            self.last_saved_json = json;
            self.emit("changed", "");
        }
    }
}

/// Handle used by the JavaScript shim.
#[derive(Clone)]
#[wasm_bindgen]
pub struct Handle {
    runner: eframe::WebRunner,
}

#[wasm_bindgen]
impl Handle {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Self {
        eframe::WebLogger::init(log::LevelFilter::Warn).ok();
        Self { runner: eframe::WebRunner::new() }
    }

    /// `emit(kind, payload)` receives "changed" and "preview"; `resolve_input(tab)` returns the folder a connected input provides.
    pub async fn start(&self, canvas: web_sys::HtmlCanvasElement, base: String, emit: js_sys::Function, resolve_input: js_sys::Function) -> Result<(), JsValue> {
        // Pointer moves and releases must keep bubbling, otherwise ComfyUI never sees the end of a node resize or drag
        let mut options = eframe::WebOptions::default();
        options.should_stop_propagation = Box::new(|event| !matches!(event, egui::Event::PointerMoved(_) | egui::Event::PointerGone | egui::Event::PointerButton { pressed: false, .. }));
        options.should_prevent_default = Box::new(|event| !matches!(event, egui::Event::PointerMoved(_) | egui::Event::PointerGone | egui::Event::PointerButton { .. }));
        self.runner
            .start(canvas, options, Box::new(move |cc| Ok(Box::new(Gallery::new(cc, base, emit, resolve_input)))))
            .await
    }

    pub fn destroy(&self) {
        self.runner.destroy();
    }

    pub fn has_panicked(&self) -> bool {
        self.runner.has_panicked()
    }

    pub fn panic_message(&self) -> Option<String> {
        self.runner.panic_summary().map(|s| s.message())
    }

    pub fn get_state(&self) -> Option<String> {
        self.runner.app_mut::<Gallery>().and_then(|app| serde_json::to_string(&app.saved).ok())
    }

    /// Replaces the saved state and reloads the active tab.
    pub fn set_state(&self, json: &str) {
        let Ok(saved) = serde_json::from_str::<Saved>(json) else { return };
        if let Some(mut app) = self.runner.app_mut::<Gallery>() {
            app.saved = saved.normalized();
            app.last_saved_json = serde_json::to_string(&app.saved).unwrap_or_default();
            let tab = app.saved.tab;
            app.load(tab);
            app.ctx.request_repaint();
        }
    }

    /// Matches egui's zoom to the graph's CSS scale so pointer positions line up with the drawn UI.
    pub fn set_zoom(&self, zoom: f32) {
        if let Some(app) = self.runner.app_mut::<Gallery>() {
            app.ctx.set_zoom_factor(zoom);
        }
    }

    /// True while a text field has keyboard focus; otherwise the page should keep its shortcuts.
    pub fn wants_keyboard(&self) -> bool {
        self.runner.app_mut::<Gallery>().is_some_and(|app| app.ctx.egui_wants_keyboard_input())
    }

    pub fn set_busy(&self, busy: bool) {
        if let Some(mut app) = self.runner.app_mut::<Gallery>() {
            app.busy = busy;
            app.ctx.request_repaint();
        }
    }

    /// Reloads every tab showing `folder` (case and slash insensitive).
    pub fn refresh_folder(&self, folder: &str) {
        let normalize = |s: &str| s.replace('\\', "/").to_lowercase();
        if let Some(mut app) = self.runner.app_mut::<Gallery>() {
            for tab in 0..TABS {
                if normalize(&app.effective_folder(tab)) == normalize(folder) {
                    app.load(tab);
                }
            }
        }
    }

    /// Reloads one tab, e.g. after its folder input was connected.
    pub fn reload_tab(&self, tab: usize, clear_override: bool) {
        if let Some(mut app) = self.runner.app_mut::<Gallery>().filter(|_| tab < TABS) {
            if clear_override {
                app.saved.overrides[tab].clear();
            }
            app.load(tab);
        }
    }

    /// Selects a file in the active tab (used when the full-size preview closes).
    pub fn select_file(&self, name: &str) {
        if let Some(mut app) = self.runner.app_mut::<Gallery>() {
            let tab = app.saved.tab;
            app.saved.selected[tab] = name.to_owned();
            app.ctx.request_repaint();
        }
    }
}
