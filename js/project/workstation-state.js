import { vfs, ROOT_ID } from "../vfs/VFS.js";
import { xmlStore } from "../xml-editor/xml-store.js";

// Persists Workstation's own editor state (open panels, selected element) —
// separate from wa.xml, which stays pure "delivery" content: embeddable/
// shareable without workstation UI leftovers riding along. Per
// workstation-state-instructions.md (2026-08 conversation with Hans):
// this lives as its own file next to wa.xml in the project's zip, kept live-
// synced into the VFS the same way document-sync.js keeps wa.xml synced, so
// exportProjectAsZip picks it up "for free" via its normal VFS walk.
//
// Deliberately NOT implemented: the optional `<?workstation-state src="..."?>`
// processing-instruction link — plain filename convention (this file, at the
// project root) is enough for now per the instructions doc; add that only if
// multiple wa.xml-like files in one project ever need distinguishing.
export const STATE_FILE_NAME = "workstation-state.json";

const SAVE_DEBOUNCE_MS = 400;

let stateFileId = null;
let saveTimer = null;
let panels = [];
let layoutExtras = {}; // { xmlTree, xmlEditor, sectionView } — see registerLayoutExtras

// Called once at startup with every top-level <wa-panel> whose open/closed
// state should be persisted (each needs a stable `id` attribute — see
// index.html's fileManager/xmlEditor/preview/xmlCode).
export function registerPanels(panelEls) {
	panels = panelEls;
	panels.forEach((panel) => {
		panel.addEventListener("collapse-change", scheduleSave);
		panel.addEventListener("width-change", scheduleSave);
	});
}

// Called once at startup with the handful of nested (shadow-DOM) elements
// that have their own persistable layout state beyond plain panel collapse/
// width: the XML tree's column visibility/order/width, the two
// draggable-divider "split" panels, and wa-section-view.js's own Layer/
// Stinger label column width (see wa-xml-tree.js's columns-change,
// wa-xml-editor.js's/wa-section-view.js's split-change and
// wa-section-view.js's own label-width-change — all dispatched
// `composed: true` so they're actually observable here). Any ref can be
// null/undefined (e.g. still not found at startup) — every use below is
// optional-chained.
export function registerLayoutExtras(refs) {
	layoutExtras = refs || {};
	layoutExtras.xmlTree?.addEventListener("columns-change", scheduleSave);
	layoutExtras.xmlTree?.addEventListener("collapse-change", scheduleSave);
	layoutExtras.xmlEditor?.addEventListener("split-change", scheduleSave);
	layoutExtras.sectionView?.addEventListener("split-change", scheduleSave);
	layoutExtras.sectionView?.addEventListener("label-width-change", scheduleSave);
	// The colours of the Section preview's tracks and regions (wa-section-view.js) — an interface
	// choice kept next to the project, never a WAXML attribute.
	layoutExtras.sectionView?.addEventListener("colors-change", scheduleSave);
	layoutExtras.sectionView?.addEventListener("loops-change", scheduleSave);
	// wa-webcam-input.js's own model toggles/camera choice/saved-entry Var
	// mappings — never WAXML document content (per Hans, 2026-09-22: INPUT
	// stays outside the WAXML spec), just Workstation's own editor state,
	// same as everything else here.
	layoutExtras.webcamInput?.addEventListener("state-change", scheduleSave);
	// wa-chain-view.js's own AnalyserNode display-mode choice (waveform vs.
	// FFT, per node) — a pure interface preference, never a WAXML document
	// attribute (per Hans, 2026-09-30), same reasoning as webcamInput above.
	layoutExtras.chainView?.addEventListener("state-change", scheduleSave);
	// wa-var-view.js's own Mapping-graph axis min/max overrides, per Var —
	// a pure VIEW frame, decoupled from the mapin/mapout XML data it used to
	// double as (per Hans, 2026-09-30 correction — see wa-var-view.js's own
	// _mapDomain comment), same reasoning as chainView above.
	layoutExtras.varView?.addEventListener("state-change", scheduleSave);
	// wa-mixer-view.js's own StereoPannerNode<->PannerNode settings cache
	// (see its own _switchToPannerNode/_switchToStereoPanner) — per Hans
	// (2026-10-04), explicitly real persistence (unlike chainView/varView
	// above) so switching a channel's "3D" toggle off and back on later
	// never loses either side's settings.
	layoutExtras.mixerView?.addEventListener("state-change", scheduleSave);
}

