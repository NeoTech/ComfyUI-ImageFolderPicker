/**
 * Image Folder Picker - Frontend Extension for ComfyUI
 * Displays folder images as selectable thumbnails with 5 tabs (DOM widget; Nodes 2.0 compatible)
 */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

// Pause folder watching during workflow execution
let _executionInProgress = false;

// Dim every gallery while a workflow runs
function _redrawAllIFPNodes() {
    setAllBusy(_executionInProgress);
}

api.addEventListener("execution_start", async () => {
    _executionInProgress = true;
    _redrawAllIFPNodes();
    try {
        await api.fetchApi("/imagefolderpicker/pause", { method: "POST" });
    } catch (e) { /* ignore */ }
});

api.addEventListener("executing", async (event) => {
    // When node_id is null, execution has finished
    if (event.detail === null && _executionInProgress) {
        _executionInProgress = false;
        _redrawAllIFPNodes();
        try {
            await api.fetchApi("/imagefolderpicker/resume", { method: "POST" });
        } catch (e) { /* ignore */ }
    }
});

// Listen for folder change events from Python (via WebSocket)
api.addEventListener("imagefolderpicker.folder_changed", (event) => {
    const changedFolder = event.detail?.folder;
    if (!changedFolder) return;
    
    for (const node of _ifpNodes) {
        
        for (let i = 0; i < 5; i++) {
            try {
                const watchedFolder = node.getFolderPath?.(i);
                // Normalize paths for comparison (handle slashes)
                const normalizedWatched = watchedFolder?.replace(/\\/g, '/').toLowerCase() || '';
                const normalizedChanged = changedFolder.replace(/\\/g, '/').toLowerCase();
                
                if (normalizedWatched === normalizedChanged) {
                    node.loadImages(i);
                }
            } catch (e) {
                // Ignore errors for nodes that aren't fully initialized
            }
        }
    }
});

// Thumbnail size options
const THUMBNAIL_SIZES = [64, 128, 192, 256, 320];
const DEFAULT_THUMBNAIL_SIZE = 128;

// Global preview overlay element
let previewOverlay = null;
let previewKeyHandler = null;

