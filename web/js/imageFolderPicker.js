/**
 * Image Folder Picker - frontend shim.
 * The gallery itself is an egui app compiled to wasm (gallery-src/, prebuilt in ./gallery).
 * This file mounts it on a canvas inside a DOM widget (classic canvas and Nodes 2.0), carries its
 * saved state in the `gallery_state` widget value and bridges the few things only the frontend knows:
 * connected folder inputs, execution state, folder watcher events and the full-size preview.
 */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const TAB_COUNT = 5;
const MIN_HEIGHT = 360;

// Pause folder watching during workflow execution
let _executionInProgress = false;
const _ifpNodes = new Set();

// eframe listens for mousemove/pointerup on the document, but Nodes 2.0 stops pointer events at the widget wrapper,
// so egui would never see hover or button release. Mark events that do reach the document; the rest are forwarded.
for (const type of ["pointerup", "mousemove"]) {
    document.addEventListener(type, (e) => { e.ifpReachedDocument = true; });
}

function setAllBusy(busy) {
    for (const node of _ifpNodes) node.ifpHandle?.set_busy(busy);
}

api.addEventListener("execution_start", async () => {
    _executionInProgress = true;
    setAllBusy(true);
    try {
        await api.fetchApi("/imagefolderpicker/pause", { method: "POST" });
    } catch (e) { /* ignore */ }
});

api.addEventListener("executing", async (event) => {
    // When node_id is null, execution has finished
    if (event.detail === null && _executionInProgress) {
        _executionInProgress = false;
        setAllBusy(false);
        try {
            await api.fetchApi("/imagefolderpicker/resume", { method: "POST" });
        } catch (e) { /* ignore */ }
    }
});

// Folder change events from Python (via WebSocket)
api.addEventListener("imagefolderpicker.folder_changed", (event) => {
    const folder = event.detail?.folder;
    if (!folder) return;
    for (const node of _ifpNodes) node.ifpHandle?.refresh_folder(folder);
});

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

/** Folder string provided by a node connected to folderN_input, or "" when unconnected. */
function resolveInputFolder(node, tabIdx) {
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
    
    return "";
}


// ---- wasm gallery ----

let _wasmReady;
function loadGallery() {
    _wasmReady ??= import("./gallery/gallery.js").then(async (mod) => {
        await mod.default();
        return mod;
    });
    return _wasmReady;
}