function captureState() {
	const state = {
		openPanels: panels.filter((p) => !p.collapsed).map((p) => p.id),
		panelWidths: Object.fromEntries(panels.map((p) => [p.id, p.widthBasis]))
	};
	const columns = layoutExtras.xmlTree?.getColumnsState();
	if (columns) state.xmlTreeColumns = columns;
	const collapsed = layoutExtras.xmlTree?.getCollapsedState();
	if (collapsed) state.xmlTreeCollapsed = collapsed;
	const splits = {
		xmlEditorTreeInspector: layoutExtras.xmlEditor?.getSplitRatio(),
		sectionLayerStinger: layoutExtras.sectionView?.getSplitRatio()
	};
	if (splits.xmlEditorTreeInspector !== undefined || splits.sectionLayerStinger !== undefined) {
		state.splits = splits;
	}
	const sectionLabelWidth = layoutExtras.sectionView?.getLabelWidth();
	if (typeof sectionLabelWidth === "number") state.sectionLabelWidth = sectionLabelWidth;
	const sectionColors = layoutExtras.sectionView?.getColors();
	if (sectionColors && Object.keys(sectionColors).length) state.sectionColors = sectionColors;
	const sectionLoops = layoutExtras.sectionView?.getLoopMemory();
	if (sectionLoops && Object.keys(sectionLoops).length) state.sectionLoops = sectionLoops;
	const webcamState = layoutExtras.webcamInput?.getState();
	if (webcamState) state.webcamInput = webcamState;
	const chainViewState = layoutExtras.chainView?.getState();
	if (chainViewState) state.chainView = chainViewState;
	const varViewState = layoutExtras.varView?.getState();
	if (varViewState) state.varView = varViewState;
	const mixerViewState = layoutExtras.mixerView?.getState();
	if (mixerViewState) state.mixerView = mixerViewState;
	// The internal tree id (xmlStore.selectedNodeId) is a session-local
	// counter that resets on every reparse — never stable across a save/load
	// round-trip. Only the XML `id` *attribute* is a meaningful, durable
	// reference (per the instructions doc); a selected node without one
	// (only the document root can lack one — see backfillElementIds) just
	// means nothing gets persisted here.
	const selectedNode = xmlStore.getSelectedNode();
	if (selectedNode?.attributes.id) state.selectedElementId = selectedNode.attributes.id;
	return state;
}

// Best-effort by design (per the instructions doc): a missing/unparsable
// file, an unknown panel id, or a selectedElementId that no longer exists in
// the document are all silently ignored rather than failing project load.
function applyState(state) {
	if (!state || typeof state !== "object") return;
	if (Array.isArray(state.openPanels)) {
		panels.forEach((panel) => panel.toggleCollapse(!state.openPanels.includes(panel.id)));
	}
	if (state.panelWidths && typeof state.panelWidths === "object") {
		panels.forEach((panel) => {
			const basis = state.panelWidths[panel.id];
			if (typeof basis === "string") panel.setWidthBasis(basis);
		});
	}
	if (state.selectedElementId && xmlStore.root) {
		const node = findNodeByAttributeId(xmlStore.root, state.selectedElementId);
		if (node) xmlStore.selectNode(node.id);
	}
	if (state.xmlTreeColumns) layoutExtras.xmlTree?.applyColumnsState(state.xmlTreeColumns);
	if (Array.isArray(state.xmlTreeCollapsed)) layoutExtras.xmlTree?.applyCollapsedState(state.xmlTreeCollapsed);
	if (typeof state.splits?.xmlEditorTreeInspector === "number") {
		layoutExtras.xmlEditor?.setSplitRatio(state.splits.xmlEditorTreeInspector);
	}
	if (typeof state.splits?.sectionLayerStinger === "number") {
		layoutExtras.sectionView?.setSplitRatio(state.splits.sectionLayerStinger);
	}
	if (typeof state.sectionLabelWidth === "number") {
		layoutExtras.sectionView?.setLabelWidth(state.sectionLabelWidth);
	}
	if (state.sectionLoops) {
		layoutExtras.sectionView?.applyLoopMemory(state.sectionLoops);
	}
	if (state.sectionColors) {
		layoutExtras.sectionView?.applyColors(state.sectionColors);
	}
	if (state.webcamInput) {
		layoutExtras.webcamInput?.applyState(state.webcamInput);
	}
	if (state.chainView) {
		layoutExtras.chainView?.applyState(state.chainView);
	}
	if (state.varView) {
		layoutExtras.varView?.applyState(state.varView);
	}
	if (state.mixerView) {
		layoutExtras.mixerView?.applyState(state.mixerView);
	}
}