function showPreviewOverlay(imageSrc, filename, onClose, onPrev, onNext, hasPrev, hasNext) {
    // Create overlay if doesn't exist
    if (!previewOverlay) {
        previewOverlay = document.createElement('div');
        previewOverlay.id = 'ifp-preview-overlay';
        previewOverlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            background: rgba(0, 0, 0, 0.92);
            z-index: 99999;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            cursor: pointer;
        `;
        document.body.appendChild(previewOverlay);
    }
    
    // Build navigation buttons
    const prevBtnStyle = hasPrev 
        ? 'background: #444; cursor: pointer; opacity: 1;'
        : 'background: #222; cursor: default; opacity: 0.3;';
    const nextBtnStyle = hasNext 
        ? 'background: #444; cursor: pointer; opacity: 1;'
        : 'background: #222; cursor: default; opacity: 0.3;';
    
    previewOverlay.innerHTML = `
        <div style="position: absolute; top: 15px; right: 20px; width: 36px; height: 36px; 
                    background: #c44; border-radius: 4px; display: flex; align-items: center; 
                    justify-content: center; cursor: pointer; font-size: 20px; color: white;
                    font-weight: bold;" id="ifp-close-btn">✕</div>
        <div style="position: absolute; left: 20px; top: 50%; transform: translateY(-50%); 
                    width: 50px; height: 80px; ${prevBtnStyle}
                    border-radius: 4px; display: flex; align-items: center; justify-content: center;
                    font-size: 28px; color: white;" id="ifp-prev-btn">◀</div>
        <div style="position: absolute; right: 20px; top: 50%; transform: translateY(-50%); 
                    width: 50px; height: 80px; ${nextBtnStyle}
                    border-radius: 4px; display: flex; align-items: center; justify-content: center;
                    font-size: 28px; color: white;" id="ifp-next-btn">▶</div>
        <div style="background: repeating-conic-gradient(#999 0% 25%, #ccc 0% 50%) 50% / 20px 20px;
                    border: 3px solid #4a9eff; border-radius: 4px; display: inline-block;
                    max-width: calc(90vw - 160px); max-height: 90vh;">
            <img src="${imageSrc}" style="max-width: calc(90vw - 160px); max-height: 90vh; object-fit: contain; 
                 display: block;" />
        </div>
        <div style="color: #ccc; font-size: 14px; margin-top: 12px; font-family: Arial, sans-serif;">
            ${filename}
        </div>
    `;
    
    previewOverlay.style.display = 'flex';
    
    // Remove previous key handler if any
    if (previewKeyHandler) {
        document.removeEventListener('keydown', previewKeyHandler);
    }
    
    // Close handler
    const closeHandler = (e) => {
        const target = e.target;
        if (target === previewOverlay || target.id === 'ifp-close-btn' || target.closest('#ifp-close-btn')) {
            hidePreviewOverlay();
            onClose?.();
        } else if ((target.id === 'ifp-prev-btn' || target.closest('#ifp-prev-btn')) && hasPrev) {
            e.stopPropagation();
            onPrev?.();
        } else if ((target.id === 'ifp-next-btn' || target.closest('#ifp-next-btn')) && hasNext) {
            e.stopPropagation();
            onNext?.();
        }
    };
    
    // Key handler for arrow keys and escape
    previewKeyHandler = (e) => {
        if (e.key === 'Escape') {
            hidePreviewOverlay();
            onClose?.();
        } else if (e.key === 'ArrowLeft' && hasPrev) {
            e.preventDefault();
            onPrev?.();
        } else if (e.key === 'ArrowRight' && hasNext) {
            e.preventDefault();
            onNext?.();
        }
    };
    
    previewOverlay.onclick = closeHandler;
    document.addEventListener('keydown', previewKeyHandler);
}

function hidePreviewOverlay() {
    if (previewOverlay) {
        previewOverlay.style.display = 'none';
        previewOverlay.onclick = null;
    }
    if (previewKeyHandler) {
        document.removeEventListener('keydown', previewKeyHandler);
        previewKeyHandler = null;
    }
}

// Delete confirmation modal
let deleteConfirmOverlay = null;

function showDeleteConfirmation(filename, onConfirm, onCancel) {
    // Create overlay if doesn't exist
    if (!deleteConfirmOverlay) {
        deleteConfirmOverlay = document.createElement('div');
        deleteConfirmOverlay.id = 'ifp-delete-confirm-overlay';
        deleteConfirmOverlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            background: rgba(0, 0, 0, 0.85);
            z-index: 99999;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
        `;
        document.body.appendChild(deleteConfirmOverlay);
    }
    
    deleteConfirmOverlay.innerHTML = `
        <div style="background: #2a2020; border: 2px solid #c44; border-radius: 8px; padding: 24px 32px;
                    max-width: 400px; text-align: center; font-family: Arial, sans-serif;">
            <div style="font-size: 48px; margin-bottom: 16px;">🗑️</div>
            <div style="color: #ff6666; font-size: 18px; font-weight: bold; margin-bottom: 12px;">
                Delete File?
            </div>
            <div style="color: #ccc; font-size: 14px; margin-bottom: 8px; word-break: break-all;">
                ${filename}
            </div>
            <div style="color: #f88; font-size: 13px; margin-bottom: 24px;">
                ⚠️ This action cannot be undone!
            </div>
            <div style="display: flex; gap: 16px; justify-content: center;">
                <button id="ifp-delete-cancel" style="padding: 10px 24px; font-size: 14px; cursor: pointer;
                        background: #444; color: #ccc; border: 1px solid #666; border-radius: 4px;">
                    Cancel
                </button>
                <button id="ifp-delete-confirm" style="padding: 10px 24px; font-size: 14px; cursor: pointer;
                        background: #a33; color: #fff; border: 1px solid #c44; border-radius: 4px;
                        font-weight: bold;">
                    Delete
                </button>
            </div>
        </div>
    `;
    
    deleteConfirmOverlay.style.display = 'flex';
    
    const cleanup = () => {
        deleteConfirmOverlay.style.display = 'none';
        document.removeEventListener('keydown', keyHandler);
    };
    
    const keyHandler = (e) => {
        if (e.key === 'Escape') {
            cleanup();
            onCancel?.();
        }
    };
    
    document.getElementById('ifp-delete-cancel').onclick = () => {
        cleanup();
        onCancel?.();
    };
    
    document.getElementById('ifp-delete-confirm').onclick = () => {
        cleanup();
        onConfirm?.();
    };
    
    document.addEventListener('keydown', keyHandler);
}