function setupGallery(node) {
    _ifpNodes.add(node);

    const root = document.createElement("div");
    root.style.cssText = `position:relative; width:100%; height:100%; min-height:${MIN_HEIGHT}px; overflow:hidden;`;
    const canvas = document.createElement("canvas");
    // Absolutely positioned so the canvas' own size never drives the widget's layout
    canvas.style.cssText = "position:absolute; left:0; top:0; display:block; transform-origin:0 0;";
    // Nodes 2.0 forwards wheel events to the graph unless a [data-capture-wheel] element has focus.
    // The root takes focus while hovered (it is not eframe's canvas, so page shortcuts keep working).
    root.dataset.captureWheel = "true";
    root.tabIndex = -1;
    root.style.outline = "none";
    let hovered = false;
    root.addEventListener("pointerenter", () => {
        hovered = true;
        const active = document.activeElement;
        if (!active || active === document.body) root.focus({ preventScroll: true });
    });
    root.addEventListener("pointerleave", () => {
        hovered = false;
        if (document.activeElement === root) root.blur();
    });
    for (const type of ["pointerup", "mousemove"]) {
        canvas.addEventListener(type, (e) => {
            setTimeout(() => {
                if (e.ifpReachedDocument) return;
                document.dispatchEvent(new (type === "pointerup" ? PointerEvent : MouseEvent)(type, e));
            }, 0);
        });
    }
    root.appendChild(canvas);

    let handle = null;
    let pendingState = "{}";
    node.ifpHandle = null;

    // The graph scales DOM widgets with a CSS transform, but egui maps pointer positions in on-screen pixels.
    // Draw the canvas at its on-screen size, undo the transform on it, and tell egui the zoom.
    let scale = 0;
    let alive = true;
    const fit = () => {
        if (!alive) return;
        requestAnimationFrame(fit);
        // eframe grabs keyboard focus on every click and swallows keys; hand it back unless a text field is being edited
        const active = document.activeElement;
        if (handle && active && active !== root && root.contains(active) && !handle.wants_keyboard()) {
            if (hovered) root.focus({ preventScroll: true });
            else active.blur();
        }
        const w = root.clientWidth, h = root.clientHeight;
        if (!w || !h) return;
        const s = Math.max(0.05, root.getBoundingClientRect().width / w);
        const size = `${w * s}px`;
        if (Math.abs(s - scale) < 0.001 && canvas.style.width === size && canvas.style.height === `${h * s}px`) return;
        scale = s;
        canvas.style.width = size;
        canvas.style.height = `${h * s}px`;
        canvas.style.transform = `scale(${1 / s})`;
        handle?.set_zoom(s);
    };
    requestAnimationFrame(fit);

    // Replace the auto-created text widget so the gallery itself carries gallery_state
    const stateIdx = node.widgets.findIndex(w => w.name === "gallery_state");
    if (stateIdx >= 0) node.widgets.splice(stateIdx, 1);

    node.addDOMWidget("gallery_state", "ifp_gallery", root, {
        hideOnZoom: false,
        getValue: () => handle?.get_state() ?? pendingState,
        setValue: (v) => {
            pendingState = typeof v === "string" && v ? v : "{}";
            handle?.set_state(pendingState);
        },
        getMinHeight: () => MIN_HEIGHT,
    });
    node.size[0] = Math.max(node.size[0], 380);
    node.size[1] = Math.max(node.size[1], 460);

    const showError = (message) => {
        root.replaceChildren();
        const note = document.createElement("div");
        note.style.cssText = "padding:12px; color:#ff8a8a; font:12px sans-serif;";
        note.textContent = `Image Folder Picker gallery failed to load: ${message}`;
        root.appendChild(note);
    };

    loadGallery().then(async (mod) => {
        const gallery = new mod.Handle();
        await gallery.start(
            canvas,
            new URL(api.apiURL(""), location.href).href.replace(/\/$/, ""), // absolute: egui's image loader only fetches http(s) URIs
            (kind, payload) => {
                if (kind === "changed") node.graph?.change?.();
                else if (kind === "preview") previewFromGallery(gallery, JSON.parse(payload));
            },
            (tab) => resolveInputFolder(node, tab),
        );
        handle = gallery;
        node.ifpHandle = gallery;
        if (scale) gallery.set_zoom(scale);
        gallery.set_state(pendingState);
        gallery.set_busy(_executionInProgress);
    }).catch((e) => {
        console.error("[ImageFolderPicker] gallery failed to start:", e);
        showError(e?.message ?? String(e));
    });

    node.ifpDestroy = () => {
        alive = false;
        _ifpNodes.delete(node);
        handle?.destroy();
        handle = null;
        node.ifpHandle = null;
    };
}

/** Full-size preview with prev/next; closing selects the image that was showing. */
function previewFromGallery(handle, { folder, files, index }) {
    let current = index;
    const show = (i) => {
        if (i < 0 || i >= files.length) return;
        current = i;
        showPreviewOverlay(
            api.apiURL(`/imagefolderpicker/image?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(files[i])}`),
            files[i],
            () => handle.select_file(files[current]),
            () => show(i - 1),
            () => show(i + 1),
            i > 0,
            i < files.length - 1
        );
    };
    show(index);
}

app.registerExtension({
    name: "Comfy.ImageFolderPicker",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "ImageFolderPicker") return;

        const onNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = onNodeCreated?.apply(this, arguments);
            setupGallery(this);
            return result;
        };

        const onRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this.ifpDestroy?.();
            onRemoved?.apply(this, arguments);
        };

        // Reload a tab when its folder input gets connected
        const onConnectionsChange = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function (type, slotIndex, isConnected, link, ioSlot) {
            onConnectionsChange?.apply(this, arguments);
            const match = type === 1 && isConnected && ioSlot?.name?.match(/^folder(\d+)_input$/);
            if (!match) return;
            const tab = parseInt(match[1]) - 1;
            setTimeout(() => this.ifpHandle?.reload_tab(tab, true), 100);
        };

        // Workflows saved before gallery_state hold 5 folders, 5 selections and 5 overrides as plain widget values
        const onConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function (o) {
            onConfigure?.apply(this, arguments);
            const legacy = o.widgets_values;
            if (Array.isArray(legacy) && legacy.length >= 15 && legacy.every(v => typeof v === "string")) {
                const state = JSON.stringify({
                    folders: legacy.slice(0, TAB_COUNT),
                    selected: legacy.slice(5, 10),
                    overrides: legacy.slice(10, 15),
                    tab: o.ifp_tab ?? 0,
                });
                const widget = this.widgets?.find(w => w.name === "gallery_state");
                if (widget) widget.value = state;
            }
        };
    },
});