// Called by wa-file-menu.js's "File > New..." (only there, never on Open —
// per Hans, 2026-09-23): a brand new project has nothing for a webcam
// mapping to be pointing at, so stop any running tracking and collapse the
// panel back to its fresh-project default rather than leaving a camera
// running against a document that's about to disappear.
export function resetWebcamInputForNewProject() {
	layoutExtras.webcamInput?.stop();
	panels.find((p) => p.id === "inputPanel")?.toggleCollapse(true);
}

function findNodeByAttributeId(node, targetId) {
	if (node.attributes.id === targetId) return node;
	for (const child of node.children) {
		const found = findNodeByAttributeId(child, targetId);
		if (found) return found;
	}
	return null;
}

function scheduleSave() {
	clearTimeout(saveTimer);
	saveTimer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
}

function saveNow() {
	clearTimeout(saveTimer);
	saveTimer = null;
	if (!stateFileId) return;
	if (!vfs.getNode(stateFileId)) {
		stateFileId = null; // the file was deleted (e.g. a fresh project's vfs.clear()) — nothing to write into
		return;
	}
	vfs.updateFileContent(stateFileId, JSON.stringify(captureState(), null, 2), { silent: true });
}

// Flushes any pending debounced save immediately — call right before
// exporting a zip, so the bundled file reflects the latest state rather than
// whatever was true up to SAVE_DEBOUNCE_MS ago (same reasoning as document-
// sync.js's flushPendingSync before a file switch).
export function flushWorkstationState() {
	if (saveTimer) saveNow();
}

// Call once project-manager.js has finished setting up the VFS + xmlStore
// document (createDefaultProject / openProjectFromFile, both branches) —
// looks for an existing workstation-state.json at the project root and
// applies it if found; otherwise creates a fresh default one from whatever
// the panels/selection currently look like, exactly like wa.xml itself gets
// created for a brand new project.
export function initWorkstationState() {
	clearTimeout(saveTimer);
	saveTimer = null;
	stateFileId = null;

	const existing = vfs.listFolder(ROOT_ID).find((n) => n.type === "file" && n.name === STATE_FILE_NAME);
	if (existing) {
		stateFileId = existing.id;
		// Resolves once the state is applied (project-manager.js waits for it:
		// rows an older version kept in this file are read from it).
		return existing.file
			.text()
			.then((text) => applyState(JSON.parse(text)))
			.catch(() => {
				// Malformed/corrupt state file — never a reason to fail loading
				// the project itself (per the instructions doc), just keep
				// Workstation's current default state.
			});
	}

	const fileNode = vfs.uploadFile(ROOT_ID, new File([JSON.stringify(captureState(), null, 2)], STATE_FILE_NAME, { type: "application/json" }));
	stateFileId = fileNode.id;
	return Promise.resolve();
}

xmlStore.addEventListener("change", scheduleSave);