// Helper function to extract string value from a node
function getNodeStringValue(node, slotIdx) {
    if (!node) return null;
    
    // Try to get the output value - check widgets first
    // For String/primitive nodes, look for a value widget
    const valueWidget = node.widgets?.find(w => 
        w.name === "value" || w.name === "text" || w.name === "string"
    );
    if (valueWidget?.value) {
        return valueWidget.value;
    }
    
    // Also check if origin node has getOutputData (executed value)
    if (typeof node.getOutputData === 'function') {
        const data = node.getOutputData(slotIdx);
        if (data) return data;
    }
    
    return null;
}

// Helper function to trace value through a subgraph's output
function getSubgraphOutputValue(subgraphNode, outputSlotIdx) {
    // Check if this is actually a subgraph node
    if (!subgraphNode?.isSubgraphNode?.() || !subgraphNode.subgraph) {
        return null;
    }
    
    const subgraph = subgraphNode.subgraph;
    
    // Try to find the subgraph's output definition for this slot
    // Subgraph outputs have linkIds that point to internal links
    const subgraphOutput = subgraph.outputs?.[outputSlotIdx];
    
    if (subgraphOutput?.linkIds?.length > 0) {
        // Find the internal link that feeds this output
        const internalLinkId = subgraphOutput.linkIds[0];
        const internalLink = subgraph.links?.[internalLinkId] || 
                             subgraph._links?.get?.(internalLinkId);
        
        if (internalLink) {
            // Get the internal node that provides this output
            const internalOriginNode = subgraph.getNodeById?.(internalLink.origin_id);
            if (internalOriginNode) {
                // Recursively check if it's also a subgraph
                if (internalOriginNode.isSubgraphNode?.()) {
                    return getSubgraphOutputValue(internalOriginNode, internalLink.origin_slot);
                }
                return getNodeStringValue(internalOriginNode, internalLink.origin_slot);
            }
        }
    }
    
    // Alternative approach: Find the SubgraphOutput node for this specific slot
    // and trace back from there
    if (subgraph.nodes) {
        for (const internalNode of subgraph.nodes) {
            const nodeType = internalNode.type?.toLowerCase() || '';
            
            // Find the SubgraphOutput node that corresponds to our output slot
            if (nodeType.includes('subgraphoutput') || nodeType.includes('graph/output')) {
                // Check if this output node's slot index matches
                const slotProperty = internalNode.properties?.slot ?? internalNode.properties?.index;
                if (slotProperty === outputSlotIdx) {
                    // Trace back through the input of this SubgraphOutput node
                    if (internalNode.inputs?.[0]?.link != null) {
                        const linkId = internalNode.inputs[0].link;
                        const link = subgraph.links?.[linkId] || subgraph._links?.get?.(linkId);
                        if (link) {
                            const sourceNode = subgraph.getNodeById?.(link.origin_id);
                            if (sourceNode) {
                                if (sourceNode.isSubgraphNode?.()) {
                                    return getSubgraphOutputValue(sourceNode, link.origin_slot);
                                }
                                return getNodeStringValue(sourceNode, link.origin_slot);
                            }
                        }
                    }
                }
            }
        }
    }
    
    return null;
}

function resolveFolderPath(node, tabIdx) {
    // Check for folder override (used when navigating into subfolders)
    const state = node.tabState[tabIdx];
    if (node.gs.overrides[tabIdx]) {
        return node.gs.overrides[tabIdx];
    }
    
    // Check if there's a connected input for this tab
    const inputName = `folder${tabIdx + 1}_input`;
    const inputIdx = node.inputs?.findIndex(inp => inp.name === inputName);
    
    if (inputIdx >= 0 && node.inputs[inputIdx]?.link != null) {
        // There's a connection - get the value from connected node
        const linkId = node.inputs[inputIdx].link;
        const link = app.graph.links[linkId];
        if (link) {
            // Use resolve() to handle subgraphs/virtual connections properly
            let originNode = null;
            let originSlot = link.origin_slot;
            
            if (typeof link.resolve === 'function') {
                // Modern ComfyUI with subgraph support
                const resolved = link.resolve(app.graph);
                if (resolved) {
                    // resolved can have subgraphInput (for subgraph inputs) or output (for regular/subgraph outputs)
                    const resolvedInfo = resolved.subgraphInput ?? resolved.output;
                    if (resolvedInfo?.node) {
                        originNode = resolvedInfo.node;
                        // Only use resolvedInfo.slot if it's defined, otherwise keep original link.origin_slot
                        if (resolvedInfo.slot !== undefined) {
                            originSlot = resolvedInfo.slot;
                        }
                    }
                }
            }
            
            // Fallback to direct node lookup if resolve didn't work
            if (!originNode) {
                originNode = app.graph.getNodeById(link.origin_id);
            }
            
            if (originNode) {
                // First, check if this is a subgraph node (acting as a storage bin)
                if (originNode.isSubgraphNode?.()) {
                    const subgraphValue = getSubgraphOutputValue(originNode, originSlot);
                    if (subgraphValue) {
                        return subgraphValue;
                    }
                }
                
                // Regular node - get value directly
                const value = getNodeStringValue(originNode, originSlot);
                if (value) {
                    return value;
                }
            }
        }
    }
    
    // Fall back to widget value
    return node.folderWidgets?.[tabIdx]?.value || "";
}

// ---- Gallery DOM widget (works in both the classic canvas and Nodes 2.0 / Vue renderers) ----

const TAB_COUNT = 5;
const STYLE_ID = "ifp-styles";

function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
.ifp-root { --ifp-bg:#14171c; --ifp-panel:#1c2027; --ifp-raise:#262b34; --ifp-line:#323944; --ifp-text:#d5dae2; --ifp-dim:#8791a0; --ifp-accent:#4c8dff;
    display:flex; flex-direction:column; gap:6px; width:100%; height:100%; min-height:360px; max-height:100%; box-sizing:border-box; overflow:hidden;
    font:12px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--ifp-text); position:relative; }
.ifp-root * { box-sizing:border-box; }
.ifp-row { display:flex; gap:6px; align-items:center; flex:0 0 auto; }
.ifp-tabs { background:var(--ifp-panel); border-radius:8px; padding:3px; gap:2px; }
.ifp-tab { flex:1; padding:5px 0; background:transparent; color:var(--ifp-dim); border:0; border-radius:6px; cursor:pointer; font:inherit; transition:background .12s,color .12s; }
.ifp-tab:hover { color:var(--ifp-text); background:var(--ifp-raise); }
.ifp-tab.ifp-on { background:var(--ifp-accent); color:#fff; font-weight:600; }
.ifp-btn { background:var(--ifp-raise); color:var(--ifp-text); border:1px solid var(--ifp-line); border-radius:6px; min-width:28px; height:26px; padding:0 8px; cursor:pointer; font:inherit; transition:background .12s,border-color .12s; }
.ifp-btn:hover:not(:disabled) { border-color:var(--ifp-accent); }
.ifp-btn.ifp-on { background:var(--ifp-accent); border-color:var(--ifp-accent); color:#fff; }
.ifp-btn:disabled { opacity:.35; cursor:default; }
.ifp-group { display:flex; }
.ifp-group .ifp-btn { border-radius:0; margin-left:-1px; }
.ifp-group .ifp-btn:first-child { border-radius:6px 0 0 6px; margin-left:0; }
.ifp-group .ifp-btn:last-child { border-radius:0 6px 6px 0; }
.ifp-path { flex:1; min-width:0; height:28px; background:var(--ifp-panel); color:var(--ifp-text); border:1px solid var(--ifp-line); border-radius:6px; padding:0 9px; font:inherit; outline:none; }
.ifp-path:focus { border-color:var(--ifp-accent); }
.ifp-load { background:var(--ifp-accent); border-color:var(--ifp-accent); color:#fff; height:28px; font-weight:600; }
.ifp-grid { flex:1 1 0; min-height:220px; overflow-y:auto; background:var(--ifp-bg); border:1px solid var(--ifp-line); border-radius:8px; padding:8px;
    display:grid; gap:8px; align-content:start; scrollbar-width:thin; scrollbar-color:var(--ifp-line) transparent; }
.ifp-busy .ifp-grid { opacity:.5; pointer-events:none; }
.ifp-cell { position:relative; display:flex; flex-direction:column; gap:3px; padding:4px; border-radius:8px; border:2px solid transparent; background:var(--ifp-panel); cursor:pointer; transition:transform .12s,border-color .12s; }
.ifp-cell:hover { transform:translateY(-1px); border-color:var(--ifp-line); }
.ifp-cell.ifp-sel { border-color:var(--ifp-accent); background:var(--ifp-raise); }
.ifp-thumb { width:100%; aspect-ratio:1; border-radius:5px; overflow:hidden; background:var(--ifp-raise); display:flex; align-items:center; justify-content:center; }
.ifp-thumb img { max-width:100%; max-height:100%; object-fit:contain; }
.ifp-folder .ifp-thumb { font-size:38px; background:#2b2a22; }
.ifp-name { font-size:10px; color:var(--ifp-text); text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.ifp-res { font-size:9px; color:var(--ifp-dim); text-align:center; }
.ifp-del { position:absolute; top:7px; right:7px; width:18px; height:18px; line-height:18px; text-align:center; font-size:10px;
    background:rgba(20,23,28,.85); color:#ff8a8a; border-radius:50%; display:none; }
.ifp-del:hover { background:#c44; color:#fff; }
.ifp-cell:hover .ifp-del { display:block; }
.ifp-empty { grid-column:1/-1; text-align:center; color:var(--ifp-dim); padding-top:30px; }
.ifp-count { margin-left:auto; color:var(--ifp-dim); font-size:11px; }
`;
    document.head.appendChild(style);
}

const _ifpNodes = new Set();

function setAllBusy(busy) {
    for (const node of _ifpNodes) node.ifpRoot?.classList.toggle("ifp-busy", busy);
}

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

function setupGallery(node) {
    injectStyles();
    _ifpNodes.add(node);

    node.activeTab = 0;
    node.thumbnailSize = DEFAULT_THUMBNAIL_SIZE;
    node.hideFolders = false;
    node.tabState = Array.from({ length: TAB_COUNT }, () => ({
        images: [], subfolders: [], parentFolder: "", selectedIndex: -1, isLoading: false, sortOrder: "name"
    }));

    // Serialized state lives in one widget value (see gallery_state in Python)
    node.gs = { folders: ["", "", "", "", ""], selected: ["", "", "", "", ""], overrides: ["", "", "", "", ""] };
    const KEYS = { folder: "folders", selected_image: "selected", folderOverride: "overrides" };
    const widget = (name) => {
        const [, kind, n] = name.match(/^(folderOverride|selected_image|folder)(\d)$/);
        return {
            get value() { return node.gs[KEYS[kind]][n - 1]; },
            set value(v) { node.gs[KEYS[kind]][n - 1] = v; },
        };
    };
    const setValue = (name, value) => { widget(name).value = value; };
    const markChanged = () => node.graph?.change?.();

    node.folderWidgets = Array.from({ length: TAB_COUNT }, (_, i) => widget(`folder${i + 1}`));
    node.getFolderPath = (tabIdx) => resolveFolderPath(node, tabIdx);

    const state = () => node.tabState[node.activeTab];

    // ---- DOM ----
    const root = el("div", "ifp-root");
    node.ifpRoot = root;
    // Keep the canvas from reacting to typing/scrolling inside the gallery
    root.addEventListener("keydown", e => { if (e.target === pathInput) e.stopPropagation(); });
    root.addEventListener("wheel", e => e.stopPropagation(), { passive: true });

    const tabsRow = el("div", "ifp-row ifp-tabs");
    const tabButtons = [];
    for (let i = 0; i < TAB_COUNT; i++) {
        const b = el("button", "ifp-tab", `Tab ${i + 1}`);
        b.onclick = () => switchTab(i);
        tabButtons.push(b);
        tabsRow.appendChild(b);
    }

    const pathRow = el("div", "ifp-row");
    const pathInput = el("input", "ifp-path");
    pathInput.type = "text";
    pathInput.placeholder = "Folder path";
    const loadBtn = el("button", "ifp-btn ifp-load", "Load");
    pathRow.append(pathInput, loadBtn);

    const ctrlRow = el("div", "ifp-row");
    const upBtn = el("button", "ifp-btn", "↑");
    upBtn.title = "Parent folder";
    const sortBtns = {
        name: el("button", "ifp-btn", "Az"),
        date_desc: el("button", "ifp-btn", "📅↓"),
        date_asc: el("button", "ifp-btn", "📅↑"),
    };
    const sizeSel = el("select", "ifp-btn");
    for (const s of THUMBNAIL_SIZES) {
        const o = el("option", "", `${s}px`);
        o.value = s;
        sizeSel.appendChild(o);
    }
    const folderBtn = el("button", "ifp-btn", "📂");
    folderBtn.title = "Show/hide subfolders";
    const jumpBtn = el("button", "ifp-btn", "📍");
    jumpBtn.title = "Scroll to selected image";
    const count = el("span", "ifp-count");
    const sortGroup = el("div", "ifp-group");
    sortGroup.append(...Object.values(sortBtns));
    ctrlRow.append(upBtn, sortGroup, sizeSel, folderBtn, jumpBtn, count);

    const grid = el("div", "ifp-grid");
    root.append(tabsRow, pathRow, ctrlRow, grid);

    // ---- rendering ----
    let imageCells = [];
    const scrollToSelected = () => {
        grid.querySelector(".ifp-sel")?.scrollIntoView({ block: "nearest" });
    };

    function updateChrome() {
        const st = state();
        tabButtons.forEach((b, i) => {
            b.classList.toggle("ifp-on", i === node.activeTab);
            const hasImg = !!widget(`selected_image${i + 1}`).value;
            b.textContent = hasImg ? `Tab ${i + 1} ✓` : `Tab ${i + 1}`;
        });
        jumpBtn.disabled = st.selectedIndex < 0;
    }

    function render() {
        const st = state();
        updateChrome();
        if (document.activeElement !== pathInput) pathInput.value = node.getFolderPath(node.activeTab);
        for (const [key, b] of Object.entries(sortBtns)) b.classList.toggle("ifp-on", st.sortOrder === key);
        sizeSel.value = node.thumbnailSize;
        folderBtn.textContent = node.hideFolders ? "📁" : "📂";
        upBtn.disabled = !st.parentFolder;

        grid.style.gridTemplateColumns = `repeat(auto-fill, minmax(${node.thumbnailSize}px, 1fr))`;
        // Keep the scroll position across refreshes (e.g. folder watcher updates)
        const scrollTop = grid.scrollTop;
        imageCells = [];
        grid.replaceChildren();
        const folders = node.hideFolders ? [] : st.subfolders;
        count.textContent = `${st.images.length} images`;

        if (st.isLoading && st.images.length === 0) {
            grid.appendChild(el("div", "ifp-empty", "Loading..."));
            return;
        }
        if (folders.length + st.images.length === 0) {
            grid.appendChild(el("div", "ifp-empty", "No images or folders"));
            return;
        }

        const folder = node.getFolderPath(node.activeTab);
        for (const sub of folders) {
            const cell = el("div", "ifp-cell ifp-folder");
            cell.title = "Double-click to open";
            cell.append(el("div", "ifp-thumb", "📁"), el("div", "ifp-name", sub.name));
            cell.ondblclick = () => navigateTo(sub.path);
            grid.appendChild(cell);
        }
        st.images.forEach((img, idx) => {
            const cell = el("div", "ifp-cell" + (idx === st.selectedIndex ? " ifp-sel" : ""));
            const thumb = el("div", "ifp-thumb");
            const image = document.createElement("img");
            image.loading = "lazy";
            image.draggable = false;
            image.src = `/imagefolderpicker/thumbnail?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(img.filename)}&size=${node.thumbnailSize}`;
            thumb.appendChild(image);
            const name = el("div", "ifp-name", img.filename);
            name.title = img.filename;
            cell.append(thumb, name);
            if (img.width && img.height) cell.appendChild(el("div", "ifp-res", `${img.width}×${img.height}`));
            const del = el("div", "ifp-del", "✕");
            del.title = "Delete file";
            del.onclick = (e) => {
                e.stopPropagation();
                showDeleteConfirmation(img.filename, () => node.deleteImage(folder, img.filename));
            };
            cell.appendChild(del);
            cell.onclick = () => selectImage(idx);
            cell.ondblclick = () => previewImage(idx);
            grid.appendChild(cell);
            imageCells.push(cell);
        });
        grid.scrollTop = scrollTop;
    }
    node.ifpRender = render;

    // ---- actions ----
    function selectImage(idx) {
        const st = state();
        st.selectedIndex = idx;
        setValue(`selected_image${node.activeTab + 1}`, st.images[idx]?.filename ?? "");
        markChanged();
        imageCells.forEach((c, i) => c.classList.toggle("ifp-sel", i === idx));
        updateChrome();
    }

    function clearOverride(tabIdx) {
        node.gs.overrides[tabIdx] = "";
    }

    function navigateTo(path) {
        const st = state();
        node.gs.overrides[node.activeTab] = path;
        setValue(`folder${node.activeTab + 1}`, path);
        st.selectedIndex = -1;
        setValue(`selected_image${node.activeTab + 1}`, "");
        node.loadImages(node.activeTab);
    }

    function switchTab(i) {
        if (i === node.activeTab) return;
        const prevFolder = node.getFolderPath(node.activeTab);
        node.activeTab = i;
        const newFolder = node.getFolderPath(i);
        if (prevFolder && prevFolder !== newFolder) node.unwatchFolder(prevFolder);
        render();
        clearTimeout(node._tabSwitchTimer);
        node._tabSwitchTimer = setTimeout(() => node.loadImages(i), 150);
    }

    function previewImage(idx) {
        const st = state();
        const folder = node.getFolderPath(node.activeTab);
        const images = st.images;
        let current = idx;
        const show = (i) => {
            if (i < 0 || i >= images.length) return;
            current = i;
            showPreviewOverlay(
                `/imagefolderpicker/image?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(images[i].filename)}`,
                images[i].filename,
                () => selectImage(node.tabState[node.activeTab].images.findIndex(x => x.filename === images[current].filename)),
                () => show(i - 1),
                () => show(i + 1),
                i > 0,
                i < images.length - 1
            );
        };
        if (folder && images[idx]) show(idx);
    }

    const applyPathInput = () => {
        setValue(`folder${node.activeTab + 1}`, pathInput.value.trim());
        clearOverride(node.activeTab);
        node.loadImages(node.activeTab);
    };
    loadBtn.onclick = applyPathInput;
    pathInput.addEventListener("keydown", e => { if (e.key === "Enter") applyPathInput(); });
    upBtn.onclick = () => { if (state().parentFolder) navigateTo(state().parentFolder); };
    for (const [key, b] of Object.entries(sortBtns)) {
        b.onclick = () => {
            if (state().sortOrder === key) return;
            state().sortOrder = key;
            node.loadImages(node.activeTab);
        };
    }
    sizeSel.onchange = () => { node.thumbnailSize = parseInt(sizeSel.value); render(); };
    folderBtn.onclick = () => { node.hideFolders = !node.hideFolders; render(); };
    jumpBtn.onclick = scrollToSelected;

    // ---- data ----
    node.loadImages = async (tabIdx) => {
        const folder = node.getFolderPath(tabIdx);
        const st = node.tabState[tabIdx];
        if (!folder) {
            st.images = [];
            st.subfolders = [];
            st.parentFolder = "";
            render();
            return;
        }
        st.isLoading = true;
        if (tabIdx === node.activeTab) render();
        try {
            const resp = await api.fetchApi(`/imagefolderpicker/list?folder=${encodeURIComponent(folder)}&sort=${encodeURIComponent(st.sortOrder || "name")}`);
            if (resp.ok) {
                const data = await resp.json();
                st.images = data.images || [];
                st.subfolders = data.subfolders || [];
                st.parentFolder = data.parent || "";
                const sel = widget(`selected_image${tabIdx + 1}`)?.value;
                st.selectedIndex = sel ? st.images.findIndex(i => i.filename === sel) : -1;
                node.watchFolder(folder);
            } else {
                st.images = [];
                st.subfolders = [];
            }
        } catch (e) {
            console.error("[ImageFolderPicker] Load error:", e);
            st.images = [];
            st.subfolders = [];
        }
        st.isLoading = false;
        if (tabIdx === node.activeTab) {
            render();
            if (st.selectedIndex >= 0) requestAnimationFrame(scrollToSelected);
        }
    };

    const post = async (url, body) => {
        try {
            return await api.fetchApi(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        } catch (e) {
            return null;
        }
    };
    node.watchFolder = (folder) => folder && post("/imagefolderpicker/watch", { folder });
    node.unwatchFolder = (folder) => folder && post("/imagefolderpicker/unwatch", { folder });

    node.deleteImage = async (folder, filename) => {
        if (!folder || !filename) return;
        const resp = await post("/imagefolderpicker/delete", { folder, filename });
        if (resp?.ok) {
            const st = state();
            if (st.images[st.selectedIndex]?.filename === filename) {
                st.selectedIndex = -1;
                setValue(`selected_image${node.activeTab + 1}`, "");
            }
            node.loadImages(node.activeTab);
        } else if (resp) {
            console.error("[ImageFolderPicker] Delete failed:", (await resp.json()).error);
        }
    };

    // Replace the auto-created text widget so the gallery itself carries gallery_state
    const stateIdx = node.widgets.findIndex(w => w.name === "gallery_state");
    if (stateIdx >= 0) node.widgets.splice(stateIdx, 1);

    node.addDOMWidget("gallery_state", "ifp_gallery", root, {
        hideOnZoom: false,
        getValue: () => JSON.stringify(node.gs),
        setValue: (v) => {
            try { Object.assign(node.gs, JSON.parse(v)); } catch (e) { /* keep defaults */ }
            node.ifpRender?.();
        },
        getMinHeight: () => 360,
    });

    node.size[0] = Math.max(node.size[0], 380);
    node.size[1] = Math.max(node.size[1], 460);
    render();

    if (_executionInProgress) root.classList.add("ifp-busy");
}

app.registerExtension({
    name: "Comfy.ImageFolderPicker",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "ImageFolderPicker") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);
            setupGallery(this);
            setTimeout(() => this.loadImages(this.activeTab), 100);
            return result;
        };

        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            _ifpNodes.delete(this);
            onRemoved?.apply(this, arguments);
        };

        // Auto-load when a folder input gets connected
        const onConnectionsChange = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (type, slotIndex, isConnected, link, ioSlot) {
            onConnectionsChange?.apply(this, arguments);
            const match = type === 1 && isConnected && ioSlot?.name?.match(/^folder(\d+)_input$/);
            if (!match || !this.tabState) return;
            const tabIdx = parseInt(match[1]) - 1;
            setTimeout(() => {
                this.gs.overrides[tabIdx] = "";
                this.loadImages(tabIdx);
            }, 100);
        };

        const onSerialize = nodeType.prototype.onSerialize;
        nodeType.prototype.onSerialize = function (o) {
            onSerialize?.apply(this, arguments);
            o.ifp_tab = this.activeTab;
            o.ifp_thumbSize = this.thumbnailSize;
            o.ifp_states = this.tabState.map(s => ({ sel: s.selectedIndex, sort: s.sortOrder }));
        };

        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function (o) {
            onConfigure?.apply(this, arguments);
            if (!this.tabState) return;
            // Workflows saved before gallery_state hold 5 folders, 5 selections, 5 overrides as plain widgets
            const legacy = o.widgets_values;
            if (Array.isArray(legacy) && legacy.length >= 15 && legacy.every(v => typeof v === "string")) {
                this.gs.folders = legacy.slice(0, 5);
                this.gs.selected = legacy.slice(5, 10);
                this.gs.overrides = legacy.slice(10, 15);
            }
            this.activeTab = o.ifp_tab ?? 0;
            this.thumbnailSize = o.ifp_thumbSize ?? DEFAULT_THUMBNAIL_SIZE;
            (o.ifp_states || []).forEach((s, i) => {
                if (!this.tabState[i]) return;
                this.tabState[i].selectedIndex = s.sel ?? -1;
                this.tabState[i].sortOrder = s.sort ?? "name";
            });
            setTimeout(() => this.loadImages(this.activeTab), 100);
        };
    },
});
