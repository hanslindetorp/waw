import { xmlStore } from "../xml-editor/xml-store.js";
import { vfs, ROOT_ID } from "../vfs/VFS.js";
import { VFS_FILE_DRAG_TYPE, vfsDragState, getDraggedFileIds } from "../vfs/drag-types.js";
import { importZip } from "../vfs/zip-import.js";
import * as ops from "../xml-editor/xml-tree-ops.js";
import {
	readSectionInfo,
	getLayers,
	getSegments,
	getOptions,
	getStingers,
	readPos,
	readLength,
	readEffectiveLoopEnd,
	readStingerSyncToPosition,
	readStingerOffset,
	readOptionDelayOffset,
	readUpbeatSeconds,
	secondsToSyncToString,
	minimumTotalDuration,
	parsePosition,
	secondsToPosString,
	secondsToDelayFractionString,
	quantizeDroppedFileLength,
	secondsToLengthString,
	secondsToLengthFractionString,
	parseDivision
} from "../xml-editor/section-model.js";
import { findSrcAttribute, getSchemaSrcAttributeName, resolvePlayableUrl } from "../xml-editor/src-attribute.js";
import { decodeAudioBuffer, drawWaveform } from "../xml-editor/waveform.js";
import "./wa-color-picker.js";
import { FALLBACK_COLOR, REGION_PALETTE, isHexColor, pickColor, regionStyle } from "../utils/colors.js";
import { WaxmlBridge } from "../waxml-integration/waxml-bridge.js";
import { playerStore } from "../waxml-integration/player-store.js";
import { buildRoutingTree } from "../xml-editor/io-routing.js";
import { openIoPicker } from "./wa-io-picker.js";
import { applyLiveMethodCall } from "../waxml-integration/live-property.js";
import { parseGainAttributeToDb, formatGainAttribute, dbToFaderPosition, faderPositionToDb } from "../waxml-integration/gain-units.js";

// DAW-style "arrange window" for the <Section> element type: transport bar, a
// bars/beats ruler derived from the section's own tempo/timeSign, one lane per
// <Layer>, <Segment>/<Option> boxes with waveforms, and a playhead — plus
// direct editing: drag audio files from the File Manager to create/replace
// content, open a Segment to see/reorder its Options as real rows, drag
// Options around, multi-select + Delete/Backspace. Every edit goes through
// xmlStore, so the XML editor and XML code panels already stay in sync for
// free.
//
// Click-to-seek: BUILT BUT CURRENTLY DISABLED (per Hans, 2026-10-07: "Det
// där blev struligt... nu kräver det för mycket fix av gammal sladdrig kod
// för att få det att funka" — rolled back until waxml.js's own play() stops
// overwriting a pre-set offset right after starting, on his side). Every
// piece stays in the file, just not wired up — see the commented-out
// listener registrations in connectedCallback for exactly what to restore:
// _onRulerClick/_seekTo (ruler click -> live jump or remembered position),
// _onBeforePlay (pushes a pending seek into the engine via
// Section.setOffset(ms) — a real waxml.js function Hans found, see its own
// comment on _applyEngineOffset for exactly how it behaves — BEFORE
// play()/trig, through the "beforeplay" event player-store.js's own
// play()/trigShortcut() still dispatch), and _onPlayerStop (resets the
// pending position on a double Stop). _onPlayerStoreChange itself is back
// to its original pre-feature form (plain "_cursorTime = 0" on Play, no
// position capture on Stop) so nothing above ever actually runs right now.

const bridge = new WaxmlBridge();

// The browser's own default HTML5 drag image is a rendered snapshot of the
// dragged element — which gets visibly corrupted (pulling in unrelated
// interface, per Hans, up to and including part of the XML editor) when
// that element is partway scrolled out of view inside a clipping ancestor
// (.layer-scroll's overflow:hidden), since the snapshot doesn't respect the
// clip the way normal painting does. We already show our own drag preview
// (.segment-ghost) during dragover, so the native one is both redundant and
// occasionally broken — suppressed everywhere via this shared 1x1
// transparent image instead of trying to work around the browser's own
// snapshot bug.
const TRANSPARENT_DRAG_IMAGE = new Image();
TRANSPARENT_DRAG_IMAGE.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

// Internal-only drag types for moving an <Option> or <Segment> box around
// within the Preview (reorder/move Options, reposition/move Segments) —
// distinct from VFS_FILE_DRAG_TYPE (a file dragged in from the File Manager)
// so drop handlers can tell them apart.
const OPTION_DRAG_TYPE = "application/x-waw-option-node";
const SEGMENT_DRAG_TYPE = "application/x-waw-segment-node";
// The browser's own type string for a native OS file drag (e.g. straight out
// of Finder) — present in dataTransfer.types before drop, but its actual
// FileList (dataTransfer.files) only becomes readable once the drop happens.
const NATIVE_FILE_DRAG_TYPE = "Files";

const MIN_PX_PER_SEC = 5;
const MAX_PX_PER_SEC = 400;
const DEFAULT_PX_PER_SEC = 40;
const MIN_ROW_HEIGHT = 32;
const MAX_ROW_HEIGHT = 160;
const DEFAULT_ROW_HEIGHT = 56;
// Widened from a fixed 140 (per Hans, 2026-09-08) to fit the new per-row
// volume fader/mute/solo/output controls (see _buildLayerControls)
// alongside the label text — the fader alone needs 50-200px on its own —
// and made user-resizable via a drag handle (see _wireLabelResize) rather
// than a fixed constant, since the right width depends on how long a
// project's own Layer/Stinger labels tend to be. Doubled again to 640 (per
// Hans, 2026-09-16: still too little room) — MAX_LABEL_WIDTH raised to
// leave headroom to size it wider still.
//
// Shrunk back to 140 while the fader/mute/solo controls were hidden (per
// Hans, 2026-10-01), then set to 300 when they came back (per Hans,
// 2026-10-04) — enough for the label text plus fader, M, S and output
// without the dead gap the old 640 left before the timeline.
const MIN_LABEL_WIDTH = 140;
const DEFAULT_LABEL_WIDTH = 300;
const MAX_LABEL_WIDTH = 800;
const RULER_HEIGHT = 32;
const FALLBACK_BOX_BARS = 1;
const WAVEFORM_COLOR = "#4fa3ff";
// The name band along the top of a region (as in Logic), and the elements that can be given a colour.
const BOX_HEAD = 13;
const COLORABLE_TAGS = new Set(["Layer", "Segment", "Option", "Stinger"]);
const DROPZONE_HEIGHT = 13;
// Same VU-meter dB range/release-smoothing constants as wa-mixer-view.js's
// own meters (mirrored, not shared — see _startMeterLoop).
const VU_MIN_DB = -48;
const VU_MAX_DB = 0;
const VU_RELEASE = 0.85;
// Selectable grid resolutions (the little menu next to the zoom buttons) —
// straight subdivisions (1/4, 1/8, 1/16, 1/32) plus the two common triplet
// ones (1/12, 1/24), each expressed in *beats* since this engine always
// defines one beat as a quarter note (60/tempo) regardless of the meter's
// denominator (see readSectionInfo). "off" means no grid at all: beats still
// show on the ruler, but nothing snaps to anything (see _effectiveGridBeats).
const GRID_RESOLUTIONS = [
	{ label: "1/4", beats: 1 },
	{ label: "1/8", beats: 0.5 },
	{ label: "1/12", beats: 1 / 3 },
	{ label: "1/16", beats: 0.25 },
	{ label: "1/24", beats: 1 / 6 },
	{ label: "1/32", beats: 0.125 }
];
// Ticks/snap points closer together than this (in px) start reading as a
// solid smear rather than individual gridlines — the floor the zoom-adaptive
// resolution in _effectiveGridBeats won't go finer than.
const MIN_TICK_SPACING_PX = 6;
// A <Segment> can legitimately start before bar 1 (an upbeat/anacrusis for
// the whole Layer) — pos values like "0.4.1" or a negative bar number are
// valid per the position type. The timeline reserves a fixed pre-roll of
// this many bars so that content has somewhere to render; Hans's own
// suggested cap.
const PRE_ROLL_BARS = 2;

const template = document.createElement("template");
template.innerHTML = `
	<style>
		:host {
			display: flex;
			flex-direction: column;
			height: 100%;
			font: 0.8rem/1.3 system-ui, sans-serif;
			background: #101214;
			user-select: none;
		}
		.transport {
			display: flex;
			align-items: center;
			gap: 0.4rem;
			padding: 0.4rem 0.6rem;
			border-bottom: 1px solid var(--waw-border, #2f2f2f);
			flex: 0 0 auto;
			flex-wrap: wrap;
		}
		.tp-btn {
			background: #24272c;
			border: 1px solid var(--waw-border, #2f2f2f);
			color: inherit;
			border-radius: 4px;
			padding: 0.3rem 0.55rem;
			font-size: 0.85rem;
			line-height: 1;
			cursor: pointer;
			min-width: 2rem;
		}
		.tp-btn:hover {
			background: #2f333a;
		}
		.tp-btn.active {
			background: var(--waw-accent, #4fa3ff);
			border-color: var(--waw-accent, #4fa3ff);
			color: #06131f;
		}
		.tp-position {
			font-family: var(--waw-mono-font, Menlo, Monaco, "Courier New", monospace);
			color: var(--waw-fg, #e8e8e8);
			margin-left: 0.3rem;
			white-space: nowrap;
		}
		.tp-info {
			color: var(--waw-muted, #8a8a8a);
			white-space: nowrap;
		}
		/* Tempo/timeSign/id, each double-clickable in place (see
		   _renderTransportInfo/_startInfoFieldEdit) — cursor alone marks
		   them as interactive, no extra hover chrome (per Hans). */
		.tp-info-field {
			cursor: pointer;
		}
		.tp-info-input {
			font: inherit;
			font-family: inherit;
			background: #24272c;
			border: 1px solid var(--waw-accent, #4fa3ff);
			color: var(--waw-fg, #e8e8e8);
			border-radius: 3px;
			padding: 0 0.25rem;
			width: 4.5rem;
		}
		.zoom-controls {
			margin-left: auto;
			display: flex;
			align-items: center;
			gap: 0.25rem;
			color: var(--waw-muted, #8a8a8a);
		}
		.grid-select {
			background: #24272c;
			border: 1px solid var(--waw-border, #2f2f2f);
			color: inherit;
			border-radius: 4px;
			font-size: 0.75rem;
			padding: 0.15rem 0.3rem;
			cursor: pointer;
		}
		.zoom-btn {
			background: #24272c;
			border: 1px solid var(--waw-border, #2f2f2f);
			color: inherit;
			border-radius: 4px;
			width: 1.5rem;
			height: 1.5rem;
			line-height: 1;
			cursor: pointer;
		}
		.zoom-btn:hover {
			background: #2f333a;
		}

		.scroll-area {
			flex: 1 1 auto;
			overflow-y: auto;
			overflow-x: hidden;
			position: relative;
		}
		/* Layers and Stingers each get their own independent horizontal
		   scroll (nested inside .scroll-area's single shared vertical one) —
		   a Stinger isn't on the Section's own timeline (it can trigger at
		   any moment), so its row shouldn't be dragged sideways by the
		   Layer area's playhead-follow auto-scroll during playback. */
		.layer-scroll,
		.stinger-scroll {
			overflow-x: auto;
			/* Each area's own height is set explicitly by
			   _applyLayerStingerSplit — auto here (not hidden) so content
			   squeezed below its natural size (Stingers borrowing space
			   from Layers, or vice versa at the Layer-minimum floor) still
			   scrolls internally rather than just clipping. */
			overflow-y: auto;
		}
		.section-divider {
			padding: 0.35rem 0.5rem;
			font: 600 0.68rem/1.2 system-ui, sans-serif;
			text-transform: uppercase;
			letter-spacing: 0.06em;
			color: var(--waw-muted, #8a8a8a);
			border-top: 2px solid var(--waw-border, #2f2f2f);
			border-bottom: 1px solid var(--waw-border, #2f2f2f);
			background: var(--waw-panel-bg, #1a1a1a);
		}
		/* The Stinger divider sits directly between the Layer and Stinger
		   scroll areas, so it doubles as the draggable handle between them
		   (see _onDividerResizeStart) — per Hans (2026-09-02), every panel
		   with two stacked areas gets a movable divider. The cursor alone
		   signals that (no extra hover color, per Hans). */
		.stinger-divider {
			cursor: row-resize;
			touch-action: none;
		}
		/* A normal divider between the label+volume+M/S+output column and
		   the graphical Segment arrange area, per Hans (2026-09-09) —
		   spans .scroll-area's own visible height (it's a direct child, not
		   nested in .layer-scroll/.stinger-scroll, so it stays put through
		   both areas' independent horizontal scrolling, same reasoning as
		   .layer-label's own position:sticky). left is set from
		   this._labelWidth (see _applyLabelWidth), not this constant. */
		.label-resize-handle {
			position: absolute;
			top: 0;
			bottom: 0;
			left: ${DEFAULT_LABEL_WIDTH}px;
			width: 6px;
			margin-left: -3px;
			cursor: ew-resize;
			touch-action: none;
			z-index: 6;
		}
		.label-resize-handle:hover {
			background: rgba(79, 163, 255, 0.25);
		}
		.empty-hint {
			color: var(--waw-muted, #8a8a8a);
			text-align: center;
			padding: 2rem 1rem;
		}
		.grid {
			position: relative;
			display: grid;
			/* Set per-instance via --label-width (see _applyLabelWidth) —
			   user-resizable now, not a fixed constant. */
			grid-template-columns: var(--label-width, ${DEFAULT_LABEL_WIDTH}px) 1fr;
			width: max-content;
			min-width: 100%;
		}
		/* A Logic-like scheme: mid-grey track headers and ruler, a darker arrange area with a line at
		   every bar and beat, and regions in the colour of their track (see colors.js). */
		.corner,
		.ruler {
			background: #353538;
		}
		.layer-label {
			background: linear-gradient(#444447, #3a3a3d);
			color: #e6e6e6;
		}
		.corner {
			position: sticky;
			top: 0;
			left: 0;
			z-index: 6;
			border-bottom: 1px solid var(--waw-border, #2f2f2f);
			border-right: 1px solid var(--waw-border, #2f2f2f);
		}
		.ruler {
			position: sticky;
			top: 0;
			z-index: 5;
			width: 100%;
			height: ${RULER_HEIGHT}px;
			border-bottom: 1px solid var(--waw-border, #2f2f2f);
			overflow: hidden;
		}
		.ruler-tick {
			position: absolute;
			top: 0;
			bottom: 0;
			border-left: 1px solid var(--waw-tree-connector, #3a3a3a);
		}
		.ruler-tick.bar {
			border-left-color: var(--waw-muted, #8a8a8a);
		}
		.ruler-tick.sub {
			opacity: 0.5;
		}
		.ruler-tick.sub.tier-2 {
			opacity: 0.32;
		}
		.ruler-tick.sub.tier-3 {
			opacity: 0.18;
		}
		.ruler-tick .tick-label {
			position: absolute;
			top: 2px;
			left: 3px;
			font-size: 0.65rem;
			color: var(--waw-muted, #8a8a8a);
			white-space: nowrap;
		}
		.layer-label {
			position: sticky;
			left: 0;
			z-index: 4;
			display: flex;
			align-items: center;
			gap: 0.3rem;
			padding: 0 0.5rem;
			border-bottom: 1px solid #19191b;
			border-right: 1px solid #19191b;
			font-family: var(--waw-mono-font, Menlo, Monaco, "Courier New", monospace);
			overflow: hidden;
			cursor: pointer;
		}
		/* Opaque, not a translucent rgba() tint — .layer-label is
		   position:sticky, floating over this row's own horizontally
		   scrolling lane (Segment boxes, waveforms, the loop marker, the
		   playhead). A translucent selected background let all of that
		   scrolled content show straight through the label/fader/M-S/output
		   area whenever its row was selected. Pre-mixed with the panel's own
		   background color (--waw-panel-bg's default #1a1a1a) at the same
		   18% blue as before, since a plain rgba() here can't stay opaque.
		   Per Hans (2026-09-08) bug report. */
		.layer-label.selected {
			background: linear-gradient(#5a5a60, #4e4e54);
		}
		/* The track's number in its colour (Logic's coloured number block), flush to the left edge. */
		.track-no {
			flex: 0 0 auto;
			align-self: stretch;
			display: flex;
			align-items: center;
			justify-content: center;
			min-width: 22px;
			margin: 0 0.15rem 0 -0.5rem;
			font: 600 0.68rem/1 system-ui, sans-serif;
			background: var(--track-color, #3b78e7);
			color: var(--track-fg, #fff);
		}
		.layer-label-text {
			/* flex:0 0 72px (a fixed basis, no grow/shrink) instead of the
			   old max-width:72px — that let a short label (e.g. "B1") size
			   down to just its own content width, handing the leftover
			   space to .layer-controls (flex:1 1 auto) instead, which made
			   the volume fader a different length on every row depending on
			   how many characters its label/id/class happened to have. A
			   fixed-width label cell means every row's .layer-controls gets
			   the exact same amount of space, and the fader is the same
			   length everywhere. Per Hans (2026-09-09) bug report. */
			flex: 0 0 72px;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		/* The new per-row controls (volume/VU, mute, solo, output) — a
		   vertical divider shared between the <Layer> and <Stinger> label
		   areas (both use this same .layer-label/.layer-controls pair), per
		   Hans (2026-09-08). flex:1 1 auto claims all of .layer-label's
		   space left over after the (non-growing) text — NOT margin-left:
		   auto, which would consume that slack as empty margin instead of
		   space the fader's own flex-grow (see _buildGainFader) can expand
		   into. The first control's margin-left:auto (below) keeps M/S/
		   output pinned to the true right edge for the rare case where the
		   fader has already hit its own 200px ceiling and space still
		   remains — an auto margin rather than justify-content:flex-end,
		   which pushed any *overflow* out the left (start) edge instead,
		   hiding the fader and M under the label text whenever the column
		   was too narrow (found 2026-10-04 when restoring these controls).
		   The cluster's own overflow:hidden is what makes controls that
		   don't fit (see _buildGainFader's floor) clip away off the right
		   end instead of forcing the row wider. */
		.layer-controls {
			display: flex;
			align-items: center;
			gap: 3px;
			flex: 1 1 auto;
			min-width: 0;
			overflow: hidden;
			padding-left: 0.4rem;
			border-left: 1px solid var(--waw-border, #2f2f2f);
			height: 60%;
		}
		.layer-controls > :first-child {
			margin-left: auto;
		}
		.layer-fader {
			/* Shadow DOM doesn't inherit main.css's global box-sizing reset —
			   without this the 1px border renders outside min-width/
			   max-width, same class of bug already guarded against
			   elsewhere (see wa-composition-view.js's .loop-circle). */
			box-sizing: border-box;
			position: relative;
			flex: 1 1 100px;
			min-width: 50px;
			max-width: 200px;
			height: 10px;
			cursor: ew-resize;
		}
		/* The track's own rounded pill background + fill clipping lives here,
		   separate from .layer-fader itself, so .layer-fader-handle (a 16px
		   round knob overlapping the 10px track's top/bottom edges) can be a
		   plain sibling that isn't also clipped by this element's own
		   overflow:hidden — it used to be, cropping the handle into a flat
		   rectangle. Per Hans (2026-09-09 bug report).
		*/
		.layer-fader-track {
			position: absolute;
			inset: 0;
			background: #2a2a2a;
			border-radius: 999px;
			overflow: hidden;
		}
		/* The gain *set-point* — always visible (unlike the VU below, which
		   sits at 0 whenever nothing's actually playing) so the track shows
		   a sensible filled/empty split even at rest, macOS-slider-style.
		   Per Hans (2026-09-09). */
		.layer-fader-track-fill {
			position: absolute;
			top: 0;
			bottom: 0;
			left: 0;
			width: 0%;
			background: #6b6b6b;
			pointer-events: none;
		}
		/* Live level meter (see _connectMeters/_startMeterLoop), layered on
		   top of the track fill — width driven straight off an AnalyserNode
		   tapped onto the live Layer/Stinger's own [object].bus.output, per
		   Hans (2026-09-09). Only actually visible while real signal is
		   passing through; the grey track fill above shows through
		   otherwise. */
		.layer-fader-vu {
			position: absolute;
			top: 0;
			bottom: 0;
			left: 0;
			width: 0%;
			background: linear-gradient(90deg, #2c7a3b, #3fae52);
			pointer-events: none;
		}
		/* The gain position's own handle — a round knob overlapping the
		   track's top/bottom edges, macOS-slider-style (per Hans,
		   2026-09-09, reference screenshot), not the thin vertical line
		   this used to be. */
		.layer-fader-handle {
			position: absolute;
			top: 50%;
			left: 0%;
			width: 16px;
			height: 16px;
			margin-left: -8px;
			margin-top: -8px;
			border-radius: 50%;
			background: #c9c9c9;
			z-index: 1;
			box-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
			pointer-events: none;
		}
		.layer-toggle-btn {
			box-sizing: border-box;
			flex: 0 0 auto;
			width: 18px;
			height: 18px;
			border-radius: 3px;
			border: 1px solid var(--waw-border, #2f2f2f);
			background: #24272c;
			color: var(--waw-muted, #8a8a8a);
			font-size: 0.62rem;
			font-weight: 700;
			line-height: 1;
			padding: 0;
			cursor: pointer;
		}
		.layer-toggle-btn:hover {
			background: #2f333a;
		}
		.mute-btn.active {
			background: #7a6a1a;
			color: #ffe066;
			border-color: #a68a2a;
		}
		.solo-btn.active {
			background: #1a6a2a;
			color: #66ff8a;
			border-color: #2aa64a;
		}
		.layer-output-btn {
			box-sizing: border-box;
			flex: 0 0 auto;
			width: 18px;
			height: 18px;
			border-radius: 3px;
			border: 1px solid var(--waw-border, #2f2f2f);
			background: #24272c;
			color: var(--waw-muted, #8a8a8a);
			font-size: 0.65rem;
			line-height: 1;
			padding: 0;
			cursor: pointer;
		}
		.layer-output-btn:hover {
			background: #2f333a;
		}
		.layer-output-btn.active {
			background: #1a4a6a;
			color: #66c6ff;
			border-color: #2a7aa6;
		}
		/* Same box as .layer-label, swapped in on double-click (see
		   _startAttributeEdit) — an actual <input> instead of a <div>, same
		   idea as wa-mixer-view.js's own channel-strip rename. */
		.inline-rename-input {
			box-sizing: border-box;
			height: 100%;
			width: 100%;
			font: inherit;
			font-family: var(--waw-mono-font, Menlo, Monaco, "Courier New", monospace);
			background: #24272c;
			border: 1px solid var(--waw-accent, #4fa3ff);
			color: inherit;
			border-radius: 3px;
			padding: 0 0.4rem;
		}
		.layer-lane {
			/* Contains this lane's own stacking order (z-index:5,
			   stinger-anchor z-index:6, stinger-pointer z-index:7, ...) so
			   none of it can out-rank .layer-label's z-index:4 in the outer
			   context — without this, those higher z-index values compared
			   directly against the label (a DOM sibling, not an ancestor, so
			   nothing here contained them), meaning a loop marker/stinger
			   anchor/pointer whose scrolled position happened to land under
			   the sticky label rendered ON TOP of it instead of being hidden
			   behind its opaque background. Per Hans (2026-09-08) bug
			   report/screenshot. */
			isolation: isolate;
			position: relative;
			width: 100%;
			border-bottom: 1px solid #19191b;
			/* A line at every bar (dark) and beat (faint); the sizes and the origin are set per lane
			   (see _decorateLane). */
			background-color: #2b2b2e;
			background-image:
				linear-gradient(90deg, rgba(0, 0, 0, 0.4) 1px, transparent 1px),
				linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
			background-size: var(--bar-px, 100%) 100%, var(--beat-px, 100%) 100%;
			background-position: var(--bar-x, 0) 0, var(--bar-x, 0) 0;
			overflow: hidden;
		}
		.layer-lane.drop-active {
			outline: 2px dashed var(--waw-accent, #4fa3ff);
			outline-offset: -2px;
		}
		/* The left column of a gap is sticky and opaque, like a .layer-label, so that what scrolls
		   past in the gap (the loop area, the playhead) is hidden behind it. Its text and border are
		   hidden with transparent colours, not opacity, which would make the cover see-through. */
		.dropzone-filler {
			position: sticky;
			left: 0;
			z-index: 4;
			background: #101214;
			border-right: 1px solid transparent;
			display: flex;
			align-items: center;
			padding: 0 0.5rem;
			font-family: var(--waw-mono-font, Menlo, Monaco, "Courier New", monospace);
			font-size: 0.75rem;
			font-style: italic;
			overflow: hidden;
			white-space: nowrap;
			color: transparent;
			transition: color 0.08s ease-out, border-color 0.08s ease-out;
		}
		.dropzone-filler.preview-layer {
			color: var(--waw-muted, #8a8a8a);
			border-right-color: var(--waw-border, #2f2f2f);
		}
		.dropzone {
			position: relative;
			isolation: isolate;
			height: ${DROPZONE_HEIGHT}px;
			transition: height 0.08s ease-out;
		}
		.dropzone.drop-active {
			background: var(--waw-accent, #4fa3ff);
		}
		.dropzone.preview-layer {
			background: rgba(255, 255, 255, 0.03);
			border-top: 1px dashed var(--waw-muted, #8a8a8a);
			border-bottom: 1px dashed var(--waw-muted, #8a8a8a);
		}
		.dropzone.preview-layer.drop-active {
			background: rgba(255, 255, 255, 0.03);
		}
		.segment-ghost {
			position: absolute;
			border: 2px dashed var(--waw-accent, #4fa3ff);
			background: rgba(79, 163, 255, 0.15);
			border-radius: 4px;
			pointer-events: none;
			z-index: 4;
			display: none;
		}
		.segment-handle {
			position: absolute;
			top: 2px;
			width: 9px;
			z-index: 3;
			cursor: grab;
			display: flex;
			align-items: center;
			justify-content: center;
			font-size: 0.5rem;
			line-height: 1;
			color: var(--waw-fg, #e8e8e8);
			background: rgba(255, 255, 255, 0.14);
			border-radius: 3px 0 0 3px;
			opacity: 0.6;
		}
		.segment-handle:hover {
			opacity: 1;
		}
		.loop-repeat {
			opacity: 0.4;
		}
		/* A Layer's loop area sits in the gap above the Layer: a thick line in the Layer's colour with a
		   small hook at each end. It always starts at bar 1; the end hook is dragged. A click switches
		   the loop off (very faint, and loopEnd="off" in the XML) and on again. */
		.loop-area {
			position: absolute;
			top: 0;
			height: 100%;
			z-index: 5;
			cursor: pointer;
			touch-action: none;
			transition: opacity 0.12s ease-out;
		}
		.loop-area.inactive {
			opacity: 0.25;
		}
		.loop-line {
			position: absolute;
			left: 0;
			right: 0;
			top: 4px;
			height: 4px;
			border-radius: 2px;
			background: var(--loop-color);
		}
		.loop-hook {
			position: absolute;
			top: 4px;
			bottom: 0;
			width: 3px;
			background: var(--loop-color);
		}
		.loop-hook.start {
			left: 0;
			border-radius: 2px 0 0 2px;
		}
		.loop-hook.end {
			right: 0;
			border-radius: 0 2px 2px 0;
			cursor: ew-resize;
		}
		/* A hit area wider than the hook itself */
		.loop-hook.end::before {
			content: "";
			position: absolute;
			top: -1px;
			bottom: -1px;
			left: -7px;
			right: -5px;
		}
		.stinger-anchor {
			position: absolute;
			top: 0;
			bottom: 0;
			width: 9px;
			margin-left: -4px;
			cursor: grab;
			z-index: 6;
			touch-action: none;
		}
		.stinger-anchor:active {
			cursor: grabbing;
		}
		/* The second, un-draggable anchor line shown inside a with-Options
		   Stinger's box (each Option's own pos is relative to it, but it
		   can't itself be dragged — see _buildStingerLane) — no grab cursor,
		   and pointer-events:none so it doesn't sit in the way of dragging
		   the nested Options underneath it. */
		.stinger-anchor.static {
			cursor: default;
			pointer-events: none;
		}
		.stinger-anchor::before {
			content: "";
			position: absolute;
			top: 0;
			bottom: 0;
			left: 50%;
			width: 2px;
			background: var(--waw-danger, #e5484d);
			transform: translateX(-50%);
		}
		/* Live preview guides shown across a Stinger's lane while its anchor
		   is being dragged — see _updateStingerQuantizeGuides. */
		.stinger-quantize-guide {
			position: absolute;
			top: 0;
			bottom: 0;
			width: 1px;
			background: rgba(229, 72, 77, 0.35);
			pointer-events: none;
			z-index: 2;
		}
		/* changeOnNext boundary marks — see _renderChangeOnNextMarks. Short
		   (33% of content height, from the top) and dark gray, distinct from
		   the anchor's red. */
		.change-on-next-mark {
			position: absolute;
			top: 0;
			height: 33%;
			width: 7px;
			margin-left: -3px;
			cursor: ew-resize;
			z-index: 3;
			touch-action: none;
		}
		.change-on-next-mark::before {
			content: "";
			position: absolute;
			top: 0;
			bottom: 0;
			left: 50%;
			width: 1px;
			background: #666;
			transform: translateX(-50%);
		}
		/* A triggered Stinger's own live position pointer — see
		   _triggerStinger/_updateStingerPointers. Same look as the main
		   .playhead, scoped to just this Stinger's own row. */
		.stinger-pointer {
			position: absolute;
			top: 0;
			width: 0;
			border-left: 2px solid #ff5a5a;
			z-index: 7;
			pointer-events: none;
		}
		/* A round, YouTube-style play button centered on a Stinger's own
		   content — same look as wa-composition-view.js's own
		   .section-play-btn, replacing the old double-click-to-trigger
		   gesture. Per Hans (2026-09-09). A child of the Stinger's own box
		   or bare-waveform canvas (both already position: absolute — see
		   _buildStingerLane/_renderWaveformOnly/_renderTimedBox), so
		   top/left:50% centers it on that element's own box, not the whole
		   (much wider, scrollable) lane. */
		.stinger-play-btn {
			position: absolute;
			top: 50%;
			left: 50%;
			transform: translate(-50%, -50%);
			border-radius: 50%;
			border: none;
			background: rgba(0, 0, 0, 0.55);
			color: #fff;
			display: flex;
			align-items: center;
			justify-content: center;
			padding: 0;
			cursor: pointer;
			z-index: 4;
		}
		.stinger-play-btn:hover {
			background: rgba(0, 0, 0, 0.75);
		}
		.stinger-play-btn svg {
			width: 46%;
			height: 46%;
			margin-left: 8%;
			fill: currentColor;
		}
		/* The rest of a Stinger's own box/content (and its nested Options)
		   drags to reposition relative to the anchor — gets the horizontal
		   double-arrow the anchor itself used to show, now that the anchor
		   has its own "grab" cursor instead. */
		.stinger-grid .timed-box,
		.stinger-grid .nested-option {
			cursor: ew-resize;
		}
		/* A region: solid in its track's colour with a band for the name on top and the waveform
		   below it, black on a light region and white on a dark one. The colours come from
		   regionStyle() as --box-fill, --box-head, --box-border and --box-fg. */
		.timed-box {
			position: absolute;
			border-radius: 3px;
			border: 1px solid var(--box-border, rgba(0, 0, 0, 0.5));
			background: var(--box-fill, #3b78e7);
			color: var(--box-fg, #fff);
			--head-h: ${BOX_HEAD}px;
			/* No overflow:hidden — a Segment/Option whose real decoded audio
			   runs past its own (possibly bar-quantized) length is meant to
			   show that as a visible tail past its own box, not get it clipped
			   away. Everything nested is already explicitly sized to its own
			   container, so nothing unwanted spills as a side effect. */
			cursor: pointer;
		}
		.timed-box .box-head {
			position: absolute;
			left: 0;
			right: 0;
			top: 0;
			height: var(--head-h);
			background: var(--box-head, rgba(255, 255, 255, 0.18));
			border-radius: 2px 2px 0 0;
			pointer-events: none;
		}
		.timed-box.selected {
			outline: 1px solid #fff;
			outline-offset: -1px;
		}
		.timed-box.drop-active {
			outline: 2px dashed var(--waw-fg, #e8e8e8);
			outline-offset: -2px;
		}
		/* Drag to change a closed Segment's, or a Stinger's, own length (see
		   _buildLengthResizeHandle) — the cursor alone marks it as
		   draggable, no extra visible chrome (per Hans, 2026-09-02). */
		.length-resize-handle {
			position: absolute;
			top: 0;
			bottom: 0;
			right: 0;
			width: 8px;
			cursor: ew-resize;
			touch-action: none;
			z-index: 2;
		}
		.timed-box > canvas {
			position: absolute;
			left: 0;
			right: 0;
			top: var(--head-h);
			bottom: 0;
			width: 100%;
			height: calc(100% - var(--head-h));
		}
		.timed-box .box-label {
			position: absolute;
			top: 0;
			left: 4px;
			font-size: 0.62rem;
			font-weight: 600;
			line-height: ${BOX_HEAD}px;
			color: var(--box-fg, #fff);
			opacity: 1;
			pointer-events: none;
			white-space: nowrap;
			z-index: 1;
		}
		/* An Option nested inside a closed Segment/Stinger box (.nested-option
		   is itself a .timed-box descendant, so the rule above already
		   matches its own .box-label too) would otherwise sit at the exact
		   same top-left spot as that Segment/Stinger's OWN label, colliding
		   directly on top of it. Per Hans (2026-09-16): same green as its own
		   waveform, anchored to the bottom (with a small margin) instead of
		   the top — the Segment/Stinger's own label stays exactly as it was. */
		.nested-option .box-label {
			top: auto;
			bottom: 2px;
			line-height: 1.2;
			font-weight: 400;
			color: var(--box-fg, #fff);
		}
		/* Same spot as .box-label, swapped in on double-click (see
		   _startAttributeEdit) — a real input, so (unlike .box-label) it needs
		   its own pointer-events:auto rather than inheriting none. */
		.box-label-input {
			position: absolute;
			top: 1px;
			left: 4px;
			width: calc(100% - 8px);
			font-size: 0.62rem;
			font-family: inherit;
			background: #14181e;
			border: 1px solid var(--waw-accent, #4fa3ff);
			color: var(--waw-fg, #e8e8e8);
			border-radius: 2px;
			padding: 0 2px;
			z-index: 2;
		}
		/* One small tag per <Command> child of a Layer/Segment/Option/Stinger —
		   the only representation Command elements get in this view, per Hans
		   (previously none at all). Plain flex row by default (fits inline
		   into .layer-label's own flex row); absolutely positioned only when
		   nested inside a .timed-box, which is itself position:absolute. */
		.command-marks {
			display: flex;
			align-items: center;
			gap: 2px;
			flex: 0 0 auto;
		}
		.timed-box .command-marks {
			position: absolute;
			bottom: 1px;
			right: 2px;
			z-index: 2;
		}
		.command-mark {
			width: 7px;
			height: 7px;
			border-radius: 2px;
			background: #e8d34d;
			border: 1px solid #7a6a10;
			cursor: pointer;
			flex: 0 0 auto;
		}
		.command-mark:hover {
			border-color: var(--waw-accent, #4fa3ff);
		}
		.command-mark.selected {
			outline: 1px solid var(--waw-fg, #e8e8e8);
			outline-offset: 1px;
		}
		.nested-option {
			position: absolute;
			border-top: 1px solid rgba(0, 0, 0, 0.35);
			border-left: 1px solid rgba(0, 0, 0, 0.35);
			overflow: hidden;
			pointer-events: none;
		}
		.color-picker {
			margin-right: 0.35rem;
			align-self: center;
		}
		.nested-option:first-child {
			border-top: none;
		}
		.nested-option canvas {
			position: absolute;
			inset: 0;
			width: 100%;
			height: 100%;
		}
		.timed-box .disclosure {
			position: absolute;
			top: 1px;
			right: 2px;
			z-index: 2;
			background: none;
			border: none;
			color: var(--waw-fg, #e8e8e8);
			opacity: 0.8;
			cursor: pointer;
			font-size: 0.6rem;
			padding: 0 0.1rem;
			line-height: 1.2;
		}
		.playhead {
			position: absolute;
			top: 0;
			bottom: 0;
			width: 0;
			border-left: 2px solid #ff5a5a;
			z-index: 3;
			pointer-events: none;
		}
	</style>
	<div class="transport">
		<span class="tp-position">1.1.00</span>
		<span class="tp-info"></span>
		<div class="zoom-controls">
			<wa-color-picker class="color-picker" disabled title="Colour of the selected Layer, Segment, Option or Stinger (select one to use it)"></wa-color-picker>
			<select class="grid-select" title="Grid resolution"></select>
			<span>H</span>
			<button class="zoom-btn" data-zoom="h-out">−</button>
			<button class="zoom-btn" data-zoom="h-in">+</button>
			<span>V</span>
			<button class="zoom-btn" data-zoom="v-out">−</button>
			<button class="zoom-btn" data-zoom="v-in">+</button>
		</div>
	</div>
	<div class="scroll-area">
		<div class="section-divider layers-divider">Layers</div>
		<div class="layer-scroll">
			<div class="grid" hidden>
				<div class="corner"></div>
				<div class="ruler"></div>
			</div>
		</div>
		<div class="section-divider stinger-divider">Stingers</div>
		<div class="stinger-scroll">
			<div class="grid stinger-grid"></div>
		</div>
		<div class="empty-hint">Select a &lt;Section&gt; element to see it here.</div>
		<div class="label-resize-handle" hidden></div>
	</div>
`;

// Walks up from `node` (inclusive) to find the nearest enclosing <Section> —
// `node` itself if it already is one, otherwise the first Section ancestor,
// or null if it isn't inside one at all (Sections never nest, so there's
// only ever at most one). Used by _onStoreChange to resolve which Section a
// selection made anywhere in its subtree (Layer/Segment/Option/Stinger/...)
// should show, not just a selection landing on the Section itself.
function nearestSection(node) {
	let cur = node;
	while (cur) {
		if (cur.tagName === "Section") return cur;
		if (!cur.parent) return null;
		cur = ops.findNodeById(xmlStore.root, cur.parent);
	}
	return null;
}

export class WaSectionView extends HTMLElement {
	constructor() {
		super();
		this.attachShadow({ mode: "open" });
		this.shadowRoot.appendChild(template.content.cloneNode(true));

		this._scrollArea = this.shadowRoot.querySelector(".scroll-area");
		this._layerScroll = this.shadowRoot.querySelector(".layer-scroll");
		this._grid = this.shadowRoot.querySelector(".layer-scroll .grid");
		this._ruler = this.shadowRoot.querySelector(".ruler");
		this._layersDivider = this.shadowRoot.querySelector(".layers-divider");
		this._stingerDivider = this.shadowRoot.querySelector(".stinger-divider");
		this._stingerScroll = this.shadowRoot.querySelector(".stinger-scroll");
		this._stingerGrid = this.shadowRoot.querySelector(".stinger-grid");
		this._emptyHint = this.shadowRoot.querySelector(".empty-hint");
		this._positionEl = this.shadowRoot.querySelector(".tp-position");
		this._infoEl = this.shadowRoot.querySelector(".tp-info");
		this._labelResizeHandle = this.shadowRoot.querySelector(".label-resize-handle");
		this._colorPicker = this.shadowRoot.querySelector(".color-picker");
		this._colorPicker.palette = REGION_PALETTE;
		// Colours by the element's `id` attribute (an id is what survives a save and a reload): a track's
		// (<Layer>, <Stinger>) own colour, given at random the first time it is shown, and the colour of
		// a <Segment>/<Option> that was given one of its own. Saved in workstation-state.json.
		this._colors = {};
		this._colorsDirty = false;
		this._colorRenderPending = false;
		// A Layer's loop end while its loop is switched off (saved: "sectionLoops")
		this._loopMemory = {};

		this._pxPerSecond = DEFAULT_PX_PER_SEC;
		this._rowHeight = DEFAULT_ROW_HEIGHT;
		// Per-Section zoom memory (see _onStoreChange's own save/restore
		// around _lastSectionId switching) — each <Section> keeps its own
		// H/V zoom instead of all of them sharing this one always-mounted
		// view's single _pxPerSecond/_rowHeight. Per Hans (2026-09-08).
		this._zoomBySectionId = new Map();
		// User-resizable width of the label+volume+M/S+output column (see
		// _wireLabelResize/_applyLabelWidth) — per Hans (2026-09-09).
		this._labelWidth = DEFAULT_LABEL_WIDTH;
		// Live VU meters, keyed by Layer/Stinger internal tree id — see
		// _connectMeters/_startMeterLoop.
		this._meterState = new Map();
		this._meterRafId = null;
		// Solo is never persisted (see _buildSoloButton) — purely in-memory,
		// keyed by tagName ("Layer"/"Stinger" are separate solo pools):
		// tagName -> { soloedIds: Set<internal id>, preSoloMute: Map<internal id, boolean> }.
		this._soloState = new Map();
		// Share of the Layer/Stinger area's vertical space given to Layers
		// (Stingers gets the rest) — user-draggable via .stinger-divider (see
		// _onDividerResizeStart), 80/20 initially per Hans (2026-09-02).
		this._layerStingerRatio = 0.8;
		// The finest grid the zoom-adaptive resolution (_effectiveGridBeats) is
		// allowed to reach — "1/4" through "1/32", or "off" to disable
		// grid/snapping entirely. User-selectable via the grid-resolution menu.
		this._gridResolution = "1/16";
		this._cursorTime = 0;
		this._isPlaying = false;
		this._playStartAudioTime = 0;
		// Click-to-seek's own per-<Section> pending position (internal tree id
		// -> seconds from bar 1) — currently unused dead state, kept declared
		// because _onRulerClick/_seekTo/_onBeforePlay/_onPlayerStop still
		// read/write it; the feature itself is disabled (see the file header
		// comment) until its listener registrations in connectedCallback are
		// restored.
		this._pendingOffsetBySectionId = new Map();
		this._renderToken = 0;
		this._bufferCache = new Map(); // resolvedUrl -> Promise<AudioBuffer>
		this._resolvedBuffers = new Map(); // resolvedUrl -> AudioBuffer, once decode() actually settles (Promises can't be read synchronously, needed for a ghost's width during dragover)
		this._lastSectionId = null;
		this._maxDecodedEnd = 0; // seconds; grows monotonically as bare-layer srcs decode
		this._openSegmentIds = new Set();
		this._selectedIds = new Set(); // multi-select for bulk delete (Layer/Segment/Option ids)
		this._lastSelfSelectedId = null; // see _onStoreChange's external-selection sync
		// Set around this view's own xmlStore.updateAttributes writes (see
		// _commitAttributes) so _onStoreChange's own full _renderSection
		// rebuild doesn't run in response to them — same guard/reasoning as
		// wa-mixer-view.js's own _isLocalEdit. Without it, a continuous-commit
		// drag (the gain fader, see _buildGainFader) rebuilt the whole
		// Section's DOM on every pointermove tick, destroying and replacing
		// the very element the pointer was captured on mid-drag — the drag
		// then "stuck" after the first tick, per Hans (2026-09-09) bug
		// report.
		this._isLocalEdit = false;
		this._dragState = null; // {kind, nodeId, grabOffsetSeconds} for an in-progress Option/Segment drag — set at dragstart since dataTransfer.getData() isn't readable until drop; grabOffsetSeconds is where within the box the drag started, so the box keeps that same offset from the cursor instead of snapping its left edge under it
		this._activeStingerTriggers = new Map(); // stingerId -> {triggerAudioTime, startOffsetSeconds, durationSeconds, el} — see _triggerStinger

		this._onKeyDown = this._onKeyDown.bind(this);
		this._onPlayerStoreChange = this._onPlayerStoreChange.bind(this);
		this._onPlayerStop = this._onPlayerStop.bind(this);
		this._onBeforePlay = this._onBeforePlay.bind(this);
		this._onDividerResizeMove = this._onDividerResizeMove.bind(this);
		this._onDividerResizeEnd = this._onDividerResizeEnd.bind(this);
		this._onLabelResizeMove = this._onLabelResizeMove.bind(this);
		this._onLabelResizeEnd = this._onLabelResizeEnd.bind(this);
		// .scroll-area's clientHeight is 0 (or stale) the moment a Section
		// first becomes visible — e.g. right after wa-preview.js flips its
		// "section" state to display:block, that layout hasn't happened yet
		// in the same synchronous call as _renderSection's own measurement —
		// so the very first _applyLayerStingerSplit call used to under-size
		// Layers down to its one-row minimum until *something else* (like
		// dragging the divider) forced a re-measure, per Hans (2026-09-02).
		// Re-running the split whenever this area's real size changes (first
		// paint included) fixes that without having to guess the right delay.
		this._resizeObserver = new ResizeObserver(() => {
			if (this._lastLayersNaturalHeight !== undefined) {
				this._applyLayerStingerSplit(this._lastLayersNaturalHeight, this._lastStingersNaturalHeight);
			}
		});
	}

	connectedCallback() {
		this.shadowRoot.querySelectorAll(".zoom-btn").forEach((btn) => {
			btn.addEventListener("click", () => this._handleZoom(btn.dataset.zoom));
		});
		// Trackpad/Magic Trackpad pinch (browsers synthesize this as wheel +
		// ctrlKey) zooms this view's own content directly, per Hans
		// (2026-09-02) — added on `this` rather than some inner element so it
		// catches the gesture anywhere over the Section preview.
		this.addEventListener("wheel", (e) => this._onWheelZoom(e), { passive: false });
		this._stingerDivider.addEventListener("pointerdown", (e) => this._onDividerResizeStart(e));
		this._labelResizeHandle.addEventListener("pointerdown", (e) => this._onLabelResizeStart(e));
		this._applyLabelWidth();
		this._resizeObserver.observe(this._scrollArea);
		// Manually scrolling toward the current right edge needs to extend
		// the timeline too, not just playback's own autoscroll — see
		// _ensureTimelineCovers.
		this._layerScroll.addEventListener("scroll", () => {
			if (!this._lastRenderInfo) return;
			const rightEdgeSeconds = this._pxToTime(this._layerScroll.scrollLeft + this._layerScroll.clientWidth, this._lastRenderInfo);
			this._ensureTimelineCovers(rightEdgeSeconds);
		});

		const gridSelect = this.shadowRoot.querySelector(".grid-select");
		GRID_RESOLUTIONS.forEach((r) => {
			const opt = document.createElement("option");
			opt.value = r.label;
			opt.textContent = r.label;
			gridSelect.appendChild(opt);
		});
		const offOpt = document.createElement("option");
		offOpt.value = "off";
		offOpt.textContent = "Off";
		gridSelect.appendChild(offOpt);
		gridSelect.value = this._gridResolution;
		gridSelect.addEventListener("change", () => {
			this._gridResolution = gridSelect.value;
			const node = this._getActiveSectionNode();
			if (node) this._renderSection(node);
		});

		this._colorPicker.addEventListener("change", (e) => {
			e.stopPropagation();
			this._onColorPicked(e.detail.value);
		});
		// A new or another project starts without the colours of the one before.
		xmlStore.addEventListener("project-reset", () => {
			this._colors = {};
			this._loopMemory = {};
		});
		xmlStore.addEventListener("change", () => this._onStoreChange());
		document.addEventListener("keydown", this._onKeyDown);
		playerStore.addEventListener("change", this._onPlayerStoreChange);
		// Click-to-seek's own listener registrations — DISABLED, see the file
		// header comment (per Hans, 2026-10-07: rolled back as "för mycket
		// fix av gammal sladdrig kod", kept here ready to uncomment once
		// waxml.js's own play()-overwrites-setOffset issue is sorted on his
		// end). Un-comment these three (and the matching removeEventListener
		// pair in disconnectedCallback) to turn it back on — nothing else
		// needs to change.
		// playerStore.addEventListener("stop", this._onPlayerStop);
		// playerStore.addEventListener("beforeplay", this._onBeforePlay);
		// this._grid.addEventListener("click", (e) => {
		// 	if (e.target.closest(".ruler")) this._onRulerClick(e);
		// });
		this._onStoreChange();
	}

	disconnectedCallback() {
		this._stopPositionLoop();
		this._stopMeterLoop();
		this._disconnectMeters();
		this._resizeObserver.disconnect();
		document.removeEventListener("keydown", this._onKeyDown);
		playerStore.removeEventListener("change", this._onPlayerStoreChange);
		// playerStore.removeEventListener("stop", this._onPlayerStop);
		// playerStore.removeEventListener("beforeplay", this._onBeforePlay);
	}

	// --- reacting to selection / edits ---

	// Which <Section> we're showing is "sticky": it only changes when the
	// user explicitly selects a *different* Section (from the XML tree, or
	// by picking a new one here). Clicking a Layer/Segment/Option box in
	// this view also updates xmlStore's global selection (so the Inspector
	// follows it), which would otherwise make getSelectedNode() stop being a
	// Section and tear this whole view down out from under the user — so we
	// track our own active section id instead of trusting "is the currently
	// selected node a Section" on every store change.
	//
	// The target Section is resolved via nearestSection (walking up from
	// whatever's actually selected) rather than requiring the Section
	// *itself* to be the literal selection — so selecting straight into a
	// Layer/Segment/Option/Stinger from the XML tree, without first
	// selecting its parent Section, still opens (or switches to) the right
	// Section here. Per Hans (2026-09-07). A selection made *within* this
	// same section (e.g. clicking one of its own boxes) still leaves
	// _lastSectionId untouched, same as before.
	_onStoreChange() {
		if (this._isLocalEdit) return;
		const selected = xmlStore.getSelectedNode();
		const targetSection = selected ? nearestSection(selected) : null;

		if (targetSection && targetSection.id !== this._lastSectionId) {
			if (this._lastSectionId) {
				this._zoomBySectionId.set(this._lastSectionId, { pxPerSecond: this._pxPerSecond, rowHeight: this._rowHeight });
			}
			this._teardownActive();
			this._cursorTime = 0;
			this._maxDecodedEnd = 0;
			this._extendedDuration = 0;
			this._openSegmentIds.clear();
			this._selectedIds.clear();
			this._lastSectionId = targetSection.id;
			this._lastSelfSelectedId = null;
			const savedZoom = this._zoomBySectionId.get(targetSection.id);
			this._pxPerSecond = savedZoom ? savedZoom.pxPerSecond : DEFAULT_PX_PER_SEC;
			this._rowHeight = savedZoom ? savedZoom.rowHeight : DEFAULT_ROW_HEIGHT;
			// Arming the global player's PLAY button to target this Section
			// (and, if already playing, immediately re-trig-ing it — browsing
			// to a different Section mid-playback previews it live without
			// stopping anything else, per Hans) is now handled centrally by
			// player-store.js's own selection listener — see
			// _maybeUpdateTriggerSelectorFromSelection there. Playback itself
			// is entirely global (see player-store.js) — this view only ever
			// *reads* whether it's the current target, in
			// _onPlayerStoreChange, never starts/stops anything itself.
		}

		if (!this._lastSectionId) return;

		const node = ops.findNodeById(xmlStore.root, this._lastSectionId);
		if (!node) {
			// The section we were showing got deleted.
			this._teardownActive();
			this._lastSectionId = null;
			this._grid.hidden = true;
			this._layersDivider.hidden = true;
			this._stingerDivider.hidden = true;
			this._stingerScroll.hidden = true;
			this._labelResizeHandle.hidden = true;
			this._emptyHint.hidden = false;
			return;
		}

		// Keep this view's own box highlighting/deletion-set in sync with a
		// selection made *elsewhere* (the XML tree, the Code panel) —
		// clicking a box *inside* this view (_handleItemClick) pre-announces
		// its own id via _lastSelfSelectedId before calling
		// xmlStore.selectNode, so this only reacts to genuinely external
		// selection changes, never collapsing a ctrl/cmd multi-select the
		// user just built up by clicking boxes here.
		const selectedId = selected ? selected.id : null;
		if (selectedId !== this._lastSelfSelectedId) {
			if (selected && this._isNodeWithinSection(selected, node)) {
				// A multi-select made in the tree (ctrl/shift-click) lives in
				// xmlStore.selectedNodeIds, not just selectedNodeId — collapsing
				// to only the primary id here (as this used to) meant Delete/
				// Backspace (which reads *this* view's own _selectedIds, see
				// _onKeyDown) only ever removed that one element even though
				// every selected row still looked highlighted in the tree. Per
				// Hans (2026-09-09) bug report.
				const externalMulti = [...xmlStore.selectedNodeIds].filter((id) => {
					const n = ops.findNodeById(xmlStore.root, id);
					return n && this._isNodeWithinSection(n, node);
				});
				this._selectedIds = new Set(externalMulti.length ? externalMulti : [selected.id]);
			} else if (this._selectedIds.size) {
				this._selectedIds.clear();
			}
			this._lastSelfSelectedId = selectedId;
		}

		this._renderSection(node);
		this._updateSelectionHighlight();
	}

	// Walks up from `node` to see whether it's `sectionNode` itself or nested
	// somewhere inside it — used to decide whether an externally-made
	// selection (tree/Code panel) is something this view should highlight at
	// all, versus a node that belongs to a completely different part of the
	// document (e.g. a Mixer channel).
	_isNodeWithinSection(node, sectionNode) {
		if (!sectionNode) return false;
		let cur = node;
		while (cur) {
			if (cur.id === sectionNode.id) return true;
			if (!cur.parent) return false;
			cur = ops.findNodeById(xmlStore.root, cur.parent);
		}
		return false;
	}

	// Resets this view's own local playhead/visual state — does NOT touch
	// global playback (see class doc): switching which Section is being
	// *viewed* must never stop what's actually *playing*, per Hans.
	_teardownActive() {
		this._isPlaying = false;
		this._stopPositionLoop();
		this._activeStingerTriggers.forEach((entry) => entry.el?.remove());
		this._activeStingerTriggers.clear();
	}

	// The Section this view is actually showing (see _onStoreChange above) —
	// NOT xmlStore.getSelectedNode(), which is very often some Layer/Segment/
	// Option *inside* it instead (any box click here, or a tree click,
	// updates that same global selection). Transport/zoom code that checked
	// getSelectedNode().tagName === "Section" directly used to silently no-op
	// the moment the user selected anything other than the Section itself —
	// which in normal use is most of the time.
	_getActiveSectionNode() {
		if (!this._lastSectionId || !xmlStore.root) return null;
		return ops.findNodeById(xmlStore.root, this._lastSectionId);
	}

	// A Section's parent is always its <Composition> per the schema — used
	// wherever readSectionInfo/readEffectiveLoopEnd need it for Composition
	// -> Section/Layer attribute inheritance (see section-model.js).
	_getCompositionAncestor(sectionNode) {
		return sectionNode?.parent ? ops.findNodeById(xmlStore.root, sectionNode.parent) : null;
	}

	// --- playback (driven by the global player-store, not owned here) ---

	// Reacts to the shared player's Play/Stop/selector-target state — this
	// view's own playhead only animates while *this* Section is the one
	// actually being targeted, so navigating elsewhere in the player (or
	// switching which Section it targets) correctly stops this view's own
	// visualization without issuing any stop of its own.
	_onPlayerStoreChange() {
		// VU meters (see _connectMeters/_startMeterLoop) run off whether the
		// live graph is loaded at all — same as wa-mixer-view.js's own
		// meters — not whether *this* Section specifically is playing: the
		// graph loads proactively on every structural edit now, independent
		// of the transport, so a meter should read real silence rather than
		// simply not exist while nothing's playing yet.
		if (playerStore.isDocumentLoaded) {
			const node = this._getActiveSectionNode();
			if (node) {
				this._connectMeters(node);
				this._attachMeterElements();
			}
			this._startMeterLoop();
		} else {
			this._stopMeterLoop();
			this._disconnectMeters();
			this.shadowRoot.querySelectorAll(".layer-fader-vu").forEach((el) => {
				el.style.width = "0%";
			});
		}

		const isThisSectionPlaying = playerStore.isPlaying && playerStore.activeSectionId === this._lastSectionId;
		if (isThisSectionPlaying === this._isPlaying) return;

		this._isPlaying = isThisSectionPlaying;
		if (this._isPlaying) {
			// Click-to-seek (_onRulerClick/_seekTo/_onBeforePlay) would seed
			// this from a pending offset instead, once re-enabled — see the
			// file header comment. Disabled for now, so this always starts
			// from the true beginning, same as before that feature existed.
			this._cursorTime = 0;
			this._playStartAudioTime = playerStore.audioContext.currentTime;
			// A fresh play session should page forward from wherever the view
			// happens to be scrolled right now, not from a stale target left
			// over from a previous playback (see _updatePlayheadVisual).
			this._autoScrollTargetLeft = undefined;
			this._startPositionLoop();
		} else {
			this._stopPositionLoop();
			this._updatePlayheadVisual();
			this._activeStingerTriggers.forEach((entry) => entry.el?.remove());
			this._activeStingerTriggers.clear();
		}
	}

	// Fires synchronously from player-store.js's own play()/trigShortcut(),
	// right before the engine actually starts (bridge.trig) — the one place
	// this view can push a pending seek into the engine BEFORE play() runs,
	// rather than after. Per Hans (2026-10-06): calling setOffset() once
	// play() had already started caused a visible glitch (the preview
	// briefly showed bar 1 before jumping) — "det verkar som att PLAY
	// först spelar från början och sedan ändrar setOffset... Du ändrar så
	// att setOffset() körs först och play() sedan." He's making waxml.js's
	// own play() continue from a pre-set offset instead of resetting it
	// (superseding the earlier 250ms-delay workaround this replaced — see
	// git history), so all this needs to do now is call setOffset() early
	// enough. Scoped to whichever Section is actually about to play
	// (playerStore.activeSectionId), not necessarily the one this view
	// currently has open.
	_onBeforePlay() {
		const sectionId = playerStore.activeSectionId;
		if (!sectionId) return;
		const pending = this._pendingOffsetBySectionId.get(sectionId);
		if (!pending) return; // 0 or unset -> nothing pending, let it start from its own true beginning
		const node = ops.findNodeById(xmlStore.root, sectionId);
		if (node) this._applyEngineOffset(node, pending);
	}

	// The single, undocumented-but-verified-live (2026-10-06) music-engine
	// instance this whole document's Sections share — window.iMus.getVariable
	// /getPosition's own internal "defaultInstance" isn't itself exposed, but
	// instances[0] is the same object in every live test run against it
	// (single-Composition documents, which is all this app supports today).
	_liveMusicInstance() {
		const iMus = window.iMus;
		return (iMus && Array.isArray(iMus.instances) && iMus.instances[0]) || null;
	}

	// Finds `node`'s own live Section object by its id/class — waxml.js's own
	// `tags` array (set from the XML id/class, same thing a trig selector
	// matches against) is the only link back to the XML a live Section
	// object carries. Deliberately NOT keyed off instance.currentSection:
	// that's only ever set once *something* has played in this session (see
	// Section.play()'s own delayed `myInstance.currentSection = this`), so
	// it can't be relied on for _onBeforePlay's own case — applying a
	// pending offset to a Section that's never played before, the very
	// first time it's about to.
	_findLiveSectionForNode(node) {
		const instance = this._liveMusicInstance();
		if (!instance || !instance.sections) return null;
		const classes = (node.attributes.class || "").trim().split(/\s+/).filter(Boolean);
		const wanted = node.attributes.id ? [node.attributes.id, ...classes] : classes;
		if (!wanted.length) return null;
		return Object.values(instance.sections).find((s) => (s.tags || []).some((t) => wanted.includes(t))) || null;
	}

	// Section.setOffset(ms) (found by Hans, 2026-10-06) sets
	// myInstance.sectionStart = currentTime - ms/1000, i.e. "pretend
	// playback started this long ago", which is exactly "jump to ms
	// milliseconds into the piece": verified live, the position reading
	// (and the engine's own scheduling) picks it up cleanly and keeps
	// advancing normally afterward. A no-op (not an error) if nothing's
	// actually live yet — same "no graph loaded -> nothing to do" contract
	// as live-property.js's own applyLiveProperty.
	_applyEngineOffset(node, seconds) {
		const section = this._findLiveSectionForNode(node);
		if (section && typeof section.setOffset === "function") section.setOffset(seconds * 1000);
	}

	// Click-to-seek on the ruler — per Hans (2026-10-06). _timeToPx/_pxToTime
	// are relative to the RULER's own left edge (column 2 of .grid's
	// `grid-template-columns: var(--label-width) 1fr`) — column 1 (.corner,
	// width _labelWidth) sits before it, same reason _updatePlayheadVisual
	// has to ADD _labelWidth back on top of _timeToPx's result to place the
	// (".grid"-relative, position:absolute) playhead correctly. This click
	// handler needs the INVERSE: subtract _labelWidth before converting
	// back to seconds, or every click lands off by a constant _labelWidth
	// PIXELS — invisible at a glance since it's always the same pixel
	// amount, but a *time* error that grows the further zoomed OUT you are
	// (fewer seconds per pixel). Bug found live per Hans (2026-10-06): "Den
	// påverkas av H-zoom så jag får en känsla av att det är ett
	// pixel-offset-problem" — exactly this.
	_onRulerClick(e) {
		const node = this._getActiveSectionNode();
		if (!node) return;
		const info = readSectionInfo(node, this._getCompositionAncestor(node));
		const offsetPx = e.clientX - this._layerScroll.getBoundingClientRect().left + this._layerScroll.scrollLeft - this._labelWidth;
		const seconds = Math.max(0, this._pxToTime(offsetPx, info));
		this._seekTo(node, seconds);
	}

	_seekTo(node, seconds) {
		this._pendingOffsetBySectionId.set(node.id, seconds);
		this._cursorTime = seconds;
		this._updatePlayheadVisual();
		this._updatePositionReadout();
		// Moving the pointer always stops whatever's currently scheduled/
		// sounding first — per Hans (2026-10-06): "annars fortsätter den
		// senaste triggen att spela klart sina ljudfiler." A no-op while
		// already stopped (bridge.stopAll() straight to waxml.stop("all"),
		// never touches playerStore.isPlaying/emits "change" — this view's
		// own _isPlaying stays whatever it already was).
		bridge.stopAll();
		// Playing right now (this Section specifically) -> immediately
		// re-trigger so it keeps going, just from the new position —
		// _onBeforePlay (fired from inside trigShortcut, before the engine
		// actually restarts) applies the pending offset just set above.
		// Stopped -> the writes above are the whole story; the next real
		// Play picks the pending value back up the same way. Per Hans: "Om
		// <Section> spelar hoppar uppspelningen dit och fortsätter."
		if (this._isPlaying && this._lastSectionId === node.id) {
			playerStore.trigShortcut(playerStore.triggerSelector, node.id);
		}
	}

	// "Stop pressed while this Section was already stopped" resets its
	// pending position back to bar 1 — per Hans (2026-10-06): "Om
	// Stoppknappen trycks när <Section> inte spelar återställs
	// positionPointer till takt 1." wasPlaying=true means this Stop was a
	// genuine transition instead (a pause, not a reset) — already handled by
	// _onPlayerStoreChange, which runs first (player-store.js's own stop()
	// emits "change" before "stop" — see there).
	_onPlayerStop(e) {
		if (e.detail.wasPlaying) return;
		const sectionId = playerStore.activeSectionId;
		if (!sectionId) return;
		this._pendingOffsetBySectionId.set(sectionId, 0);
		if (sectionId === this._lastSectionId) {
			this._cursorTime = 0;
			this._updatePlayheadVisual();
			this._updatePositionReadout();
		}
	}

	// --- live VU metering (mirrors wa-mixer-view.js's own _connectMeters/
	// _startMeterLoop — see there for the fuller rationale) ---
	//
	// Taps each Layer/Stinger's live [object].bus.output — a real GainNode,
	// per waxml.js's own Bus constructor (voiceGain -> muteGain -> output),
	// so this reads the fully-processed, post-mute signal — purely
	// additively (.connect(analyser) doesn't touch the existing routing).
	// Only elements with an `id` can be found this way (matches by the XML
	// id attribute via the same safe [id='...'] selector used elsewhere).
	// References here are only valid until the next structural edit, which
	// stops playback and invalidates the live graph (see player-store.js).
	_connectMeters(sectionNode) {
		this._disconnectMeters();
		[...getLayers(sectionNode), ...getStingers(sectionNode)]
			.filter((n) => n.attributes.id)
			.forEach((n) => {
				let liveObj;
				try {
					const matches = playerStore.getLiveObjects(`[id='${n.attributes.id}']`);
					liveObj = matches && matches[0];
				} catch {
					liveObj = null;
				}
				if (!liveObj || !liveObj.bus || !liveObj.bus.output) return;
				const analyser = playerStore.audioContext.createAnalyser();
				analyser.fftSize = 1024;
				liveObj.bus.output.connect(analyser);
				this._meterState.set(n.id, {
					analyser,
					dataArray: new Uint8Array(analyser.fftSize),
					vuFillEl: null,
					smoothedT: 0
				});
			});
	}

	_disconnectMeters() {
		this._meterState.forEach((entry) => {
			try {
				entry.analyser.disconnect();
			} catch {}
		});
		this._meterState.clear();
	}

	// Re-links each meter's target DOM element by node id — needed after
	// every render, since _renderSection rebuilds the whole grid from
	// scratch on any xmlStore change, which would otherwise leave
	// _meterState pointing at detached elements.
	_attachMeterElements() {
		if (this._meterState.size === 0) return;
		this._meterState.forEach((entry, nodeId) => {
			const fader = this.shadowRoot.querySelector(`.layer-fader[data-node-id="${CSS.escape(nodeId)}"]`);
			entry.vuFillEl = fader ? fader.querySelector(".layer-fader-vu") : null;
		});
	}

	_startMeterLoop() {
		this._stopMeterLoop();
		const step = () => {
			if (!playerStore.isDocumentLoaded) return;
			this._meterState.forEach((entry) => {
				if (!entry.vuFillEl) return;
				entry.analyser.getByteTimeDomainData(entry.dataArray);
				let peak = 0;
				for (let i = 0; i < entry.dataArray.length; i++) {
					const v = Math.abs(entry.dataArray[i] - 128) / 128;
					if (v > peak) peak = v;
				}
				const db = peak > 0 ? 20 * Math.log10(peak) : VU_MIN_DB;
				const targetT = Math.max(0, Math.min(1, (db - VU_MIN_DB) / (VU_MAX_DB - VU_MIN_DB)));
				// Quick attack, slow release — jumps up instantly, decays gradually.
				entry.smoothedT = targetT > entry.smoothedT ? targetT : entry.smoothedT * VU_RELEASE + targetT * (1 - VU_RELEASE);
				entry.vuFillEl.style.width = `${entry.smoothedT * 100}%`;
			});
			this._meterRafId = requestAnimationFrame(step);
		};
		this._meterRafId = requestAnimationFrame(step);
	}

	_stopMeterLoop() {
		if (this._meterRafId) cancelAnimationFrame(this._meterRafId);
		this._meterRafId = null;
	}

	_readEnginePosition() {
		const iMus = window.iMus;
		if (iMus && typeof iMus.getPosition === "function") {
			const pos = iMus.getPosition();
			if (pos && Number.isFinite(pos.time)) return pos.time;
		}
		return null;
	}

	_handleZoom(kind) {
		if (kind === "h-in") this._pxPerSecond = Math.min(MAX_PX_PER_SEC, this._pxPerSecond * 1.4);
		else if (kind === "h-out") this._pxPerSecond = Math.max(MIN_PX_PER_SEC, this._pxPerSecond / 1.4);
		else if (kind === "v-in") this._rowHeight = Math.min(MAX_ROW_HEIGHT, this._rowHeight * 1.25);
		else if (kind === "v-out") this._rowHeight = Math.max(MIN_ROW_HEIGHT, this._rowHeight / 1.25);

		const node = this._getActiveSectionNode();
		if (node) this._renderSection(node);
	}

	// A pinch gesture is one continuous scalar, unlike the H/V buttons'
	// discrete per-axis steps — scales smoothly (proportional to the actual
	// gesture magnitude) rather than reusing _handleZoom's fixed
	// 1.4x-per-click step, which would feel jumpy applied on every wheel
	// tick of a gesture that can fire dozens of them. stopPropagation() (see
	// connectedCallback) keeps wa-panel.js's own generic CSS-transform zoom
	// fallback from also firing for this same gesture.
	//
	// The two axes scale independently, each by its own component of the
	// gesture — a mostly-horizontal pinch zooms time (pxPerSecond), a
	// mostly-vertical one zooms row height, a diagonal one scales both —
	// per Hans (2026-09-04): "olika på H- och V-axeln beroende på hur man
	// pinchar". A genuine trackpad pinch, though, synthesizes as ctrl+wheel
	// with only deltaY ever populated (a pinch isn't a directional X/Y
	// gesture the way a two-finger swipe is, so deltaX stays ~0 regardless
	// of pinch direction) — meaning horizontal zoom was effectively
	// unreachable via the most common "pinch to zoom" gesture, only
	// vertical ever responded (Hans, 2026-09-08: "nu funkar bara
	// vertikal"). _onWheelZoom's rawDeltaX falls back to deltaY whenever
	// deltaX is negligible so a pinch can still reach pxPerSecond at all —
	// but since that means a real pinch's *single* scalar was driving both
	// axes by roughly the same factor every time, H and V always moved
	// together (Hans, 2026-09-15: "de sitter ihop"). With no gesture-shape
	// signal left to separate "meant H" from "meant V" for a real pinch,
	// _pinchAxisAt below routes by *where* the pinch happens instead (his
	// own choice among the options offered): over the sticky label column
	// zooms row height only, over the ruler zooms pxPerSecond only,
	// anywhere else in the main grid zooms both together same as before. A
	// genuine horizontal-only gesture (real deltaX, e.g. a dedicated
	// horizontal scroll wheel) still zooms just that axis wherever axis
	// routing allows H at all. The H/V buttons remain the fully
	// independent, mouse-friendly way to zoom either axis alone regardless
	// of cursor position.
	//
	// Horizontal zoom also keeps whatever time position is currently under
	// the cursor visually fixed — captured (in the *old* pxPerSecond) before
	// resizing, then re-applied as the new scrollLeft (in the *new*
	// pxPerSecond) after _renderSection has rebuilt everything at the new
	// scale — otherwise the content under the pointer drifts away as you
	// zoom, per Hans (2026-09-04).
	// Cursor-position-based pinch-zoom axis routing — see _onWheelZoom's own
	// comment for why this exists at all. "v": over the sticky label column
	// (any row's own name/controls, or the empty corner above it — checked
	// by x position alone, since that column has no single element
	// covering every row's gaps/dividers too). "h": over the ruler (the
	// time-axis header row, one single element covering its own full
	// width). "both": anywhere else in the main grid.
	_pinchAxisAt(e) {
		const scrollRect = this._scrollArea.getBoundingClientRect();
		if (e.clientX - scrollRect.left < this._labelWidth) return "v";
		if (e.composedPath().some((node) => node.classList?.contains("ruler"))) return "h";
		return "both";
	}

	_onWheelZoom(e) {
		if (!e.ctrlKey) return;
		e.preventDefault();
		e.stopPropagation();

		const node = this._getActiveSectionNode();
		if (!node) return;
		const info = readSectionInfo(node, this._getCompositionAncestor(node));

		let cursorTimeSeconds = null;
		let cursorOffsetPx = null;
		if (this._layerScroll) {
			cursorOffsetPx = e.clientX - this._layerScroll.getBoundingClientRect().left;
			cursorTimeSeconds = this._pxToTime(this._layerScroll.scrollLeft + cursorOffsetPx, info);
		}

		// Negative delta = pinch out/zoom in, matching native browser
		// page-zoom's own convention for this synthesized gesture. See the
		// class-level comment above for why rawDeltaX falls back to deltaY.
		const axis = this._pinchAxisAt(e);
		if (axis !== "v") {
			const rawDeltaX = Math.abs(e.deltaX) > 0.01 ? e.deltaX : e.deltaY;
			const factorX = Math.exp(-rawDeltaX * 0.01);
			this._pxPerSecond = Math.min(MAX_PX_PER_SEC, Math.max(MIN_PX_PER_SEC, this._pxPerSecond * factorX));
		}
		if (axis !== "h") {
			const factorY = Math.exp(-e.deltaY * 0.01);
			this._rowHeight = Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, this._rowHeight * factorY));
		}

		this._renderSection(node);

		if (cursorTimeSeconds !== null) {
			this._layerScroll.scrollLeft = Math.max(0, this._timeToPx(cursorTimeSeconds, info) - cursorOffsetPx);
		}
	}

	// --- playhead animation ---

	_startPositionLoop() {
		this._stopPositionLoop();
		const step = () => {
			if (!this._isPlaying) return;
			// window.iMus.getPosition().time is already relative to this
			// section's musical start (0s) — fall back to our own wall-clock
			// tracking only if the engine function is ever unavailable.
			const enginePos = this._readEnginePosition();
			if (enginePos !== null) {
				this._cursorTime = Math.max(0, enginePos);
			} else {
				this._cursorTime = bridge.audioContext.currentTime - this._playStartAudioTime;
			}
			this._updatePlayheadVisual();
			this._updatePositionReadout();
			this._updateStingerPointers();
			this._rafId = requestAnimationFrame(step);
		};
		this._rafId = requestAnimationFrame(step);
	}

	_stopPositionLoop() {
		if (this._rafId) cancelAnimationFrame(this._rafId);
		this._rafId = null;
	}

	_updatePlayheadVisual() {
		const node = this._getActiveSectionNode();
		if (!node) return;
		const info = readSectionInfo(node, this._getCompositionAncestor(node));

		if (this._isPlaying && this._layerScroll) {
			// Keeps the rendered timeline ahead of the playhead — one
			// viewport of lookahead — so a long or looping Layer never runs
			// into blank space during playback (see _ensureTimelineCovers).
			this._ensureTimelineCovers(this._cursorTime + this._layerScroll.clientWidth / this._pxPerSecond);
		}

		const cursorPx = this._timeToPx(this._cursorTime, info);
		if (this._playheadEl) {
			this._playheadEl.style.left = `${this._labelWidth + cursorPx}px`;
		}
		// .scroll-area only scrolls vertically now (Stinger rows get their
		// own independent horizontal scroll below it, see .layer-scroll/
		// .stinger-scroll in the template) — the Layer area's own horizontal
		// scroll, which the playhead should follow during playback, lives on
		// .layer-scroll instead. Once the playhead reaches the right edge of
		// what's currently visible, the view smoothly pages forward so the
		// playhead lands back at the far left — per Hans (2026-09-02), no
		// abrupt jump. _autoScrollTargetLeft (not the live scrollLeft, which
		// is still mid-animation while a smooth scroll is in flight) is what
		// this compares against, so an in-progress scroll isn't retriggered
		// every frame.
		if (this._isPlaying && this._layerScroll) {
			const viewportWidth = this._layerScroll.clientWidth;
			if (this._autoScrollTargetLeft === undefined) this._autoScrollTargetLeft = this._layerScroll.scrollLeft;
			if (cursorPx >= this._autoScrollTargetLeft + viewportWidth || cursorPx < this._autoScrollTargetLeft) {
				this._autoScrollTargetLeft = Math.max(0, cursorPx);
				this._layerScroll.scrollTo({ left: this._autoScrollTargetLeft, behavior: "smooth" });
			}
		}
	}

	// Extends the rendered timeline (see _renderSection's totalDuration) and
	// re-renders if `seconds` would fall outside what's currently drawn —
	// called while scrolling (see the .layer-scroll "scroll" listener in
	// connectedCallback) and during playback's autoscroll (_updatePlayheadVisual),
	// so a long or looping Layer keeps drawing further out instead of running
	// into blank space, per Hans (2026-09-02) — it used to stop dead at a
	// fixed 16 bars. Extends with a full viewport of extra headroom (not just
	// up to `seconds`) so this doesn't have to re-render on every single
	// scroll/frame tick near the edge.
	_ensureTimelineCovers(seconds) {
		if (this._lastTotalDuration !== undefined && seconds <= this._lastTotalDuration) return;
		const node = this._getActiveSectionNode();
		if (!node) return;
		const viewportSeconds = (this._layerScroll?.clientWidth || 0) / this._pxPerSecond;
		this._extendedDuration = Math.max(seconds + viewportSeconds, (this._lastTotalDuration || 0) * 1.5);
		this._renderSection(node);
	}

	_updatePositionReadout() {
		const node = this._getActiveSectionNode();
		if (!node) return;
		const info = readSectionInfo(node, this._getCompositionAncestor(node));
		const bar = Math.floor(this._cursorTime / info.barDuration) + 1;
		const beatInBar = Math.floor((this._cursorTime % info.barDuration) / info.beatDuration) + 1;
		const frac = Math.floor((this._cursorTime % info.beatDuration) / info.beatDuration * 100);
		this._positionEl.textContent = `${bar}.${beatInBar}.${String(frac).padStart(2, "0")}`;
	}

	// --- Stinger triggering & live position pointer ---

	// A round play button centered on a Stinger's own content triggers it
	// live — per Hans (2026-09-09), replacing the old double-click gesture.
	// Goes through playerStore.trigShortcut (same waxml.trig(selector) path,
	// and the same .class-else-#id priority, as every other trig source
	// now) rather than bridge.trigNode's own [id='...'] selector, so this
	// trig is also reflected in the player bar's own selector field.
	//
	// The live position-pointer bookkeeping below only makes sense while
	// *this* Section is actually playing (there's no "current position" to
	// compute against otherwise) — the trig itself always fires regardless.
	//
	// waxml.js starts a triggered Stinger's own audio mid-sample — its
	// internal position pointer picks up at (elapsed Section time) mod (its
	// quantize duration), not from its own beginning — confirmed with Hans.
	// The pointer this animates mirrors that: it starts at the Stinger's own
	// resolved position (basePos, i.e. where its waveform is actually drawn)
	// plus that same remainder, then advances in real time from there.
	_triggerStinger(stinger, info) {
		const stingerNow = ops.findNodeById(xmlStore.root, stinger.id);
		if (!stingerNow) return;

		// Always by id, never firstSelector's usual class-first convention —
		// per Hans (2026-09-15): unlike a <Section>, a <Stinger>'s own PLAY
		// button should trig it by id specifically, even when it also has a
		// class (e.g. one shared by a whole group of Stingers for some
		// other purpose — triggering *this one* shouldn't accidentally
		// address that whole group instead).
		playerStore.trigShortcut(`#${stingerNow.attributes.id}`);

		if (!this._isPlaying) return;

		const quantizeDurationSeconds = parseDivision(stingerNow.attributes.syncTo, info);
		const startOffsetSeconds = quantizeDurationSeconds > 0 ? this._cursorTime % quantizeDurationSeconds : 0;

		this._activeStingerTriggers.set(stinger.id, {
			triggerAudioTime: bridge.audioContext.currentTime,
			startOffsetSeconds,
			durationSeconds: this._estimateStingerDuration(stingerNow, info),
			el: null
		});

		const node = this._getActiveSectionNode();
		if (node) this._renderSection(node);
	}

	// Builds the round play button itself — see the .stinger-play-btn CSS
	// comment for why it's a child of `content` (the Stinger's own box or
	// bare-waveform canvas) rather than the lane.
	_buildStingerPlayButton(stinger, info) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "stinger-play-btn";
		const size = Math.max(18, Math.min(this._rowHeight * 0.5, 32));
		btn.style.width = `${size}px`;
		btn.style.height = `${size}px`;
		btn.title = "Play this Stinger";
		btn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>`;
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			this._triggerStinger(stinger, info);
		});
		return btn;
	}

	// Best-effort playback-duration estimate for a triggered Stinger, used
	// only to know when to stop animating its pointer — waxml.js doesn't
	// expose "how long will this actually play" from the outside. Uses
	// whatever's already decoded/cached for its own waveform (the first
	// Option's, for a with-Options Stinger, since which one the engine
	// actually picks isn't predictable from the XML alone), falling back to
	// its own syncTo duration (or a bar) if nothing's decoded yet.
	_estimateStingerDuration(stinger, info) {
		const options = getOptions(stinger);
		const srcAttr = options.length > 0 ? findSrcAttribute(xmlStore.schema, options[0]) : findSrcAttribute(xmlStore.schema, stinger);
		const resolvedUrl = srcAttr ? resolvePlayableUrl(srcAttr.value) : null;
		const buffer = resolvedUrl ? this._resolvedBuffers.get(resolvedUrl) : null;
		if (buffer) return buffer.duration;
		const quantizeDurationSeconds = parseDivision(stinger.attributes.syncTo, info);
		return quantizeDurationSeconds > 0 ? quantizeDurationSeconds : info.barDuration;
	}

	// Called every animation frame while playing (see _startPositionLoop) —
	// advances each actively-triggered Stinger's own pointer, removing it
	// once its estimated duration has elapsed. Only repositions an existing
	// element (built by _buildStingerLane, which owns creating/attaching it,
	// same split as the main playhead's own _playheadEl/_updatePlayheadVisual).
	_updateStingerPointers() {
		if (this._activeStingerTriggers.size === 0) return;
		const node = this._getActiveSectionNode();
		if (!node) return;
		const info = readSectionInfo(node, this._getCompositionAncestor(node));
		const nowAudioTime = bridge.audioContext.currentTime;

		for (const [stingerId, entry] of this._activeStingerTriggers) {
			const elapsedSinceTrigger = nowAudioTime - entry.triggerAudioTime;
			if (elapsedSinceTrigger >= entry.durationSeconds) {
				entry.el?.remove();
				this._activeStingerTriggers.delete(stingerId);
				continue;
			}
			const stinger = ops.findNodeById(xmlStore.root, stingerId);
			if (!stinger) {
				entry.el?.remove();
				this._activeStingerTriggers.delete(stingerId);
				continue;
			}
			if (!entry.el) continue; // its lane isn't currently rendered
			const basePos = readStingerSyncToPosition(stinger, info) + readStingerOffset(stinger, info);
			// startOffsetSeconds is measured against the Section's own
			// cursorTime, whose zero point is bar 1 — but the quantize grid
			// this Stinger triggers within is anchored one bar earlier, at
			// bar 0 (see _updateStingerQuantizeGuides's own bar0Seconds), so
			// the pointer needs that same one-bar shift to actually start
			// from bar 0 relative to the anchor instead of bar 1, per Hans
			// (2026-09-04).
			const pointerAbsSeconds = basePos - info.barDuration + entry.startOffsetSeconds + elapsedSinceTrigger;
			entry.el.style.left = `${this._timeToPx(pointerAbsSeconds, info)}px`;
		}
	}

	// --- selection & deletion ---

	// reveal: true (double-click only, see the Layer-label/Segment-box
	// dblclick handlers below) additionally expands/scrolls this node into
	// view in the XML tree — a plain click never does, per Hans
	// (2026-09-08): selecting/dropping in this preview must not jump the
	// tree's own scroll/collapse state out from under the user.
	_handleItemClick(id, e, { reveal = false } = {}) {
		if (e.metaKey || e.ctrlKey) {
			if (this._selectedIds.has(id)) this._selectedIds.delete(id);
			else this._selectedIds.add(id);
		} else {
			this._selectedIds = new Set([id]);
		}
		// Set before selectNode: xmlStore.selectNode dispatches its "change"
		// event synchronously, so _onStoreChange's external-selection sync
		// runs before this call returns — pre-announcing the id here is what
		// tells it "this change came from me, don't resync/collapse it".
		this._lastSelfSelectedId = id;
		xmlStore.selectNode(id, { reveal });
		this._updateSelectionHighlight();
	}

	_updateSelectionHighlight() {
		this.shadowRoot.querySelectorAll("[data-node-id]").forEach((el) => {
			el.classList.toggle("selected", this._selectedIds.has(el.dataset.nodeId));
		});
		this._syncColorPicker();
	}

	// --- colours ---

	// What is saved (workstation-state.json, "sectionColors") and read back.
	getColors() {
		return { ...this._colors };
	}

	applyColors(colors) {
		this._colors = {};
		if (colors && typeof colors === "object") {
			Object.entries(colors).forEach(([id, value]) => {
				if (typeof id === "string" && isHexColor(value)) this._colors[id] = value;
			});
		}
		const node = this._getActiveSectionNode();
		if (node) this._renderSection(node);
	}

	_announceColors() {
		this.dispatchEvent(new CustomEvent("colors-change", { bubbles: true, composed: true }));
	}

	// The colour this element got for itself, if any.
	_ownColor(node) {
		const value = node?.attributes?.id ? this._colors[node.attributes.id] : null;
		return isHexColor(value) ? value : null;
	}

	// A track's (<Layer>'s or <Stinger>'s) colour: the one it has, otherwise a random one that none of
	// the other tracks in the same list has (kept, so it stays the same from now on).
	_trackColor(node, siblings) {
		const own = this._ownColor(node);
		if (own) return own;
		const id = node.attributes?.id;
		if (!id) return FALLBACK_COLOR; // nothing to save it under
		const color = pickColor(siblings.map((sibling) => this._ownColor(sibling)));
		this._colors[id] = color;
		this._colorsDirty = true;
		return color;
	}

	// The colour that `nodeId` shows: its own, else its parent's, up to the track.
	_resolvedColor(nodeId) {
		const path = [];
		const walk = (n) => {
			if (n.id === nodeId) {
				path.push(n);
				return true;
			}
			if (n.children.some((c) => walk(c))) {
				path.push(n);
				return true;
			}
			return false;
		};
		if (xmlStore.root) walk(xmlStore.root);
		const found = path.find((n) => this._ownColor(n));
		return found ? this._ownColor(found) : FALLBACK_COLOR;
	}

	_colorableSelection() {
		return [...this._selectedIds].map((id) => ops.findNodeById(xmlStore.root, id)).filter((n) => n && COLORABLE_TAGS.has(n.tagName) && n.attributes.id);
	}

	_syncColorPicker() {
		const nodes = this._colorableSelection();
		this._colorPicker.toggleAttribute("disabled", nodes.length === 0);
		if (nodes.length) this._colorPicker.value = this._resolvedColor(nodes[0].id);
	}

	// The picker sets the colour of everything selected here. A track's colour is the one its
	// Segments and Options show, unless one of them was given a colour of its own.
	_onColorPicked(value) {
		if (!isHexColor(value)) return;
		const nodes = this._colorableSelection();
		if (!nodes.length) return;
		nodes.forEach((node) => {
			this._colors[node.attributes.id] = value;
		});
		this._colorsDirty = true;
		// Dragging in the browser's own colour input fires continuously: one redraw per frame.
		if (this._colorRenderPending) return;
		this._colorRenderPending = true;
		requestAnimationFrame(() => {
			this._colorRenderPending = false;
			const node = this._getActiveSectionNode();
			if (node) this._renderSection(node);
		});
	}

	// A line at every bar and beat in a lane (see .layer-lane).
	_decorateLane(lane, info) {
		const barPx = Math.max(4, info.barDuration * this._pxPerSecond);
		const beatPx = info.beatDuration * this._pxPerSecond;
		lane.style.setProperty("--bar-px", `${barPx}px`);
		lane.style.setProperty("--beat-px", `${beatPx > 14 ? beatPx : barPx}px`);
		lane.style.setProperty("--bar-x", `${this._timeToPx(0, info)}px`);
	}

	// The CSS variables of a box (see .timed-box) from its colour.
	_applyBoxColors(el, color, selected) {
		const c = regionStyle(color, selected);
		el.style.setProperty("--box-fill", c.fill);
		el.style.setProperty("--box-head", c.head);
		el.style.setProperty("--box-border", c.border);
		el.style.setProperty("--box-fg", c.fg);
		return c;
	}

	_onKeyDown(e) {
		if (e.key !== "Delete" && e.key !== "Backspace") return;
		if (this._selectedIds.size === 0) return;
		if (this._isTextEditingFocused()) return;

		e.preventDefault();
		const ids = [...this._selectedIds];
		this._selectedIds.clear();
		ids.forEach((id) => xmlStore.removeNode(id));
	}

	// document.activeElement doesn't pierce shadow DOM — an input focused
	// inside another component's shadow root (e.g. the node inspector) would
	// otherwise report as that component's host tag, not "INPUT", and Delete/
	// Backspace meant for that field would get hijacked here instead.
	_isTextEditingFocused() {
		let el = document.activeElement;
		while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
		if (!el) return false;
		return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
	}

	// --- layout / rendering ---

	_renderSection(node) {
		this._renderToken += 1;
		const token = this._renderToken;

		this._emptyHint.hidden = true;
		this._grid.hidden = false;
		this._layersDivider.hidden = false;
		this._stingerDivider.hidden = false;
		this._stingerScroll.hidden = false;
		this._labelResizeHandle.hidden = false;

		// loopEnd inherits Composition -> Section -> Layer (see
		// readEffectiveLoopEnd), and tempo/timeSign inherit Composition ->
		// Section (see readSectionInfo) — need the Composition ancestor on
		// hand for both.
		const compositionNode = this._getCompositionAncestor(node);
		const info = readSectionInfo(node, compositionNode);
		this._renderTransportInfo(node, info);

		const layers = getLayers(node);
		// Never draws less than one viewport's worth (so zooming out doesn't
		// run into blank space) or less than whatever _ensureTimelineCovers
		// already extended to (scrolling/playback autoscroll past the edge,
		// see there) — a looping Layer needs to keep tiling out that far too,
		// per Hans (2026-09-02): it used to stop dead at a fixed 16 bars.
		const viewportSeconds = (this._layerScroll?.clientWidth || 0) / this._pxPerSecond;
		const totalDuration = Math.max(
			minimumTotalDuration(info),
			this._estimateMaxEnd(layers, node, compositionNode, info),
			viewportSeconds + info.barDuration * PRE_ROLL_BARS,
			this._extendedDuration || 0
		);
		this._lastTotalDuration = totalDuration;
		this._lastRenderInfo = info;
		const totalWidth = this._timeToPx(totalDuration, info);
		const rowsPerLayer = layers.map((layer) => this._rowsNeededForLayer(layer));

		this._grid.innerHTML = "";
		const corner = document.createElement("div");
		corner.className = "corner";
		corner.style.height = `${RULER_HEIGHT}px`;
		this._grid.appendChild(corner);
		this._grid.appendChild(this._buildRuler(info, totalWidth, totalDuration));

		const firstFiller = this._buildDropZoneFiller();
		this._grid.appendChild(firstFiller);
		this._grid.appendChild(this._buildDropZone(node, layers, 0, info, totalWidth, firstFiller, compositionNode));

		layers.forEach((layer, idx) => {
			this._grid.appendChild(this._buildLayerLabel(layer, rowsPerLayer[idx], layers));
			this._grid.appendChild(this._buildLayerLane(layer, node, compositionNode, info, totalWidth, totalDuration, token, rowsPerLayer[idx], layers));
			const filler = this._buildDropZoneFiller();
			this._grid.appendChild(filler);
			this._grid.appendChild(this._buildDropZone(node, layers, idx + 1, info, totalWidth, filler, compositionNode));
		});

		const totalRowsHeight = rowsPerLayer.reduce((sum, n) => sum + n * this._rowHeight, 0);
		const dropZoneCount = layers.length + 1;
		// With no Layers at all, the section's only dropzone is a full-height
		// placeholder row (see _buildDropZone's isOnlyRow), not the usual
		// thin DROPZONE_HEIGHT sliver — the playhead needs to span that too,
		// or it ends up just a few pixels tall, per Hans.
		const emptyRowExtraHeight = layers.length === 0 ? this._rowHeight - DROPZONE_HEIGHT : 0;
		const layersNaturalHeight = RULER_HEIGHT + totalRowsHeight + dropZoneCount * DROPZONE_HEIGHT + emptyRowExtraHeight;
		const playhead = document.createElement("div");
		playhead.className = "playhead";
		playhead.style.height = `${layersNaturalHeight}px`;
		this._grid.appendChild(playhead);
		this._playheadEl = playhead;

		const stingersNaturalHeight = this._renderStingers(node, info, totalWidth, totalDuration, token);
		this._applyLayerStingerSplit(layersNaturalHeight, stingersNaturalHeight);

		this._updatePlayheadVisual();
		this._updatePositionReadout();
		this._updateSelectionHighlight();
		// This render just rebuilt the whole grid from scratch. Re-taps every
		// Layer/Stinger's live meter (cheap — this only runs on an actual
		// edit/selection, never per animation frame) rather than just
		// re-linking the existing ones, since a render can mean a genuinely
		// *different* Section is now showing (its own Layers need their own
		// fresh analyser taps, not the previous Section's leftover ones) —
		// _onPlayerStoreChange's own _connectMeters call only fires when the
		// *player's* state changes, which switching Sections while already
		// playing/loaded doesn't.
		if (playerStore.isDocumentLoaded) this._connectMeters(node);
		this._attachMeterElements();
		if (this._colorsDirty) {
			this._colorsDirty = false;
			queueMicrotask(() => this._announceColors());
		}
	}

	// The Stinger area below the Layers: same bar/beat ruler (so the two
	// line up when scrolled to the same place) but its own independent
	// horizontal scroll (.stinger-scroll, see the CSS comment on it) — a
	// Stinger isn't part of the Section's own linear timeline the way a
	// Layer's content is; it can trigger at any moment, so its row has no
	// business being dragged sideways by the Layer area's playhead-follow
	// auto-scroll during playback.
	//
	// Always renders (even with zero Stingers) so the Section Preview
	// reserves vertical space for this area the same way the Layer area
	// always does — a trailing empty-state row (mirrors _buildDropZone's
	// "isLast" ghost hint) doubles as a drop target that creates the
	// Section's first Stinger, per Hans.
	_renderStingers(sectionNode, info, totalWidth, totalDuration, token) {
		const stingers = getStingers(sectionNode);

		this._stingerGrid.innerHTML = "";
		const corner = document.createElement("div");
		corner.className = "corner";
		corner.style.height = `${RULER_HEIGHT}px`;
		this._stingerGrid.appendChild(corner);
		this._stingerGrid.appendChild(this._buildRuler(info, totalWidth, totalDuration));

		stingers.forEach((stinger) => {
			this._stingerGrid.appendChild(this._buildStingerLabel(stinger, stingers));
			this._stingerGrid.appendChild(this._buildStingerLane(stinger, info, totalWidth, token, stingers));
		});

		const isOnlyRow = stingers.length === 0;
		const emptyLabel = this._buildDropZoneFiller();
		emptyLabel.textContent = "Stinger";
		if (isOnlyRow) emptyLabel.classList.add("preview-layer");
		this._stingerGrid.appendChild(emptyLabel);
		this._stingerGrid.appendChild(this._buildStingerEmptyDropzone(sectionNode, info, totalWidth, isOnlyRow));

		// Natural (unconstrained) content height — see _applyLayerStingerSplit,
		// which decides whether this area actually gets this much room.
		return RULER_HEIGHT + stingers.length * this._rowHeight + (isOnlyRow ? this._rowHeight : DROPZONE_HEIGHT);
	}

	// Vertical space split between the Layer and Stinger areas, per Hans
	// (2026-09-02):
	// - Starts at 80/20 (Layers/Stingers), user-adjustable by dragging
	//   .stinger-divider (see _onDividerResizeStart) — _layerStingerRatio is
	//   Layers' own share, Stingers gets the rest.
	// - Layers never shrinks below one row's worth of height (reserved even
	//   with zero Layers); Stingers never shrinks below one ruler's worth.
	// - If Layers' own content needs more than its current share, the whole
	//   Layer area grows instead (taller than the split gave it) — the outer
	//   .scroll-area's normal vertical scroll takes over from there; Stingers
	//   keeps whatever height it already had.
	// - Either area scrolls internally (see the .layer-scroll/.stinger-scroll
	//   overflow-y:auto) if squeezed below its own natural content height.
	_applyLayerStingerSplit(layersNaturalHeight, stingersNaturalHeight) {
		// Cached so a divider drag (see _onDividerResizeMove) can re-apply the
		// split immediately without waiting for a full _renderSection.
		this._lastLayersNaturalHeight = layersNaturalHeight;
		this._lastStingersNaturalHeight = stingersNaturalHeight;

		const dividerHeight = (this._layersDivider?.offsetHeight || 0) + (this._stingerDivider?.offsetHeight || 0);
		const available = Math.max(0, this._scrollArea.clientHeight - dividerHeight);
		const layersMin = RULER_HEIGHT + this._rowHeight;
		const stingersMin = RULER_HEIGHT;

		let stingersHeight = Math.max(stingersMin, available * (1 - this._layerStingerRatio));
		let layersHeight = Math.max(layersMin, available - stingersHeight);
		if (layersNaturalHeight > layersHeight) layersHeight = layersNaturalHeight;
		stingersHeight = Math.max(stingersMin, available - layersHeight);

		this._layerScroll.style.height = `${layersHeight}px`;
		this._stingerScroll.style.height = `${stingersHeight}px`;
	}

	_onDividerResizeStart(e) {
		e.preventDefault();
		try {
			this._stingerDivider.setPointerCapture(e.pointerId);
		} catch {}
		this._dividerStartY = e.clientY;
		this._dividerStartRatio = this._layerStingerRatio;
		window.addEventListener("pointermove", this._onDividerResizeMove);
		window.addEventListener("pointerup", this._onDividerResizeEnd);
	}

	_onDividerResizeMove(e) {
		const dividerHeight = (this._layersDivider?.offsetHeight || 0) + (this._stingerDivider?.offsetHeight || 0);
		const available = Math.max(1, this._scrollArea.clientHeight - dividerHeight);
		const deltaRatio = (e.clientY - this._dividerStartY) / available;
		this._layerStingerRatio = Math.min(0.9, Math.max(0.1, this._dividerStartRatio + deltaRatio));
		this._applyLayerStingerSplit(this._lastLayersNaturalHeight, this._lastStingersNaturalHeight);
	}

	_onDividerResizeEnd() {
		window.removeEventListener("pointermove", this._onDividerResizeMove);
		window.removeEventListener("pointerup", this._onDividerResizeEnd);
		// composed: this element lives inside wa-preview's shadow root, so
		// workstation-state.js (outside it) needs composed to hear this.
		this.dispatchEvent(new CustomEvent("split-change", { bubbles: true, composed: true }));
	}

	// Read by workstation-state.js when saving; setSplitRatio is its
	// counterpart when loading a project.
	getSplitRatio() {
		return this._layerStingerRatio;
	}

	setSplitRatio(ratio) {
		if (typeof ratio !== "number" || !Number.isFinite(ratio)) return;
		this._layerStingerRatio = Math.min(0.9, Math.max(0.1, ratio));
		// Re-apply immediately if a Section has already rendered at least
		// once (so the natural heights below are known); otherwise the new
		// ratio is simply picked up the first time one does.
		if (this._lastLayersNaturalHeight !== undefined) {
			this._applyLayerStingerSplit(this._lastLayersNaturalHeight, this._lastStingersNaturalHeight);
		}
	}

	// Same shape as the Layer/Stinger divider just above — a normal
	// draggable divider between the label+volume+M/S+output column and the
	// graphical arrange area, per Hans (2026-09-09).
	_onLabelResizeStart(e) {
		e.preventDefault();
		try {
			this._labelResizeHandle.setPointerCapture(e.pointerId);
		} catch {}
		this._labelResizeStartX = e.clientX;
		this._labelResizeStartWidth = this._labelWidth;
		window.addEventListener("pointermove", this._onLabelResizeMove);
		window.addEventListener("pointerup", this._onLabelResizeEnd);
	}

	_onLabelResizeMove(e) {
		const delta = e.clientX - this._labelResizeStartX;
		this._labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, this._labelResizeStartWidth + delta));
		this._applyLabelWidth();
	}

	_onLabelResizeEnd() {
		window.removeEventListener("pointermove", this._onLabelResizeMove);
		window.removeEventListener("pointerup", this._onLabelResizeEnd);
		// composed: this element lives inside wa-preview's shadow root, so
		// workstation-state.js (outside it) needs composed to hear this. Per
		// Hans (2026-09-16): the label column's width wasn't persisted at all
		// before — every reload reset it back to DEFAULT_LABEL_WIDTH.
		this.dispatchEvent(new CustomEvent("label-width-change", { bubbles: true, composed: true }));
	}

	// Read by workstation-state.js when saving; setLabelWidth is its
	// counterpart when loading a project.
	getLabelWidth() {
		return this._labelWidth;
	}

	setLabelWidth(width) {
		if (typeof width !== "number" || !Number.isFinite(width)) return;
		this._labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, width));
		this._applyLabelWidth();
	}

	// Pushes this._labelWidth out to everything that depends on it: the
	// --label-width custom property (inherited by both .grid's own
	// grid-template-columns, Layer and Stinger alike — no need to set it on
	// each separately), the resize handle's own position, and the playhead's
	// left offset (see _updatePlayheadVisual). Deliberately does NOT
	// rebuild the label/controls DOM itself — CSS alone reflows the
	// existing elements; a full _renderSection would be needlessly
	// expensive on every drag tick and would fight the fader/mute/solo
	// buttons' own live pointer-capture drags if one happened to be in
	// progress at the same time.
	_applyLabelWidth() {
		this.style.setProperty("--label-width", `${this._labelWidth}px`);
		if (this._labelResizeHandle) this._labelResizeHandle.style.left = `${this._labelWidth}px`;
		this._updatePlayheadVisual();
	}

	// Trailing drop target for the Stinger area, always present — a file or
	// dragged Option dropped here creates a brand-new <Stinger> (no quantize,
	// same as adding one via the "+" button) and puts the content directly
	// on it. Same idea as _buildDropZone's "isLast" Layer zone, simplified
	// since Stinger rows aren't ordered/inserted-between the way Layers are.
	_buildStingerEmptyDropzone(sectionNode, info, totalWidth, isOnlyRow) {
		const zone = document.createElement("div");
		zone.className = isOnlyRow ? "dropzone preview-layer" : "dropzone";
		zone.style.minWidth = `${totalWidth}px`;
		zone.style.height = `${isOnlyRow ? this._rowHeight : DROPZONE_HEIGHT}px`;

		const ghost = document.createElement("div");
		ghost.className = "segment-ghost";
		zone.appendChild(ghost);

		const isAcceptable = (types) => this._isFileDrag(types) || types.includes(OPTION_DRAG_TYPE);

		zone.addEventListener("dragover", (e) => {
			if (!isAcceptable(e.dataTransfer.types)) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = this._isFileDrag(e.dataTransfer.types) ? "copy" : "move";
			zone.classList.add("drop-active");
			const anchorSeconds = this._stingerAnchorDropSeconds(e, zone, info);
			ghost.style.top = "2px";
			ghost.style.height = `${zone.clientHeight - 4}px`;
			ghost.style.left = `${this._timeToPx(anchorSeconds, info)}px`;
			ghost.style.width = `${Math.max(this._ghostWidthSeconds(info) * this._pxPerSecond, 4)}px`;
			ghost.style.display = "block";
		});
		zone.addEventListener("dragleave", (e) => {
			if (e.target !== zone) return;
			zone.classList.remove("drop-active");
			this._hideGhost(ghost);
		});
		zone.addEventListener("drop", async (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			zone.classList.remove("drop-active");
			this._hideGhost(ghost);
			// A brand-new Stinger has no anchor yet — so unlike dropping onto
			// an *existing* Stinger's lane (which sets the new content's own
			// pos, leaving that Stinger's own anchor alone), here the anchor
			// itself is what should land at the drop point (its own
			// syncTo), with no pos offset needed at all — "ljudfilen med
			// anchor ska hamna där man släpper", per Hans.
			const anchorSeconds = this._stingerAnchorDropSeconds(e, zone, info);
			const syncToString = secondsToSyncToString(anchorSeconds, info, this._effectiveGridBeats(info));

			if (this._isFileDrag(types)) {
				const fileIds = await this._resolveDroppedFileIds(e.dataTransfer);
				if (fileIds.length === 0) return;
				const stinger = xmlStore.insertNewChild(sectionNode.id, "Stinger", { syncTo: syncToString });
				this._addOptionsToContainer(stinger.id, fileIds);
				return;
			}

			const draggedOptionId = e.dataTransfer.getData(OPTION_DRAG_TYPE);
			if (!draggedOptionId) return;
			const stinger = xmlStore.insertNewChild(sectionNode.id, "Stinger", { syncTo: syncToString });
			xmlStore.reparentNode(draggedOptionId, stinger.id);
			this._stripPos(draggedOptionId);
		});

		return zone;
	}

	// Grid-snapped, bar-0-floored absolute position for a Stinger's own
	// anchor at this cursor position — same snap+clamp rule
	// _wireStingerDrag's own onMove applies when dragging an *existing*
	// anchor, used here so dropping a file to create a brand-new Stinger
	// lands its anchor exactly where dropped (see _buildStingerEmptyDropzone).
	_stingerAnchorDropSeconds(e, referenceEl, info) {
		const rect = referenceEl.getBoundingClientRect();
		const rawSeconds = this._pxToTime(e.clientX - rect.left + referenceEl.scrollLeft, info);
		const gridBeats = this._effectiveGridBeats(info);
		const beatCount = gridBeats ? Math.round(rawSeconds / info.beatDuration / gridBeats) * gridBeats : rawSeconds / info.beatDuration;
		return Math.max(-info.barDuration, beatCount * info.beatDuration);
	}

	// A Stinger lane: a bare src renders like a bare Layer src (one
	// continuous waveform); Options render nested inside one box, same
	// visual treatment as a closed Segment.
	//
	// Every Stinger (and each of its Options) has an "anchor" — the point
	// its `syncTo` locks to — shown as a draggable red line (see
	// _buildStingerAnchor). Grabbing the anchor line itself moves it and
	// rewrites `syncTo`; the whole group (content + Options, since their
	// own offsets are relative to it) moves along with it automatically.
	// Grabbing the content elsewhere instead shifts it relative to the
	// (unmoved) anchor, rewriting `pos` (upbeat stays fixed) — pos=0 sits
	// exactly at the anchor, negative before it, positive after, per Hans.
	_buildStingerLane(stinger, info, totalWidth, token, allStingers) {
		const lane = document.createElement("div");
		lane.className = "layer-lane";
		this._decorateLane(lane, info);
		const stingerColor = this._trackColor(stinger, allStingers);
		lane.style.height = `${this._rowHeight}px`;
		lane.style.minWidth = `${totalWidth}px`;

		const quantizePos = readStingerSyncToPosition(stinger, info);
		const stingerOffset = readStingerOffset(stinger, info);
		const basePos = quantizePos + stingerOffset;
		const options = getOptions(stinger);

		// Content is built first so it can ride along (as a drag "follower")
		// with the anchor when *that's* what gets dragged — see
		// _wireStingerDrag's followerEls.
		let content = null;
		// Positioned once the bare-src canvas's real width is known (see
		// _renderWaveformOnly's onWidthResolved) — declared here so the
		// callback below (which can fire either synchronously or after decode)
		// always closes over the current playBtn/resizeHandle, whichever
		// exists by the time it runs.
		let playBtn = null;
		let resizeHandle = null;
		const contentOffsetPx = this._timeToPx(basePos, info);
		if (options.length === 0) {
			// Shown exactly like a bare Layer src: just the waveform, no
			// separate selectable box on top of it — clicking this Stinger's
			// label (left column) is how you select it, same as a Layer.
			const srcAttr = findSrcAttribute(xmlStore.schema, stinger);
			if (srcAttr) {
				content = this._renderWaveformOnly(
					lane,
					srcAttr.value,
					this._rowHeight,
					totalWidth,
					token,
					info,
					basePos,
					false,
					false,
					readLength(stinger, info),
					(widthPx) => {
						const rightPx = contentOffsetPx + widthPx;
						if (playBtn) playBtn.style.left = `${contentOffsetPx + widthPx / 2}px`;
						if (resizeHandle) resizeHandle.style.left = `${rightPx - 8}px`;
					},
					regionStyle(stingerColor, this._selectedIds.has(stinger.id))
				);
			}
		} else {
			content = this._renderTimedBox(stinger, info, token, "Stinger", basePos, { top: 2, height: this._rowHeight - 4 }, true, false, stingerColor);
			lane.appendChild(content);
		}

		const anchor = this._buildStingerAnchor(this._rowHeight);
		anchor.style.left = `${this._timeToPx(quantizePos, info)}px`;
		anchor.title = "Drag to change this Stinger's syncTo";
		this._wireStingerDrag(
			anchor,
			info,
			quantizePos,
			(newQuantizePos) => {
				const stingerNow = ops.findNodeById(xmlStore.root, stinger.id);
				if (!stingerNow) return;
				xmlStore.updateAttributes(stinger.id, {
					...stingerNow.attributes,
					syncTo: secondsToSyncToString(newQuantizePos, info, this._effectiveGridBeats(info))
				});
			},
			content ? [content] : [],
			(committedSeconds) => this._updateStingerQuantizeGuides(lane, info, committedSeconds),
			-info.barDuration // a Stinger can't be dragged left of bar 0, per Hans
		);
		lane.appendChild(anchor);
		this._updateStingerQuantizeGuides(lane, info, quantizePos);

		const ghost = document.createElement("div");
		ghost.className = "segment-ghost";
		lane.appendChild(ghost);
		this._wireStingerLaneDropTarget(lane, stinger, info, ghost, basePos);

		// Live position pointer for this Stinger, only present while it's
		// actually been triggered during playback — see
		// _triggerStinger/_updateStingerPointers. Rebuilt on every render
		// (like the main .playhead) so zoom/scroll changes don't leave it
		// stale; the animation loop just repositions it in place.
		const activeTrigger = this._activeStingerTriggers.get(stinger.id);
		if (activeTrigger) {
			const pointerEl = document.createElement("div");
			pointerEl.className = "stinger-pointer";
			pointerEl.style.height = `${this._rowHeight}px`;
			const elapsed = bridge.audioContext.currentTime - activeTrigger.triggerAudioTime;
			const pointerAbsSeconds = basePos + activeTrigger.startOffsetSeconds + elapsed;
			pointerEl.style.left = `${this._timeToPx(pointerAbsSeconds, info)}px`;
			lane.appendChild(pointerEl);
			activeTrigger.el = pointerEl;
		}

		if (options.length === 0) {
			if (content) {
				this._wireStingerContentDrag(content, stinger, info, quantizePos, basePos);
				// _renderTimedBox wires this internally for the with-Options
				// case (kind="Stinger" box below); a bare src's canvas needs
				// it added explicitly since _renderWaveformOnly is generic
				// (also used for a plain Layer, which doesn't want this).
				this._wireBoxDropTarget(content, stinger, "Stinger", info);
				// Marks append to `lane` (the canvas itself can't have DOM
				// children) using the same lane-absolute coordinates the
				// canvas and anchor already use.
				this._renderChangeOnNextMarks(lane, stinger, info, basePos, quantizePos, (s) => this._timeToPx(s, info));
				// Same reasoning as the marks above — a canvas can't usefully
				// contain a DOM child, so the play button and resize handle
				// both append to `lane` instead, positioned via contentOffsetPx
				// + the canvas's real width (see the onWidthResolved callback
				// above) rather than getBoundingClientRect() — `lane` isn't
				// attached to the live document yet at this point (still being
				// built by this method, appended only by its own caller), so
				// every rect here would just read back as zero.
				playBtn = this._buildStingerPlayButton(stinger, info);
				playBtn.style.top = "50%";
				playBtn.style.transform = "translate(-50%, -50%)";
				lane.appendChild(playBtn);

				// This bare-src Stinger's own resize handle (see
				// _buildLengthResizeHandle) — the -8px in the callback above
				// mirrors .length-resize-handle's own CSS width, so it overlaps
				// the box's last 8px exactly like the CSS-positioned (right:0)
				// version used for the with-Options case.
				resizeHandle = this._buildLengthResizeHandle(stinger, info, content);
				resizeHandle.style.top = "0";
				resizeHandle.style.height = `${this._rowHeight}px`;
				lane.appendChild(resizeHandle);

				// The callback above only fires from inside
				// _renderWaveformOnly (synchronously for an explicit length,
				// or once decode resolves otherwise) — this covers the
				// synchronous case, since playBtn/resizeHandle didn't exist
				// yet the first time it could have fired for that case.
				// content.width (the canvas's own bitmap size, always set by
				// _renderWaveformOnly either way) rather than .style.width,
				// which is only ever set in the explicit-length branch.
				const currentWidthPx = content.width;
				playBtn.style.left = `${contentOffsetPx + currentWidthPx / 2}px`;
				resizeHandle.style.left = `${contentOffsetPx + currentWidthPx - 8}px`;
			}
			return lane;
		}

		const box = content;
		this._wireStingerContentDrag(box, stinger, info, quantizePos, basePos);
		box.appendChild(this._buildStingerPlayButton(stinger, info));

		// Each Option's own pos=0 sits at the *Stinger's* resolved position
		// (basePos), not the raw quantize point — its offset stacks on top
		// of the Stinger's own, confirmed with Hans — so this second anchor
		// line (always at the box's own local left edge, since that's
		// exactly where the box itself renders) is what an Option's own
		// drag is relative to.
		const optionsAnchor = this._buildStingerAnchor(this._rowHeight - 4, false);
		optionsAnchor.style.left = "0px";
		optionsAnchor.title = "Each Option's own pos is relative to this point";
		box.appendChild(optionsAnchor);

		// Below the name band.
		const optionRowHeight = (this._rowHeight - 4 - BOX_HEAD) / options.length;
		options.forEach((option, idx) => {
			const optionOffset = readOptionDelayOffset(option, info);
			const nested = this._renderNestedOption(
				box,
				option,
				info,
				token,
				optionOffset,
				{ top: BOX_HEAD + idx * optionRowHeight, height: optionRowHeight },
				true,
				false,
				this._ownColor(stinger) || stingerColor
			);
			if (nested) {
				this._wireStingerContentDrag(nested, option, info, basePos, basePos + optionOffset);
				// Marks append inside `nested` itself, positioned relative to
				// its own left edge (basePos + optionOffset) the same way
				// _renderNestedOption itself positions it relative to `box`.
				const optionStartSeconds = basePos + optionOffset;
				this._renderChangeOnNextMarks(nested, option, info, optionStartSeconds, basePos, (s) => (s - optionStartSeconds) * this._pxPerSecond);
			}
		});
		lane.appendChild(box);
		return lane;
	}

	// A Stinger's lane background (not its own bare-src canvas or with-
	// Options box, both handled separately): a dropped file adds a new
	// <Option src="..."/> as a direct child — no <Segment> wrapper, since a
	// Stinger's schema doesn't have one — landing at whatever `pos` the
	// cursor's own (grid-snapped) horizontal position resolves to, relative
	// to the Stinger's own anchor (basePos) — same idea as a Layer's lane
	// drop, just anchor-relative instead of absolute (see
	// _stingerDropPositionString). A dragged Option gets reparented and its
	// own `pos` rewritten the same way.
	_wireStingerLaneDropTarget(lane, stinger, info, ghost, basePos) {
		const isAcceptable = (types) => this._isFileDrag(types) || types.includes(OPTION_DRAG_TYPE);

		lane.addEventListener("dragover", (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = this._isFileDrag(types) ? "copy" : "move";
			// No lane-wide drop-active outline here — the ghost below already
			// shows exactly where the drop will land, so a second dashed box
			// around the whole track on top of it was just noise, per Hans.
			if (ghost) {
				const posString = this._stingerDropPositionString(e, lane, basePos, info);
				const dropAbsSeconds = basePos + parsePosition(posString, info);
				ghost.style.top = "2px";
				ghost.style.height = `${lane.clientHeight - 4}px`;
				ghost.style.left = `${this._timeToPx(dropAbsSeconds, info)}px`;
				ghost.style.width = `${Math.max(this._ghostWidthSeconds(info) * this._pxPerSecond, 4)}px`;
				ghost.style.display = "block";
			}
		});
		lane.addEventListener("dragleave", (e) => {
			if (e.target !== lane) return;
			this._hideGhost(ghost);
		});
		lane.addEventListener("drop", async (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			this._hideGhost(ghost);
			const delayString = this._stingerDropDelayString(e, lane, basePos, info);

			if (this._isFileDrag(types)) {
				const fileIds = await this._resolveDroppedFileIds(e.dataTransfer);
				const fileNodes = fileIds.map((id) => vfs.getNode(id)).filter((n) => n && n.type === "file");
				if (fileNodes.length === 0) return;
				// All land at the same drop position, per Hans (2026-09-15):
				// "filerna läggas in som <Option>s i samma <Stinger> på den
				// plats där de släpps" — same `delay` for every one of them.
				fileNodes.forEach((fileNode) => {
					xmlStore.insertNewChild(stinger.id, "Option", {
						src: vfs.getExportPath(fileNode.id),
						delay: delayString,
						label: this._labelFromFileName(fileNode)
					});
				});
				this._setLabel(stinger.id, this._labelFromFileName(fileNodes[0]));
				return;
			}

			const draggedOptionId = e.dataTransfer.getData(OPTION_DRAG_TYPE);
			if (!draggedOptionId || draggedOptionId === stinger.id) return;
			xmlStore.reparentNode(draggedOptionId, stinger.id);
			const nodeNow = ops.findNodeById(xmlStore.root, draggedOptionId);
			if (nodeNow) xmlStore.updateAttributes(draggedOptionId, { ...nodeNow.attributes, delay: delayString });
		});
	}

	_buildStingerAnchor(heightPx, draggable = true) {
		const anchor = document.createElement("div");
		anchor.className = draggable ? "stinger-anchor" : "stinger-anchor static";
		anchor.style.height = `${heightPx}px`;
		return anchor;
	}

	// Four reference marks across a Stinger's own lane showing its quantize
	// grid: bar 0 (one bar before the timeline's own bar 1 — also the
	// earliest an anchor can be dragged to, see _wireStingerDrag's
	// minAbsSeconds below), the anchor itself, and two more continuing that
	// same spacing — per Hans (2026-09-04), replacing an earlier version
	// that tiled a guide at *every* multiple of the quantize duration across
	// the whole visible viewport (accurate, but too noisy to actually read).
	// Always drawn (called once from _buildStingerLane with the Stinger's
	// real quantize position, not just while dragging) and left in place
	// after a drag ends — "pedagogical and good", per Hans — rather than
	// cleared on mouseup the way the old tiled version was; also passed as
	// the anchor drag's onLiveMove callback so they track the pointer
	// smoothly before the drag's own commit re-renders everything from the
	// new quantize value anyway.
	_updateStingerQuantizeGuides(lane, info, anchorSeconds) {
		(lane._quantizeGuideEls || []).forEach((el) => el.remove());
		lane._quantizeGuideEls = [];
		if (anchorSeconds === null || !Number.isFinite(anchorSeconds)) return;

		const bar0Seconds = -info.barDuration;
		const spacing = anchorSeconds - bar0Seconds;
		const positions = [bar0Seconds, anchorSeconds, anchorSeconds + spacing, anchorSeconds + 2 * spacing];
		positions.forEach((t) => {
			const guide = document.createElement("div");
			guide.className = "stinger-quantize-guide";
			guide.style.left = `${this._timeToPx(t, info)}px`;
			lane.appendChild(guide);
			lane._quantizeGuideEls.push(guide);
		});
	}

	// changeOnNext marks: when a Stinger's (or one of its Options') own
	// content is positioned to start *before* its anchor, waxml.js can start
	// playback mid-sample at trigger time — waiting for the next
	// changeOnNext-length boundary before actually starting, per Hans (the
	// engine side of this is his own to port from <leadin> to <Stinger>; this
	// is purely the Section Preview's visualization/editing of it). One thin
	// mark per changeOnNext-multiple, counting back from the anchor, for as
	// long as that stays within the content's own start — none at all if
	// changeOnNext isn't set, or if the content doesn't actually start
	// before its anchor.
	//
	// container: DOM element the marks are appended to as children — must
	// not be a <canvas> (it can't have children), so the bare-src case
	// passes `lane` itself rather than the canvas. toLeftPx: converts an
	// absolute (lane-timeline) seconds value into container's own `left`
	// coordinate system — lane-absolute (_timeToPx) for `lane`, or relative
	// to a nested Option's own left edge for one of its marks — matching
	// whatever convention that particular container already uses elsewhere.
	_renderChangeOnNextMarks(container, node, info, contentStartSeconds, anchorSeconds, toLeftPx) {
		const changeOnNextSeconds = parseDivision(node.attributes.changeOnNext, info);
		if (!(changeOnNextSeconds > 0) || !(anchorSeconds > contentStartSeconds)) return;

		const marks = [];
		let index = 1;
		for (let pos = anchorSeconds - changeOnNextSeconds; pos > contentStartSeconds + 1e-9; pos -= changeOnNextSeconds, index++) {
			const mark = document.createElement("div");
			mark.className = "change-on-next-mark";
			mark.style.left = `${toLeftPx(pos)}px`;
			container.appendChild(mark);
			marks.push({ el: mark, index, startAbsSeconds: pos });
		}

		marks.forEach(({ el, index: ownIndex, startAbsSeconds }) => {
			this._wireStingerDrag(
				el,
				info,
				startAbsSeconds,
				(newAbsSeconds) => {
					const nodeNow = ops.findNodeById(xmlStore.root, node.id);
					if (!nodeNow) return;
					const newDuration = Math.max(0.01, (anchorSeconds - newAbsSeconds) / ownIndex);
					xmlStore.updateAttributes(node.id, { ...nodeNow.attributes, changeOnNext: secondsToLengthString(newDuration) });
				},
				[],
				(committedSeconds) => {
					// This mark's own position is already kept current by
					// _wireStingerDrag itself; only the *other* marks need
					// live repositioning here, since dragging one rescales
					// the spacing between all of them (not a uniform shift,
					// so the generic followerEls delta wouldn't be correct).
					if (committedSeconds === null) return;
					const liveDuration = Math.max(0.01, (anchorSeconds - committedSeconds) / ownIndex);
					marks.forEach(({ el: otherEl, index: otherIndex }) => {
						if (otherIndex === ownIndex) return;
						const otherPos = anchorSeconds - otherIndex * liveDuration;
						const inRange = otherPos > contentStartSeconds && otherPos < anchorSeconds;
						otherEl.style.display = inRange ? "" : "none";
						if (inRange) otherEl.style.left = `${toLeftPx(otherPos)}px`;
					});
				}
			);
		});
	}

	// Shared pointer-drag-to-reposition: tracks a raw pixel delta from
	// pointerdown (coordinate-system-agnostic — el.style.left might be lane-
	// absolute, like a Stinger's own anchor/content, or relative to a parent
	// box, like a nested Option; a pixel delta works either way without
	// needing to know which). The *target* absolute position
	// (startAbsSeconds + delta) is snapped to the nearest beat live during
	// the drag, so what's shown matches what releasing right now would
	// actually write. Only commits if the pointer genuinely moved — a plain
	// click still reaches the ordinary click-to-select handler on the same
	// element untouched, since nothing here calls preventDefault() until a
	// drag is confirmed.
	//
	// followerEls (optional): other elements that should visually shift by
	// the exact same live delta as `el`, without driving the commit
	// themselves — used so dragging a Stinger's anchor visibly carries its
	// content along in real time too (the actual data doesn't need to
	// change, since the content's offset from the anchor stays fixed, but
	// the *display* needs to move together or a drag looks like nothing is
	// happening until you let go).
	//
	// onLiveMove (optional): called with the live committedSeconds on every
	// update once dragging starts, and with null once the drag ends — only
	// the Stinger's own anchor uses this (to draw the quantize guide lines
	// while its being dragged, see _buildStingerLane); a plain content drag
	// or an Option's own anchor-relative drag has no use for it.
	//
	// minAbsSeconds (optional): floors the live/committed position — used by
	// the Stinger's own anchor so it can't be dragged left of bar 0, per
	// Hans (content-relative-to-anchor drags don't get this floor, since
	// content legitimately starts before its own anchor, e.g. a leadin).
	_wireStingerDrag(el, info, startAbsSeconds, onCommit, followerEls = [], onLiveMove = null, minAbsSeconds = -Infinity) {
		el.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			// A nested Option's own drag target sits inside the Stinger's own
			// box, which is *also* wired for dragging (its own pointerdown
			// listener) — without this, the event bubbling up from the
			// Option would also fire the box's handler, moving both at once.
			e.stopPropagation();
			const startX = e.clientX;
			const startLeftPx = parseFloat(el.style.left) || 0;
			const followerStartLeftPx = followerEls.map((f) => parseFloat(f.style.left) || 0);
			let dragging = false;
			let committedSeconds = startAbsSeconds;

			const onMove = (moveEvt) => {
				const deltaPx = moveEvt.clientX - startX;
				if (!dragging) {
					if (Math.abs(deltaPx) < 3) return;
					dragging = true;
					// A failure here (e.g. the pointer was already released)
					// shouldn't abort the position update below — capture is
					// just a nicety (keeps tracking the pointer if it strays
					// outside the element), not required for the drag itself.
					try {
						el.setPointerCapture(e.pointerId);
					} catch {}
				}
				const rawSeconds = startAbsSeconds + deltaPx / this._pxPerSecond;
				const gridBeats = this._effectiveGridBeats(info);
				const beatCount = gridBeats ? Math.round(rawSeconds / info.beatDuration / gridBeats) * gridBeats : rawSeconds / info.beatDuration;
				committedSeconds = Math.max(minAbsSeconds, beatCount * info.beatDuration);
				const visualDeltaPx = (committedSeconds - startAbsSeconds) * this._pxPerSecond;
				el.style.left = `${startLeftPx + visualDeltaPx}px`;
				followerEls.forEach((f, i) => {
					f.style.left = `${followerStartLeftPx[i] + visualDeltaPx}px`;
				});
				if (onLiveMove) onLiveMove(committedSeconds);
			};
			const onUp = () => {
				el.removeEventListener("pointermove", onMove);
				el.removeEventListener("pointerup", onUp);
				// No onLiveMove(null) here any more — per Hans (2026-09-04),
				// the anchor drag's quantize guides (_updateStingerQuantizeGuides)
				// should stay put after mouseup rather than being cleared;
				// onCommit's own attribute write re-renders everything from
				// the new value anyway, redrawing them from there instead.
				if (dragging) onCommit(committedSeconds);
			};
			el.addEventListener("pointermove", onMove);
			el.addEventListener("pointerup", onUp);
		});
	}

	// Commits a content drag to the dragged node's own `pos` (upbeat stays
	// fixed — "pos changes, not upbeat", per Hans). anchorSeconds is this
	// element's own zero point: the Stinger's raw quantize position for the
	// Stinger's own content, or the Stinger's *resolved* position for one of
	// its Options (see _buildStingerLane). An Option nested in a Stinger is
	// the one exception: it has no `pos` any more (schema, 2026-09-09) and
	// writes its offset as a signed musical fraction via `delay` instead
	// (secondsToDelayFractionString) — per Hans (2026-09-10).
	_wireStingerContentDrag(el, node, info, anchorSeconds, startAbsSeconds) {
		this._wireStingerDrag(el, info, startAbsSeconds, (newAbsSeconds) => {
			const nodeNow = ops.findNodeById(xmlStore.root, node.id);
			if (!nodeNow) return;
			const newOffsetSeconds = newAbsSeconds - anchorSeconds + readUpbeatSeconds(nodeNow, info);
			if (nodeNow.tagName === "Option") {
				xmlStore.updateAttributes(node.id, { ...nodeNow.attributes, delay: secondsToDelayFractionString(newOffsetSeconds, info, this._effectiveGridBeats(info)) });
				return;
			}
			xmlStore.updateAttributes(node.id, { ...nodeNow.attributes, pos: secondsToPosString(newOffsetSeconds, info, this._effectiveGridBeats(info)) });
		});
	}

	// A layer normally occupies one row. If one or more of its segments are
	// "open" (see the disclosure triangle in _renderSegmentBox), it grows to
	// fit whichever open segment has the most Options — closed segments just
	// keep spanning the full (now possibly taller) lane as a single box.
	_rowsNeededForLayer(layer) {
		const openSegments = getSegments(layer).filter((s) => this._openSegmentIds.has(s.id));
		if (openSegments.length === 0) return 1;
		return Math.max(...openSegments.map((s) => Math.max(getOptions(s).length, 1)));
	}

	// Provisional total length from explicit pos/length attributes, plus
	// whatever bare-layer src durations have been decoded so far
	// (this._maxDecodedEnd, grown monotonically by _growTimelineTo below —
	// segment/option boxes always have an explicit or bar-fallback width up
	// front, so only bare layers need this deferred-width handling). An
	// Option inside a Segment has no `pos` of its own (see _renderSegmentBox)
	// — it occupies the same slot as its Segment, so only its length (not a
	// position) can push the estimate further out; a Layer's own *direct*
	// Options (no Segment involved) do use their own pos, same as ever.
	_estimateMaxEnd(layers, sectionNode, compositionNode, info, end = 0) {
		const measure = (lengthSeconds, absPos) => {
			end = Math.max(end, absPos + (lengthSeconds ?? info.barDuration * FALLBACK_BOX_BARS));
		};

		layers.forEach((layer) => {
			getOptions(layer).forEach((option) => measure(readLength(option, info), readPos(option, info)));

			// A looping layer's own content tiles to fill whatever duration
			// everything else already establishes (see _buildLayerLane) — it
			// must not drive the timeline outward itself, or a short loop on
			// a long-lived section would grow forever as more copies get
			// laid out. loopEnd is inheritance-aware (Composition ->
			// Section -> Layer), same as everywhere else it's used.
			if (readEffectiveLoopEnd(layer, sectionNode, compositionNode, info) !== null) return;

			getSegments(layer).forEach((segment) => {
				const segmentPos = readPos(segment, info);
				measure(readLength(segment, info), segmentPos);
				getOptions(segment).forEach((option) => measure(readLength(option, info), segmentPos));
			});
		});

		return Math.max(end, this._maxDecodedEnd);
	}

	// Called once a bare layer src finishes decoding. Only triggers a re-render
	// when it genuinely raises the known max (monotonic), so this can never
	// loop — each bare-layer src can cause at most one re-layout.
	_growTimelineTo(seconds) {
		if (seconds <= this._maxDecodedEnd) return;
		this._maxDecodedEnd = seconds;
		const node = this._getActiveSectionNode();
		if (node) this._renderSection(node);
	}

	// Absolute-time <-> pixel conversions, both shifted right by the fixed
	// pre-roll reserve so pos="1.1.00" (bar 1, time 0) doesn't have to be the
	// leftmost pixel — a Segment before bar 1 needs somewhere on-screen to
	// its left to actually render. Nothing else in this file multiplies/
	// divides by _pxPerSecond directly for an *absolute* position; box
	// widths and in-box-relative offsets (nested Options, drag-grab deltas)
	// are unaffected by the shift and don't go through these.
	_timeToPx(seconds, info) {
		return (seconds + info.barDuration * PRE_ROLL_BARS) * this._pxPerSecond;
	}

	_pxToTime(px, info) {
		return px / this._pxPerSecond - info.barDuration * PRE_ROLL_BARS;
	}

	// The grid granularity (in beats) that drag-quantization and the ruler's
	// sub-beat ticks should actually use right now: the finest of
	// GRID_RESOLUTIONS, up to whatever this._gridResolution caps it at, whose
	// on-screen spacing at the *current* zoom is still >= MIN_TICK_SPACING_PX
	// — "as dense as possible without being too dense", per Hans. Returns
	// null when the menu is set to "off" (no grid/snap at all, though bars/
	// beats still show on the ruler regardless — see _buildRuler).
	_effectiveGridBeats(info) {
		if (this._gridResolution === "off") return null;
		const capIndex = GRID_RESOLUTIONS.findIndex((r) => r.label === this._gridResolution);
		const cap = capIndex === -1 ? GRID_RESOLUTIONS.length - 1 : capIndex;
		let chosen = GRID_RESOLUTIONS[0].beats;
		for (let i = 0; i <= cap; i++) {
			const spacingPx = this._pxPerSecond * info.beatDuration * GRID_RESOLUTIONS[i].beats;
			if (spacingPx >= MIN_TICK_SPACING_PX) chosen = GRID_RESOLUTIONS[i].beats;
		}
		return chosen;
	}

	// Bars are numbered on the same 1-indexed convention pos uses (bar 1 =
	// time 0), so the pre-roll bars to its left are bar 0, bar -1, ... —
	// negative-position content on those correctly reads as "before bar 1".
	//
	// Sub-beat gridlines (below the always-shown bar/beat ticks) only appear
	// once _effectiveGridBeats resolves finer than a whole beat, and get
	// progressively fainter the finer they are ("tunnare och tunnare för
	// varje multipel av grid-värdet", per Hans — an actual sub-1px border
	// can't get visually thinner, so opacity stands in for thickness here).
	_buildRuler(info, totalWidth, totalDuration) {
		const ruler = document.createElement("div");
		ruler.className = "ruler";
		ruler.style.minWidth = `${totalWidth}px`;

		const gridBeats = this._effectiveGridBeats(info);
		const showBeatTicks = this._pxPerSecond * info.beatDuration > 18;
		const showSubBeatTicks = gridBeats && gridBeats < 1;

		const firstBar = 1 - PRE_ROLL_BARS;
		const barCount = Math.ceil(totalDuration / info.barDuration) + 1 + PRE_ROLL_BARS;
		for (let i = 0; i < barCount; i++) {
			const bar = firstBar + i;
			const barTime = (bar - 1) * info.barDuration;
			const tick = document.createElement("div");
			tick.className = "ruler-tick bar";
			tick.style.left = `${this._timeToPx(barTime, info)}px`;
			const label = document.createElement("span");
			label.className = "tick-label";
			label.textContent = String(bar);
			tick.appendChild(label);
			ruler.appendChild(tick);

			if (showBeatTicks) {
				for (let beat = 1; beat < info.timeSign.numerator; beat++) {
					const beatTick = document.createElement("div");
					beatTick.className = "ruler-tick";
					beatTick.style.left = `${this._timeToPx(barTime + beat * info.beatDuration, info)}px`;
					ruler.appendChild(beatTick);
				}
			}

			if (showSubBeatTicks) {
				for (let beatIdx = 0; beatIdx < info.timeSign.numerator; beatIdx++) {
					const beatStart = barTime + beatIdx * info.beatDuration;
					for (let frac = gridBeats; frac < 1 - 1e-9; frac += gridBeats) {
						const subTick = document.createElement("div");
						subTick.className = `ruler-tick sub tier-${this._subBeatTier(frac)}`;
						subTick.style.left = `${this._timeToPx(beatStart + frac * info.beatDuration, info)}px`;
						ruler.appendChild(subTick);
					}
				}
			}
		}

		this._ruler = ruler;
		return ruler;
	}

	// Classifies a sub-beat gridline's fractional-beat offset (0 < frac < 1)
	// into a thickness/faintness tier: 1 = an eighth-note position, 2 = a
	// sixteenth, 3 = a thirty-second or a triplet subdivision (neither of
	// which nests cleanly into the straight 1/2-1/4-1/8 ladder, so both just
	// get the thinnest/faintest tier).
	_subBeatTier(frac) {
		const EPS = 1e-6;
		const nearMultipleOf = (unit) => Math.abs(frac / unit - Math.round(frac / unit)) < EPS;
		if (nearMultipleOf(0.5)) return 1;
		if (nearMultipleOf(0.25)) return 2;
		return 3;
	}

	// What a Layer/Segment/Option box shows as its own name: its `label`
	// attribute first, then `id`, then its src/source value's own filename
	// (schema-aware, via findSrcAttribute — so a bare <Option src="drums/
	// kick.wav"/> at least shows "kick", same bare-filename convention as an
	// auto-set label from a file drop — see _labelFromFileName), and only the
	// bare element name as a last resort when none of those are set.
	_displayLabel(node, fallback) {
		if (node.attributes.label) return node.attributes.label;
		if (node.attributes.id) return node.attributes.id;
		const srcAttr = findSrcAttribute(xmlStore.schema, node);
		if (srcAttr && srcAttr.value) return this._filenameFromSrcValue(srcAttr.value);
		return fallback;
	}

	_filenameFromSrcValue(value) {
		const base = value.split("/").pop();
		const dot = base.lastIndexOf(".");
		return dot > 0 ? base.slice(0, dot) : base;
	}

	_buildLayerLabel(layer, rowsNeeded, siblings) {
		const label = document.createElement("div");
		label.className = "layer-label";
		label.dataset.nodeId = layer.id;
		label.style.height = `${this._rowHeight * rowsNeeded}px`;
		const no = document.createElement("span");
		no.className = "track-no";
		no.textContent = String(siblings.indexOf(layer) + 1);
		const noColor = regionStyle(this._trackColor(layer, siblings));
		no.style.setProperty("--track-color", noColor.fill);
		no.style.setProperty("--track-fg", noColor.fg);
		label.appendChild(no);
		const text = document.createElement("span");
		text.className = "layer-label-text";
		text.textContent = this._displayLabel(layer, "Layer");
		label.appendChild(text);
		const marks = this._buildCommandMarks(layer);
		if (marks) label.appendChild(marks);
		label.appendChild(this._buildLayerControls(layer, siblings));
		label.addEventListener("click", (e) => {
			e.stopPropagation();
			this._handleItemClick(layer.id, e);
		});
		label.addEventListener("dblclick", (e) => {
			e.stopPropagation();
			// _handleItemClick's xmlStore.selectNode() dispatches "change"
			// synchronously, which _onStoreChange answers with a full
			// _renderSection() — by the time it returns, `label` (captured
			// above) has already been torn down and replaced by a fresh
			// element, so swapping *it* for the input would silently do
			// nothing. Re-query the just-rendered element by node id instead
			// of relying on the now-stale closure reference. Bug per Hans
			// (2026-09-14).
			this._handleItemClick(layer.id, e, { reveal: true });
			const freshLabel = this.shadowRoot.querySelector(`.layer-label[data-node-id="${layer.id}"]`);
			if (freshLabel) {
				this._startAttributeEdit(freshLabel, layer, "label", () => this._buildLayerLabel(layer, rowsNeeded, siblings), "inline-rename-input", layer.attributes.id || layer.tagName);
			}
		});
		return label;
	}

	// A Stinger's own row-label — double-click renames it (see
	// _startAttributeEdit), same as a Layer's label. Triggering the Stinger
	// for live preview (formerly also on this same dblclick) is still
	// reachable via double-clicking its content/box in the lane instead
	// (_buildStingerLane), so nothing is lost by repurposing this one.
	_buildStingerLabel(stinger, siblings) {
		const label = document.createElement("div");
		label.className = "layer-label";
		label.dataset.nodeId = stinger.id;
		label.style.height = `${this._rowHeight}px`;
		const no = document.createElement("span");
		no.className = "track-no";
		no.textContent = String(siblings.indexOf(stinger) + 1);
		const noColor = regionStyle(this._trackColor(stinger, siblings));
		no.style.setProperty("--track-color", noColor.fill);
		no.style.setProperty("--track-fg", noColor.fg);
		label.appendChild(no);
		const text = document.createElement("span");
		text.className = "layer-label-text";
		text.textContent = this._displayLabel(stinger, "Stinger");
		label.appendChild(text);
		label.appendChild(this._buildLayerControls(stinger, siblings));
		label.addEventListener("click", (e) => {
			e.stopPropagation();
			this._handleItemClick(stinger.id, e);
		});
		label.addEventListener("dblclick", (e) => {
			e.stopPropagation();
			// See _buildLayerLabel's own dblclick handler for why this
			// re-queries the label instead of using the closure reference.
			this._handleItemClick(stinger.id, e, { reveal: true });
			const freshLabel = this.shadowRoot.querySelector(`.layer-label[data-node-id="${stinger.id}"]`);
			if (freshLabel) {
				this._startAttributeEdit(freshLabel, stinger, "label", () => this._buildStingerLabel(stinger, siblings), "inline-rename-input", stinger.attributes.id || stinger.tagName);
			}
		});
		return label;
	}

	// Volume fader+VU, Mute/Solo toggles, and an output-routing button —
	// identical for a <Layer> and a <Stinger> row (same attribute names on
	// both: gain/mute/output), per Hans: "<Stinger> ska ha samma volym,
	// mute, solo och output-funktioner som <Layer>." Shown left-to-right in
	// priority order (fader, M, S, output) — the fader's own CSS floor/
	// ceiling (50-200px) plus everything else's fixed size means whatever
	// doesn't fit in the (now user-resizable, see _wireLabelResize) label
	// column just clips off the right end first, per Hans: "visas i tur och
	// ordning från vänster om det finns plats, annars göms de." None of
	// these interactions select the node or touch xmlStore.selectedNodeId
	// at all (stopPropagation keeps them from bubbling to the label's own
	// click handler) — clicking a mute/solo/output control is a direct
	// edit, not a "look at this in the XML editor" gesture, matching the
	// same spirit as the Section preview never auto-opening the tree on
	// its own (see xmlStore.selectNode's `reveal` option).
	_buildLayerControls(node, siblings) {
		const wrap = document.createElement("div");
		wrap.className = "layer-controls";
		// Hidden 2026-09-15 ("De funkar inte") and restored 2026-10-04 once
		// the actual causes were found: waxml-bridge.js's getLiveObjects
		// never resolved a Layer/Stinger to its live Track/Motif (so every
		// mute/gain/VU call silently no-op'd), and _writeMute passed
		// setMuteState an inverted value.
		wrap.appendChild(this._buildGainFader(node));
		wrap.appendChild(this._buildMuteButton(node));
		wrap.appendChild(this._buildSoloButton(node, siblings));
		wrap.appendChild(this._buildOutputButton(node));
		return wrap;
	}

	// "1"/"0" (matching what waxml.js's own Bus constructor checks —
	// `o.mute == 1` — and what setMuteState's gain ramp expects as its
	// target value), not "true"/"false" — per Hans (2026-09-09): "Det
	// kommer bara finnas ett attribut: mute." Still lenient reading a
	// legacy "true" too, in case an older document/session wrote the
	// previous format this view briefly used.
	_readMuteAttr(node) {
		const raw = node.attributes.mute;
		return raw === "1" || raw === "true";
	}

	// Writes mute to both the document (the persisted source of truth —
	// Inspector, save, reload) and the live engine object directly, per
	// Hans (2026-09-09): "När du ändrar mute ska du anropa funktionen
	// setMuteState() på <Layer> objektet." (waxml.js already defines
	// setMuteState/getMuteState on Track/Motif — <Layer> builds a Track,
	// <Stinger> a Motif — ramping .bus.muteGain; see also _connectMeters,
	// which taps that same bus's .output for the VU meter below.)
	// nodeId is the *internal* tree id; applyLiveMethodCall re-resolves
	// the XML `id` attribute and the live object fresh each time, so this
	// is safe to call repeatedly for several siblings in one solo gesture.
	_writeMute(nodeId, boolVal) {
		const nodeNow = ops.findNodeById(xmlStore.root, nodeId);
		if (!nodeNow) return;
		xmlStore.updateAttributes(nodeNow.id, { ...nodeNow.attributes, mute: boolVal ? "1" : "0" });
		// setMuteState's argument is the mute *gain* (waxml.js ramps
		// bus.muteGain straight to it), so it's the inverse of the XML
		// attribute: 0 = silent, 1 = audible. Passing mute's own 1/0 here
		// (as this used to) made M un-mute and un-M mute.
		applyLiveMethodCall(nodeNow.attributes.id, "setMuteState", boolVal ? 0 : 1);
	}

	_buildMuteButton(node) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "layer-toggle-btn mute-btn";
		btn.textContent = "M";
		btn.title = "Mute";
		btn.classList.toggle("active", this._readMuteAttr(node));
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			const nodeNow = ops.findNodeById(xmlStore.root, node.id);
			if (!nodeNow) return;
			this._writeMute(nodeNow.id, !this._readMuteAttr(nodeNow));
		});
		return btn;
	}

	// Solo has no XML attribute of its own at all, per Hans (2026-09-09):
	// "soloknappen är bara temporär och behöver inte sparas i sig (om ett
	// spår är solat kommer effekten fås genom att alla andra spår är
	// muteade när projektet laddas)." Clicking it mutes every OTHER
	// sibling of the same tag (Layer/Stinger are separate solo pools,
	// tracked in this._soloState keyed by tagName) and unmutes whichever
	// one(s) are being soloed — the exact same _writeMute every other
	// control here uses, so the resulting XML/live state is indistinguishable
	// from having muted everyone else by hand. Only the S button's own
	// highlighted look is tracked purely in memory, never written anywhere.
	// Multiple Layers can be soloed at once (each additional solo just
	// joins the "stays audible" set); releasing the last one restores
	// every sibling's mute to whatever it was *before* the first solo in
	// this gesture, per "Solo mutear alla andra <Layer> utom de andra som
	// är solade."
	_buildSoloButton(node, siblings) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "layer-toggle-btn solo-btn";
		btn.textContent = "S";
		btn.title = "Solo (temporary — not saved on its own)";
		const state = this._getSoloState(node.tagName);
		btn.classList.toggle("active", state.soloedIds.has(node.id));
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			this._toggleSolo(node, siblings);
		});
		return btn;
	}

	_getSoloState(tagName) {
		if (!this._soloState.has(tagName)) {
			this._soloState.set(tagName, { soloedIds: new Set(), preSoloMute: new Map() });
		}
		return this._soloState.get(tagName);
	}

	_toggleSolo(node, siblings) {
		const state = this._getSoloState(node.tagName);
		const wasEmpty = state.soloedIds.size === 0;
		if (state.soloedIds.has(node.id)) state.soloedIds.delete(node.id);
		else state.soloedIds.add(node.id);

		if (wasEmpty && state.soloedIds.size > 0) {
			// Starting a fresh solo gesture — snapshot everyone's current
			// mute so it can be restored exactly once every solo is released.
			state.preSoloMute.clear();
			siblings.forEach((s) => state.preSoloMute.set(s.id, this._readMuteAttr(s)));
		}

		if (state.soloedIds.size === 0) {
			siblings.forEach((s) => this._writeMute(s.id, state.preSoloMute.get(s.id) ?? false));
			state.preSoloMute.clear();
		} else {
			siblings.forEach((s) => this._writeMute(s.id, !state.soloedIds.has(s.id)));
		}
	}

	// Same _isLocalEdit guard/reasoning as wa-mixer-view.js's own
	// _commitAttributes — wraps a write this view makes to its *own*
	// currently-rendered DOM so _onStoreChange's full _renderSection rebuild
	// doesn't run in response to it. Required for any call site that commits
	// on every drag tick (see _buildGainFader) — without it, the element the
	// drag's pointer capture is on gets torn down and replaced mid-gesture.
	_commitAttributes(nodeId, attributes) {
		this._isLocalEdit = true;
		try {
			xmlStore.updateAttributes(nodeId, attributes);
		} finally {
			this._isLocalEdit = false;
		}
	}

	// A real fader+VU strip, Logic-style, per Hans (2026-09-09): a thin
	// *handle* marks the gain position — not a filled bar, which read as
	// un-Logic-like — over a live level meter reading straight off
	// [the live Layer/Stinger object].bus.output (a real GainNode — see
	// _connectMeters), filling from the left like a horizontal VU. Drag
	// horizontally to set gain; committed on every drag tick, same as
	// wa-mixer-view.js's own fader — xmlStore.updateAttributes' live nudge
	// (see xml-store.js's LIVE_NUDGEABLE_COMPOSITION_TAGS) makes this
	// audible in real time instead of only on release, per Hans
	// (2026-09-08). Uses _commitAttributes (not a bare xmlStore call) so
	// this view's own full-rebuild render doesn't run mid-drag — see
	// _isLocalEdit.
	_buildGainFader(node) {
		const wrap = document.createElement("div");
		wrap.className = "layer-fader";
		wrap.dataset.nodeId = node.id;

		// .layer-fader-track clips the fill bars to the rounded pill shape;
		// .layer-fader-handle stays a direct child of `wrap` (not clipped by
		// it) so it can overlap the track's top/bottom edges without being
		// cropped — see the CSS comment on .layer-fader-track.
		const track = document.createElement("div");
		track.className = "layer-fader-track";
		wrap.appendChild(track);

		const trackFill = document.createElement("div");
		trackFill.className = "layer-fader-track-fill";
		track.appendChild(trackFill);

		const vu = document.createElement("div");
		vu.className = "layer-fader-vu";
		track.appendChild(vu);

		const handle = document.createElement("div");
		handle.className = "layer-fader-handle";
		wrap.appendChild(handle);

		// The handle's center travels HANDLE_INSET px in from each end of
		// the track (not the track's full width), so at either extreme the
		// 16px knob still sits inside the track instead of poking out over
		// the M button next to it. Pointer mapping below uses the same inset.
		const HANDLE_INSET = 8;
		const paint = (position) => {
			const at = `calc(${HANDLE_INSET}px + ${position} * (100% - ${HANDLE_INSET * 2}px))`;
			trackFill.style.width = at;
			handle.style.left = at;
		};
		const showDb = (db) => {
			wrap.title = `Gain ${Number.isFinite(db) ? `${db.toFixed(1)} dB` : "-∞ dB"} (drag to adjust)`;
		};
		const initialDb = parseGainAttributeToDb(node.tagName, node.attributes.gain);
		paint(dbToFaderPosition(initialDb));
		showDb(initialDb);

		wrap.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			e.preventDefault();
			e.stopPropagation();
			try {
				wrap.setPointerCapture(e.pointerId);
			} catch {}

			const rect = wrap.getBoundingClientRect();
			// Commits on every move (not just release) — like wa-mixer-view.js's
			// own fader, so xmlStore.updateAttributes' live nudge (see
			// xml-store.js's LIVE_NUDGEABLE_COMPOSITION_TAGS) makes the drag
			// audible in real time instead of only on release. Per Hans
			// (2026-09-08).
			//
			// Same dB taper and "XdB" attribute format as the <Mixer> fader
			// (gain-units.js), so the drag feels like a normal mixer volume
			// rather than a linear 0-1 ratio that crams nearly the whole
			// audible range into the last few pixels. Per Hans (2026-10-04).
			// xml-store.js's _buildLiveNudge passes the same dB string to the
			// live .set("gain", ...) call; waxml.js does the conversion.
			const commitFromEvent = (moveEvt) => {
				const usable = rect.width - HANDLE_INSET * 2;
				const position = Math.max(0, Math.min(1, (moveEvt.clientX - rect.left - HANDLE_INSET) / usable));
				const db = faderPositionToDb(position);
				paint(position);
				showDb(db);
				const nodeNow = ops.findNodeById(xmlStore.root, node.id);
				if (nodeNow) this._commitAttributes(nodeNow.id, { ...nodeNow.attributes, gain: formatGainAttribute(node.tagName, db) });
			};
			commitFromEvent(e);

			const onMove = (moveEvt) => commitFromEvent(moveEvt);
			const onUp = () => {
				wrap.removeEventListener("pointermove", onMove);
				wrap.removeEventListener("pointerup", onUp);
			};
			wrap.addEventListener("pointermove", onMove);
			wrap.addEventListener("pointerup", onUp);
		});
		// The click that follows a drag's pointerup would otherwise bubble to
		// the label's own click handler and select the row in the XML editor.
		wrap.addEventListener("click", (e) => e.stopPropagation());

		return wrap;
	}

	// Reuses the exact same routing-picker the XML editor's own Inspector
	// uses for "output" (wa-node-inspector.js's _renderIoSelectorControl) —
	// same buildRoutingTree/openIoPicker call shape, just writing the
	// picked value straight to xmlStore instead of into a text field. Per
	// Hans (2026-09-08): "en liten knapp för output (samma som i XML
	// Editor). Den gör precis samma jobb."
	_buildOutputButton(node) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "layer-output-btn";
		// Lit up whenever `output` has an explicit value — an `output`
		// change always forces a full structural rebuild (see xml-store.js's
		// ROUTING_REBUILD_ATTRS), so this button is always freshly recreated
		// with the current attribute rather than needing a live update of
		// its own. Per Hans (2026-09-09).
		btn.classList.toggle("active", !!node.attributes.output);
		btn.textContent = "🔌";
		btn.title = "Pick an output target";
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			const nodeNow = ops.findNodeById(xmlStore.root, node.id);
			if (!nodeNow) return;
			const tree = buildRoutingTree(xmlStore.schema, xmlStore.root, "output", nodeNow.id);
			const rect = btn.getBoundingClientRect();
			openIoPicker(tree, rect).then((picked) => {
				if (!picked) return;
				const current = ops.findNodeById(xmlStore.root, node.id);
				if (current) xmlStore.updateAttributes(current.id, { ...current.attributes, output: picked });
			});
		});
		return btn;
	}

	// Swaps `displayEl` for an inline text input editing `node`'s own
	// `attrName` attribute — Enter/blur commits (writing the actual typed
	// value, even for an attribute that was showing an *inherited* value,
	// like a Section's tempo/timeSign — same "typing gives this element its
	// own explicit override" convention _renderInheritedControl already
	// uses in wa-node-inspector.js), Escape reverts. `rebuild()` recreates
	// the original display element either way. Used for a Layer/Stinger's
	// row-label, a Segment's box (all three write `label` — same attribute,
	// and same interaction, as wa-mixer-view.js's channel-strip rename;
	// _displayLabel already prefers `label` over id/src everywhere a name is
	// shown in this view), and the transport bar's tempo/timeSign/id fields.
	_startAttributeEdit(displayEl, node, attrName, rebuild, inputClassName, placeholder) {
		const input = document.createElement("input");
		input.type = "text";
		input.className = inputClassName;
		input.value = node.attributes[attrName] || "";
		if (placeholder) input.placeholder = placeholder;
		displayEl.replaceWith(input);
		input.focus();
		input.select();

		let done = false;
		const commit = () => {
			if (done) return;
			done = true;
			const value = input.value.trim();
			if (value !== (node.attributes[attrName] || "")) {
				const nodeNow = ops.findNodeById(xmlStore.root, node.id);
				if (nodeNow) {
					const attrs = { ...nodeNow.attributes };
					if (value) attrs[attrName] = value;
					else delete attrs[attrName];
					xmlStore.updateAttributes(nodeNow.id, attrs);
					return; // the resulting re-render replaces this input for us
				}
			}
			input.replaceWith(rebuild());
		};
		input.addEventListener("keydown", (e) => {
			e.stopPropagation();
			if (e.key === "Enter") {
				e.preventDefault();
				commit();
			} else if (e.key === "Escape") {
				e.preventDefault();
				done = true;
				input.replaceWith(rebuild());
			}
		});
		input.addEventListener("blur", commit);
		input.addEventListener("click", (e) => e.stopPropagation());
	}

	// tempo/timeSign inherit Composition -> Section (see readSectionInfo);
	// id is never inherited, just possibly absent. All three are shown here
	// and double-click-editable via _startAttributeEdit, per Hans
	// (2026-09-03).
	_renderTransportInfo(sectionNode, info) {
		this._infoEl.innerHTML = "";
		this._infoEl.appendChild(this._buildInfoField(sectionNode, "tempo", String(info.tempo), "Double-click to change tempo"));
		this._infoEl.appendChild(document.createTextNode(" BPM · "));
		this._infoEl.appendChild(this._buildInfoField(sectionNode, "timeSign", info.timeSign.label, "Double-click to change time signature"));
		this._infoEl.appendChild(document.createTextNode(" · "));
		this._infoEl.appendChild(this._buildInfoField(sectionNode, "id", info.id, "Double-click to change this Section's id"));
	}

	_buildInfoField(sectionNode, attrName, displayValue, title) {
		const span = document.createElement("span");
		span.className = "tp-info-field";
		span.textContent = displayValue || "—";
		span.title = title;
		span.addEventListener("dblclick", (e) => {
			e.stopPropagation();
			this._startAttributeEdit(span, sectionNode, attrName, () => this._buildInfoField(sectionNode, attrName, displayValue, title), "tp-info-input");
		});
		return span;
	}

	// Small clickable tags for a node's own <Command> children — the only
	// representation Command elements get anywhere in this view (they have no
	// timeline span of their own to render as a box). Selecting one here just
	// updates xmlStore's global selection like any other click; there's no
	// dedicated Command editor in this view, only the shared Inspector.
	_buildCommandMarks(node) {
		const commands = node.children.filter((c) => c.tagName === "Command");
		if (!commands.length) return null;
		const wrap = document.createElement("div");
		wrap.className = "command-marks";
		commands.forEach((cmd) => {
			const mark = document.createElement("span");
			mark.className = "command-mark";
			mark.dataset.nodeId = cmd.id;
			mark.title = this._displayLabel(cmd, "Command");
			mark.classList.toggle("selected", this._selectedIds.has(cmd.id));
			mark.addEventListener("click", (e) => {
				e.stopPropagation();
				this._handleItemClick(cmd.id, e);
			});
			wrap.appendChild(mark);
		});
		return wrap;
	}

	// Non-looping layers render their content once, at offset 0, and are
	// allowed to grow the overall timeline (a bare src's decoded duration is
	// the only source of length info we have for it up front). A layer with
	// a loopEnd instead tiles its WHOLE content (bare src, or its
	// segment/option children) every loopEnd seconds, only as many times
	// as needed to fill the timeline duration already established by
	// everything else — never open-ended. Later copies are appended later in
	// DOM order, so an audio tail past loopEnd or a segment with a
	// negative pos (an upbeat) naturally paints over the previous loop's
	// tail via normal stacking order, with no extra z-index bookkeeping.
	// Only the repeat tiles (i>=1) are dimmed (.loop-repeat) to mark them as
	// looped echoes — the i=0 original isn't, even where part of its own
	// content already extends past loopEnd: that content isn't itself a
	// loop repeat, it's just unreachable during looped playback, which is a
	// different thing worth seeing plainly rather than implying it repeats.
	_buildLayerLane(layer, sectionNode, compositionNode, info, totalWidth, totalDuration, token, rowsNeeded, allLayers) {
		const lane = document.createElement("div");
		lane.className = "layer-lane";
		this._decorateLane(lane, info);
		const layerColor = this._trackColor(layer, allLayers);
		lane.style.height = `${this._rowHeight * rowsNeeded}px`;
		lane.style.minWidth = `${totalWidth}px`;

		const segments = getSegments(layer);
		const directOptions = getOptions(layer);
		const loopEnd = readEffectiveLoopEnd(layer, sectionNode, compositionNode, info);
		const laneHeight = this._rowHeight * rowsNeeded;

		const renderContentAt = (offsetSeconds, allowGrow, isRepeat) => {
			if (segments.length === 0 && directOptions.length === 0) {
				const srcAttr = findSrcAttribute(xmlStore.schema, layer);
				if (srcAttr) {
					this._renderWaveformOnly(lane, srcAttr.value, laneHeight, totalWidth, token, info, offsetSeconds, allowGrow, isRepeat, null, null, regionStyle(layerColor, this._selectedIds.has(layer.id)));
				}
				return;
			}
			segments.forEach((segment) => this._renderSegmentBox(segment, lane, info, token, offsetSeconds, laneHeight, isRepeat, layerColor));
			directOptions.forEach((option) =>
				lane.appendChild(
					this._renderTimedBox(option, info, token, "Option", offsetSeconds, { top: 2, height: laneHeight - 4 }, false, isRepeat, this._ownColor(option) || layerColor)
				)
			);
		};

		if (loopEnd === null) {
			renderContentAt(0, true, false);
		} else {
			const repeatCount = Math.max(1, Math.ceil(totalDuration / loopEnd));
			for (let i = 0; i < repeatCount; i++) {
				renderContentAt(i * loopEnd, false, i > 0);
			}
		}

		const ghost = document.createElement("div");
		ghost.className = "segment-ghost";
		ghost.style.top = "2px";
		ghost.style.height = `${laneHeight - 4}px`;
		lane.appendChild(ghost);

		this._wireLaneDropTarget(lane, layer, info, ghost);
		lane.addEventListener("click", (e) => {
			if (e.target === lane) this._clearSelection();
		});
		// Double-click sets this Layer's own loopEnd to the clicked position
		// (snapped to the same beat grid the loop marker's own drag uses),
		// per Hans (2026-09-02) — same write as dragging the marker itself,
		// just a faster way to place it at a specific spot.
		lane.addEventListener("dblclick", (e) => {
			const laneRect = lane.getBoundingClientRect();
			const rawSeconds = this._pxToTime(e.clientX - laneRect.left + lane.scrollLeft, info);
			const gridBeats = this._effectiveGridBeats(info) || 1;
			const beatCount = Math.max(1, Math.round(rawSeconds / info.beatDuration / gridBeats) * gridBeats);
			const seconds = beatCount * info.beatDuration;
			const layerNow = ops.findNodeById(xmlStore.root, layer.id);
			if (layerNow) {
				xmlStore.updateAttributes(layer.id, { ...layerNow.attributes, loopEnd: secondsToPosString(seconds, info, gridBeats) });
			}
		});

		return lane;
	}

	// --- loop area ---

	// What is saved (workstation-state.json, "sectionLoops") and read back: for a Layer whose loop is
	// switched off, the end it had, { layerId: "4.1.00" }, so that a click can bring it back.
	getLoopMemory() {
		return { ...this._loopMemory };
	}

	applyLoopMemory(memory) {
		this._loopMemory = {};
		if (memory && typeof memory === "object") {
			Object.entries(memory).forEach(([id, value]) => {
				if (typeof id === "string" && typeof value === "string" && value !== "off") this._loopMemory[id] = value;
			});
		}
		const node = this._getActiveSectionNode();
		if (node) this._renderSection(node);
	}

	_announceLoops() {
		this.dispatchEvent(new CustomEvent("loops-change", { bubbles: true, composed: true }));
	}

	// Where the end of an inactive loop is shown, and where it returns to when it is switched on: the
	// end it had (saved), else the one the Section or Composition gives, else the end of the Layer's
	// content rounded up to a whole bar.
	_inactiveLoopEnd(layer, sectionNode, compositionNode, info) {
		const id = layer.attributes.id;
		const remembered = id ? parsePosition(this._loopMemory[id], info) : NaN;
		if (Number.isFinite(remembered) && remembered > 0) return remembered;
		const inherited = readEffectiveLoopEnd(null, sectionNode, compositionNode, info);
		if (inherited !== null) return inherited;
		let end = 0;
		const measure = (length, pos) => {
			end = Math.max(end, pos + (length ?? info.barDuration));
		};
		getOptions(layer).forEach((o) => measure(readLength(o, info), readPos(o, info)));
		getSegments(layer).forEach((segment) => {
			const pos = readPos(segment, info);
			measure(readLength(segment, info), pos);
			getOptions(segment).forEach((o) => measure(readLength(o, info), pos));
		});
		return Math.max(1, Math.ceil(end / info.barDuration - 1e-6)) * info.barDuration;
	}

	// Switches a Layer's loop off (loopEnd="off", the end saved) or on again (the saved end back).
	_toggleLoop(layer, sectionNode, compositionNode, info, isActive) {
		const layerNow = ops.findNodeById(xmlStore.root, layer.id);
		if (!layerNow) return;
		const id = layerNow.attributes.id;
		if (isActive) {
			const own = layerNow.attributes.loopEnd;
			const current = readEffectiveLoopEnd(layerNow, sectionNode, compositionNode, info);
			if (id) this._loopMemory[id] = own !== undefined && own !== "off" ? own : secondsToPosString(current, info, null);
			xmlStore.updateAttributes(layer.id, { ...layerNow.attributes, loopEnd: "off" });
		} else {
			const seconds = this._inactiveLoopEnd(layerNow, sectionNode, compositionNode, info);
			const remembered = id ? this._loopMemory[id] : null;
			if (id) delete this._loopMemory[id];
			const value = remembered && Number.isFinite(parsePosition(remembered, info)) ? remembered : secondsToPosString(seconds, info, null);
			xmlStore.updateAttributes(layer.id, { ...layerNow.attributes, loopEnd: value });
		}
		this._announceLoops();
	}

	// The loop area of one Layer, drawn in the gap above it (`zone`). Starts at bar 1; dragging the end
	// hook sets loopEnd (snapped to the grid, and it switches the loop on); a click switches it off or on.
	_buildLoopArea(layer, sectionNode, compositionNode, info, zone, allLayers) {
		const effective = readEffectiveLoopEnd(layer, sectionNode, compositionNode, info);
		const isActive = effective !== null;
		const endSeconds = isActive ? effective : this._inactiveLoopEnd(layer, sectionNode, compositionNode, info);
		const x0 = this._timeToPx(0, info);
		const widthFor = (seconds) => Math.max(8, this._timeToPx(seconds, info) - x0);

		const area = document.createElement("div");
		area.className = isActive ? "loop-area" : "loop-area inactive";
		area.style.setProperty("--loop-color", this._trackColor(layer, allLayers));
		area.style.left = `${x0}px`;
		area.style.width = `${widthFor(endSeconds)}px`;
		area.title = isActive ? "Click to switch this Layer's loop off. Drag the right hook to change where it ends." : "Click to switch this Layer's loop on. Drag the right hook to set where it ends.";
		["loop-line", "loop-hook start", "loop-hook end"].forEach((cls) => {
			area.appendChild(document.createElement("span")).className = cls;
		});

		area.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			e.stopPropagation();
			try {
				area.setPointerCapture(e.pointerId);
			} catch {}
			const onEnd = !!e.target.closest(".loop-hook.end");
			const startX = e.clientX;
			let dragging = false;
			let pendingSeconds = endSeconds;

			const onMove = (moveEvt) => {
				if (!onEnd) return;
				if (!dragging && Math.abs(moveEvt.clientX - startX) < 3) return;
				dragging = true;
				const rawSeconds = this._pxToTime(moveEvt.clientX - zone.getBoundingClientRect().left, info);
				const gridBeats = this._effectiveGridBeats(info) || 1;
				// Never shorter than one grid unit
				const beatCount = Math.max(gridBeats, Math.round(rawSeconds / info.beatDuration / gridBeats) * gridBeats);
				pendingSeconds = beatCount * info.beatDuration;
				area.style.width = `${widthFor(pendingSeconds)}px`;
				area.classList.remove("inactive");
			};
			const finish = (apply) => {
				area.removeEventListener("pointermove", onMove);
				area.removeEventListener("pointerup", onUp);
				area.removeEventListener("pointercancel", onCancel);
				if (!apply) return;
				if (!dragging) {
					this._toggleLoop(layer, sectionNode, compositionNode, info, isActive);
					return;
				}
				const layerNow = ops.findNodeById(xmlStore.root, layer.id);
				if (!layerNow) return;
				if (layerNow.attributes.id) delete this._loopMemory[layerNow.attributes.id];
				const gridBeats = this._effectiveGridBeats(info);
				xmlStore.updateAttributes(layer.id, { ...layerNow.attributes, loopEnd: secondsToPosString(pendingSeconds, info, gridBeats) });
				this._announceLoops();
			};
			const onUp = () => finish(true);
			const onCancel = () => finish(false);
			area.addEventListener("pointermove", onMove);
			area.addEventListener("pointerup", onUp);
			area.addEventListener("pointercancel", onCancel);
		});
		area.addEventListener("click", (e) => e.stopPropagation());

		return area;
	}

	// A bare layer src with no segments: one continuous waveform, as wide as
	// the decoded file actually is (schema gives layers no pos/length of
	// their own). offsetSeconds shifts a looped copy into place; allowGrow is
	// false for those copies since a looping layer must fill existing bounds
	// rather than extend them (only the first/non-looping placement can grow
	// the timeline).
	// explicitLengthSeconds (only passed for a bare-src Stinger with its own
	// `length` attribute, per Hans 2026-09-15 — see _buildStingerLane) pins
	// the canvas to that width instead of the decoded buffer's natural
	// duration; drawWaveform always stretches the whole buffer across
	// whatever width the canvas has, so this reads as the audio compressed/
	// stretched to fit the given length, same visual idea as a `.timed-box`
	// with an explicit `length` shorter/longer than its own src.
	//
	// onWidthResolved(widthPx), when given, fires with the canvas's real
	// final width — synchronously if explicitLengthSeconds was given (already
	// known), otherwise once the decode below resolves it from the buffer's
	// actual duration. `lane` (and this canvas) aren't attached to the live
	// document yet at the point this method runs — it's still being built by
	// its caller, appended only afterwards (see _buildStingerLane) — so a
	// caller positioning something relative to this canvas can't use
	// getBoundingClientRect() (always zero-sized while detached); this
	// callback hands back the real width from the CSS value this method
	// itself just set, no layout required.
	_renderWaveformOnly(lane, rawSrc, heightPx, laneWidth, token, info, offsetSeconds = 0, allowGrow = true, isRepeat = false, explicitLengthSeconds = null, onWidthResolved = null, style = null) {
		const resolvedUrl = resolvePlayableUrl(rawSrc);
		if (!resolvedUrl) return null;

		const offsetPx = this._timeToPx(offsetSeconds, info);
		const canvas = document.createElement("canvas");
		canvas.height = style ? Math.max(1, heightPx - 4) : heightPx;
		canvas.style.position = "absolute";
		canvas.style.left = `${offsetPx}px`;
		canvas.style.top = style ? "2px" : "0";
		// A region of its own colour even without a box around it (a Layer or Stinger with a src of its own).
		if (style) {
			canvas.style.background = style.fill;
			canvas.style.border = `1px solid ${style.border}`;
			canvas.style.borderRadius = "3px";
			canvas.style.boxSizing = "border-box";
		}
		if (isRepeat) canvas.classList.add("loop-repeat");

		const applyWidth = (seconds) => {
			const px = Math.max(seconds * this._pxPerSecond, 1);
			canvas.width = px;
			canvas.style.width = `${px}px`;
			return px;
		};
		if (explicitLengthSeconds !== null) onWidthResolved?.(applyWidth(explicitLengthSeconds));
		else canvas.width = Math.max(laneWidth - offsetPx, 1);
		lane.appendChild(canvas);

		this._decode(resolvedUrl).then((buffer) => {
			if (token !== this._renderToken || !buffer) return;
			if (explicitLengthSeconds === null) {
				const px = applyWidth(buffer.duration);
				if (allowGrow) this._growTimelineTo(offsetSeconds + buffer.duration);
				onWidthResolved?.(px);
			} else if (allowGrow) {
				this._growTimelineTo(offsetSeconds + explicitLengthSeconds);
			}
			// A loop-repeat tile is a dimmed echo of the original (see the
			// .loop-repeat CSS) — actually drawing its waveform is a full
			// per-sample scan over the whole buffer (see waveform.js's
			// drawWaveform), repeated for every single tile. A Layer with a
			// very short loopEnd relative to the section's total length can
			// tile into the hundreds/thousands, per Hans (2026-09-15) — a real
			// performance problem he suspected and asked to test removing
			// this for exactly that reason. The box itself (and its correct
			// width, from the decode above) is still shown either way.
			if (!isRepeat) drawWaveform(canvas, buffer, style ? style.wave : WAVEFORM_COLOR);
		});
		return canvas;
	}

	// A <Segment> is either a single compact box (closed, or nothing to open)
	// spanning the whole lane height, or — while "open" via its disclosure
	// triangle — expands into one full-width row per <Option> child, each
	// independently positioned/selectable/draggable. A closed Segment's box is
	// itself draggable (moves the whole Segment); an open Segment gets a
	// small grip handle instead, since there's no single box left to grab. A
	// segment box (or an open segment's first row) is still a valid file/
	// option drop target when it has no Options of its own (its own src gets
	// replaced, same as dropping onto an Option).
	//
	// A closed Segment isn't just a blank rectangle: its own waveform shows
	// if it has its own src (handled by _renderTimedBox already, same as any
	// other box), and each child Option renders nested inside it too — a
	// read-only preview (not separately selectable/draggable; that level of
	// detail is what opening the Segment is for) so you can see its actual
	// structure/content without having to open it first.
	_renderSegmentBox(segment, lane, info, token, extraOffsetSeconds, laneHeight, isRepeat = false, layerColor = null) {
		const isOpen = this._openSegmentIds.has(segment.id);
		const options = getOptions(segment);
		const segmentColor = this._ownColor(segment) || layerColor;

		if (!isOpen || options.length === 0) {
			const box = this._renderTimedBox(segment, info, token, "Segment", extraOffsetSeconds, { top: 2, height: laneHeight - 4 }, false, isRepeat, segmentColor);

			if (options.length > 0) {
				// A segment with no explicit length/src of its own only gets
				// the generic fallback-bar width from _renderTimedBox — grow
				// it to actually fit all its nested Options, or they'd render
				// past its right edge and get clipped away by overflow:hidden.
				if (segment.attributes.length === undefined) {
					const optionsEndSeconds = Math.max(...options.map((o) => readLength(o, info) ?? info.barDuration * FALLBACK_BOX_BARS));
					const currentWidthSeconds = parseFloat(box.style.width) / this._pxPerSecond;
					if (optionsEndSeconds > currentWidthSeconds) {
						box.style.width = `${optionsEndSeconds * this._pxPerSecond}px`;
					}
				}
				// Below the name band.
				const rowHeight = (laneHeight - 4 - BOX_HEAD) / options.length;
				options.forEach((option, idx) => {
					this._renderNestedOption(box, option, info, token, 0, { top: BOX_HEAD + idx * rowHeight, height: rowHeight }, false, isRepeat, segmentColor);
				});
				box.appendChild(this._buildDisclosureButton(segment.id, true));
			}

			lane.appendChild(box);
			return;
		}

		// An <Option> inside a <Segment> has no `pos` of its own (unlike inside
		// a <Stinger>, where `upbeat` — not `pos` — does matter, per Hans: the
		// schema currently exposes `pos` for both but only the Stinger case
		// actually uses it, and he's tightening that up) — every Option here
		// plays at the same slot as its Segment, so all rows share that one x
		// position; only which row (i.e. which alternative) differs.
		options.forEach((option, idx) => {
			const box = this._renderTimedBox(
				option,
				info,
				token,
				"Option",
				extraOffsetSeconds + readPos(segment, info),
				{ top: idx * this._rowHeight + 2, height: this._rowHeight - 4 },
				true,
				isRepeat,
				this._ownColor(option) || segmentColor
			);
			if (idx === 0) box.appendChild(this._buildDisclosureButton(segment.id, false));
			lane.appendChild(box);
		});
		lane.appendChild(this._buildSegmentHandle(segment, info, extraOffsetSeconds, options.length));
	}

	// A read-only visual sub-box for one Option nested inside its Segment's
	// or Stinger's own (closed) box, sized/positioned relative to it (the
	// parent box, itself position:absolute, is the positioning context for
	// its children) rather than the lane's absolute timeline. pointer-
	// events:none so clicks/drags still land on the parent box itself,
	// keeping "closed Segment/Stinger = one draggable/selectable unit" true.
	// offsetSeconds is 0 for a Segment's Options (no pos of their own there,
	// see _renderSegmentBox) but real for a Stinger's (readStingerOffset —
	// upbeat/pos do apply per-Option there, additively with the Stinger's
	// own) — can legitimately go negative (an Option's own upbeat pulling it
	// earlier than its Stinger's base position), rendering left of the
	// parent box's own edge, which is fine now that .timed-box no longer
	// clips overflow (see the audio-tail fix).
	// layout ({top, height}) splits the parent box's vertical space between
	// however many Options it has — each gets an equal share (per Hans),
	// unlike an *open* Segment's rows, which are always the full row height
	// (that's a different, already-existing view — see _renderSegmentBox's
	// isOpen branch). interactive (Stinger only, per Hans — a Segment's
	// Options here stay a read-only preview) overrides the CSS default of
	// pointer-events:none so a drag on this element is actually reachable.
	// isRepeat (a closed Segment's own nested-Options preview, called once
	// per loop-repeat tile — see _renderSegmentBox) skips the waveform draw,
	// same reasoning/perf fix as _renderTimedBox's own isRepeat handling.
	_renderNestedOption(segmentBox, option, info, token, offsetSeconds, layout, interactive = false, isRepeat = false, parentColor = null) {
		const explicitLength = readLength(option, info);
		const srcAttr = findSrcAttribute(xmlStore.schema, option);
		const resolvedUrl = srcAttr ? resolvePlayableUrl(srcAttr.value) : null;

		const nested = document.createElement("div");
		nested.className = "nested-option";
		nested.style.left = `${offsetSeconds * this._pxPerSecond}px`;
		nested.style.top = `${layout.top}px`;
		nested.style.height = `${layout.height}px`;
		if (interactive) nested.style.pointerEvents = "auto";
		// It shows its parent's colour (the box behind it) unless it was given one of its own.
		const ownColor = this._ownColor(option);
		let waveColor = segmentBox.style.getPropertyValue("--box-fg") || regionStyle(parentColor).wave; // the box behind it, as it is drawn now
		if (ownColor) {
			const own = this._applyBoxColors(nested, ownColor, this._selectedIds.has(option.id));
			nested.style.background = own.fill;
			waveColor = own.wave;
		}

		const applyWidth = (seconds) => {
			nested.style.width = `${Math.max(seconds * this._pxPerSecond, 4)}px`;
		};
		applyWidth(explicitLength ?? info.barDuration * FALLBACK_BOX_BARS);
		segmentBox.appendChild(nested);

		// Shown alongside the waveform (not instead of it) — per Hans
		// (2026-09-15): "Label ska visas på resp. <Option> i <Section>
		// preview tillsammans med ljudvågen." Same .box-label convention
		// every other timed box already uses.
		const label = document.createElement("span");
		label.className = "box-label";
		label.textContent = this._displayLabel(option, "Option");
		nested.appendChild(label);

		if (!resolvedUrl) return nested;
		const canvas = isRepeat ? null : document.createElement("canvas");
		if (canvas) nested.appendChild(canvas);
		this._decode(resolvedUrl).then((buffer) => {
			if (token !== this._renderToken || !buffer) return;
			// No explicit length -> this Option's box (and any audible tail
			// past its containing Segment's own quantized length) grows to
			// its real duration, same as a top-level box would.
			if (explicitLength === null) applyWidth(buffer.duration);
			if (!canvas) return;
			canvas.width = Math.max(nested.offsetWidth, 1);
			canvas.height = Math.max(nested.offsetHeight, 1);
			drawWaveform(canvas, buffer, waveColor);
		});
		return nested;
	}

	// A thin grip at an open Segment's left edge, spanning all of its Option
	// rows — the only way to drag the whole Segment (with all its Options
	// together) once it's open, since the individual rows are their own drag
	// sources for reordering/moving single Options.
	_buildSegmentHandle(segment, info, extraOffsetSeconds, rowCount) {
		const pos = readPos(segment, info) + extraOffsetSeconds;
		const handle = document.createElement("div");
		handle.className = "segment-handle";
		handle.dataset.nodeId = segment.id;
		handle.title = "Drag to move this Segment";
		handle.textContent = "⋮⋮";
		handle.style.left = `${this._timeToPx(pos, info)}px`;
		handle.style.height = `${rowCount * this._rowHeight - 4}px`;
		handle.classList.toggle("selected", this._selectedIds.has(segment.id));
		handle.draggable = true;
		handle.addEventListener("dragstart", (e) => {
			e.stopPropagation();
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData(SEGMENT_DRAG_TYPE, segment.id);
			e.dataTransfer.setDragImage(TRANSPARENT_DRAG_IMAGE, 0, 0);
			const handleRect = handle.getBoundingClientRect();
			this._dragState = { kind: "Segment", nodeId: segment.id, grabOffsetSeconds: (e.clientX - handleRect.left) / this._pxPerSecond };
		});
		handle.addEventListener("dragend", () => {
			this._dragState = null;
		});
		handle.addEventListener("click", (e) => {
			e.stopPropagation();
			this._handleItemClick(segment.id, e);
		});
		return handle;
	}

	_buildDisclosureButton(segmentId, isCollapsed) {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "disclosure";
		btn.title = "Show/hide this Segment's Options";
		btn.textContent = isCollapsed ? "▸" : "▾";
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			if (isCollapsed) this._openSegmentIds.add(segmentId);
			else this._openSegmentIds.delete(segmentId);
			const node = this._getActiveSectionNode();
			if (node) this._renderSection(node);
		});
		return btn;
	}

	// Renders one <Segment> or <Option> as a positioned box at an explicit
	// {top, height} within its container (the layer lane) — the caller
	// decides that layout (closed segment spans the full lane; an open
	// segment's options each get their own row; a layer's own direct option
	// spans the full lane). extraOffsetSeconds shifts a looped copy of the
	// containing layer into place. ignoreOwnPos is for an Option inside a
	// Segment (unlike a Layer's own *direct* Option): it has no `pos` of its
	// own there, so its box sits at exactly extraOffsetSeconds (its Segment's
	// own position) rather than adding a pos this element doesn't use.
	// isRepeat marks this as one of a looping Layer's repeat-tile echoes
	// (i>=1), dimmed to distinguish it from the original (i=0) content.
	_renderTimedBox(node, info, token, kind, extraOffsetSeconds, layout, ignoreOwnPos = false, isRepeat = false, color = null) {
		const pos = (ignoreOwnPos ? 0 : readPos(node, info)) + extraOffsetSeconds;
		const srcAttr = findSrcAttribute(xmlStore.schema, node);
		const resolvedUrl = srcAttr ? resolvePlayableUrl(srcAttr.value) : null;
		const explicitLength = readLength(node, info);

		const box = document.createElement("div");
		box.className = kind === "Option" ? "timed-box option-box" : "timed-box";
		if (isRepeat) box.classList.add("loop-repeat");
		box.dataset.nodeId = node.id;
		box.style.left = `${this._timeToPx(pos, info)}px`;
		box.style.top = `${layout.top}px`;
		box.style.height = `${layout.height}px`;
		box.classList.toggle("selected", this._selectedIds.has(node.id));
		const style = this._applyBoxColors(box, this._ownColor(node) || color, this._selectedIds.has(node.id));

		const head = document.createElement("div");
		head.className = "box-head";
		box.appendChild(head);
		const label = document.createElement("span");
		label.className = "box-label";
		label.textContent = this._displayLabel(node, kind);
		box.appendChild(label);

		const commandMarks = this._buildCommandMarks(node);
		if (commandMarks) box.appendChild(commandMarks);

		const applyWidth = (seconds) => {
			box.style.width = `${Math.max(seconds * this._pxPerSecond, 4)}px`;
		};
		applyWidth(explicitLength ?? info.barDuration * FALLBACK_BOX_BARS);

		if (resolvedUrl) {
			// No canvas at all for a loop-repeat tile (isRepeat) — see the
			// matching comment in _renderWaveformOnly for why: a full
			// per-sample waveform draw for every one of potentially
			// hundreds/thousands of repeat tiles (a Layer with a short
			// loopEnd relative to the section's length) is a real,
			// reported performance problem. box.offsetWidth/offsetHeight
			// below would also force a synchronous layout read per tile,
			// on top of the draw itself — skipped along with it. The box's
			// own width (from the decode below) still resolves normally
			// either way.
			const canvas = isRepeat ? null : document.createElement("canvas");
			if (canvas) box.appendChild(canvas);
			this._decode(resolvedUrl).then((buffer) => {
				if (token !== this._renderToken || !buffer) return;
				if (explicitLength === null) applyWidth(buffer.duration);
				if (!canvas) return;
				canvas.width = Math.max(box.offsetWidth, 1);
				canvas.height = Math.max(box.offsetHeight - BOX_HEAD, 1);
				drawWaveform(canvas, buffer, style.wave);
			});
		}

		box.addEventListener("click", (e) => {
			e.stopPropagation();
			this._handleItemClick(node.id, e);
		});

		if (kind === "Option" || kind === "Segment") {
			const dragType = kind === "Option" ? OPTION_DRAG_TYPE : SEGMENT_DRAG_TYPE;
			box.draggable = true;
			box.addEventListener("dragstart", (e) => {
				e.stopPropagation();
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData(dragType, node.id);
				e.dataTransfer.setDragImage(TRANSPARENT_DRAG_IMAGE, 0, 0);
				const boxRect = box.getBoundingClientRect();
				this._dragState = { kind, nodeId: node.id, grabOffsetSeconds: (e.clientX - boxRect.left) / this._pxPerSecond };
			});
			box.addEventListener("dragend", () => {
				this._dragState = null;
			});
		}

		// A closed Segment's, or a Stinger's, own length is resizable from its
		// right edge, per Hans (2026-09-02, extended to Stinger 2026-09-15) —
		// Options aren't (their box is either read-only preview content inside
		// an open Segment, or driven by the Segment's own length when closed).
		if (kind === "Segment" || kind === "Stinger") {
			box.appendChild(this._buildLengthResizeHandle(node, info, box));
		}

		if (kind === "Segment") {
			// Double-click renames the Segment (see _startAttributeEdit) — on
			// the box itself, not just .box-label, since that span is
			// pointer-events:none (see its CSS). stopPropagation keeps this
			// from also bubbling to the lane's own dblclick, which sets this
			// Layer's loopEnd (see _buildLayerLane) — per Hans (2026-09-03).
			box.addEventListener("dblclick", (e) => {
				e.stopPropagation();
				// _handleItemClick's selectNode() triggers a full, synchronous
				// _renderSection() (see _buildLayerLabel's own dblclick for the
				// full explanation) — `box` itself is stale by the time this
				// returns, so re-query the freshly-rendered one by node id
				// instead of searching inside the detached old one. Bug per
				// Hans (2026-09-14).
				this._handleItemClick(node.id, e, { reveal: true });
				const freshBox = this.shadowRoot.querySelector(`.timed-box[data-node-id="${node.id}"]`);
				const labelEl = freshBox?.querySelector(".box-label");
				if (!labelEl) return;
				this._startAttributeEdit(labelEl, node, "label", () => {
					const rebuilt = document.createElement("span");
					rebuilt.className = "box-label";
					rebuilt.textContent = this._displayLabel(node, kind);
					return rebuilt;
				}, "box-label-input", node.attributes.id || node.tagName);
			});
		}

		this._wireBoxDropTarget(box, node, kind, info);

		return box;
	}

	// A grip at a closed Segment's, or a Stinger's, right edge — drag to
	// change its own `length` (a musical fraction, e.g. "2/4"/"3/8"/"7/16" —
	// see secondsToLengthFractionString), snapped to the same beat grid other
	// drags use (see _buildLoopArea).
	// Positioned via CSS right:0 so it tracks the box's current width even
	// when that width was grown after the fact to fit nested Options
	// (_renderSegmentBox's own post-hoc width bump). Per Hans (2026-09-02,
	// extended to Stinger 2026-09-15) — `node` is generic (only ever a
	// Segment or Stinger here), both share the same `length` attribute.
	_buildLengthResizeHandle(node, info, box) {
		const handle = document.createElement("div");
		handle.className = "length-resize-handle";
		handle.title = `Drag to change this ${node.tagName}'s length`;
		// The parent box is itself draggable (native HTML5 DnD, for moving
		// the whole Segment/Stinger) — without this, a mousedown here would be
		// picked up as the start of *that* drag instead of this one.
		handle.draggable = false;
		handle.addEventListener("click", (e) => e.stopPropagation());

		handle.addEventListener("pointerdown", (e) => {
			e.preventDefault();
			e.stopPropagation();
			try {
				handle.setPointerCapture(e.pointerId);
			} catch {}
			const gridBeats = this._effectiveGridBeats(info) || 1;
			let pendingSeconds = parseFloat(box.style.width) / this._pxPerSecond;

			const onMove = (moveEvt) => {
				const boxRect = box.getBoundingClientRect();
				const rawSeconds = (moveEvt.clientX - boxRect.left) / this._pxPerSecond;
				const beatCount = Math.max(1, Math.round(rawSeconds / info.beatDuration / gridBeats) * gridBeats);
				pendingSeconds = Math.max(info.beatDuration * gridBeats, beatCount * info.beatDuration);
				box.style.width = `${pendingSeconds * this._pxPerSecond}px`;
			};
			const onUp = () => {
				handle.removeEventListener("pointermove", onMove);
				handle.removeEventListener("pointerup", onUp);
				const nodeNow = ops.findNodeById(xmlStore.root, node.id);
				if (nodeNow) {
					xmlStore.updateAttributes(node.id, { ...nodeNow.attributes, length: secondsToLengthFractionString(pendingSeconds, info, gridBeats) });
				}
			};
			handle.addEventListener("pointermove", onMove);
			handle.addEventListener("pointerup", onUp);
		});

		return handle;
	}

	// True for anything that resolves to a playable audio file on drop: a
	// file already in the VFS (dragged from File Manager), or a real OS-level
	// file drag (straight out of Finder) — see NATIVE_FILE_DRAG_TYPE.
	_isFileDrag(types) {
		return types.includes(VFS_FILE_DRAG_TYPE) || types.includes(NATIVE_FILE_DRAG_TYPE);
	}

	// Resolves a drop's dataTransfer to an ARRAY of VFS file ids — every one
	// of them, not just the first, per Hans (2026-09-15): a multi-selection
	// dragged out of File Manager (see getDraggedFileIds) should all land
	// together, not just whichever happened to be first. Only callable at
	// drop time (a native file drag's actual FileList isn't readable during
	// dragover). Files already in the VFS just return their ids (folders
	// filtered out — dropping one onto a Section preview target has nothing
	// meaningful to do); a real OS file (or a batch of them, or a .zip) gets
	// added to the VFS first — exactly what dropping it directly onto File
	// Manager would do — then treated the same as if it had already been
	// there. A .zip is only imported, never included in the returned list
	// (it has no single "this is the dropped file" to place here).
	async _resolveDroppedFileIds(dataTransfer) {
		const existingIds = getDraggedFileIds(dataTransfer).filter((id) => vfs.getNode(id)?.type === "file");
		if (existingIds.length > 0) return existingIds;

		const uploadedIds = [];
		for (const file of dataTransfer.files) {
			if (file.name.toLowerCase().endsWith(".zip")) {
				await importZip(vfs, ROOT_ID, file);
				continue;
			}
			const node = vfs.uploadFile(ROOT_ID, file);
			uploadedIds.push(node.id);
		}
		return uploadedIds;
	}

	// Strips a file's extension for use as an auto-generated `label` — per
	// Hans (2026-09-15): dropping one or more files onto a <Segment>/<Layer>/
	// <Stinger>/<Option> writes the (first) file's own name, sans extension,
	// as that element's `label`.
	_labelFromFileName(fileNode) {
		const dot = fileNode.name.lastIndexOf(".");
		return dot > 0 ? fileNode.name.slice(0, dot) : fileNode.name;
	}

	_setLabel(nodeId, label) {
		const node = ops.findNodeById(xmlStore.root, nodeId);
		if (!node) return;
		xmlStore.updateAttributes(nodeId, { ...node.attributes, label });
	}

	// Only a <Layer> uses this softer form (see _createSegmentWithOptions) —
	// per Hans, it's a longer-lived container a user drops into repeatedly
	// over a session, unlike the Segment/Options a single drop actually
	// creates (always freshly labeled), so it shouldn't get renamed out from
	// under whatever identity it already has.
	_setLabelIfUnset(nodeId, label) {
		const node = ops.findNodeById(xmlStore.root, nodeId);
		if (!node || node.attributes.label !== undefined) return;
		xmlStore.updateAttributes(nodeId, { ...node.attributes, label });
	}

	// A Segment-without-options or an Option accepts a drop directly on it:
	// a file replaces its src; a dragged Option reparents alongside it
	// (same segment if `node` is an Option, or into `node` itself if it's a
	// bare Segment). stopPropagation keeps the lane's own "empty space"
	// handler (which creates a brand new Segment) from also firing. A
	// dragged Segment isn't handled here — it bubbles up to the lane, which
	// treats a drop anywhere on it (including on top of another box) as
	// "move to this x position".
	_wireBoxDropTarget(box, node, kind, info) {
		const isAcceptable = (types) => this._isFileDrag(types) || types.includes(OPTION_DRAG_TYPE);

		box.addEventListener("dragover", (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			e.stopPropagation();
			e.dataTransfer.dropEffect = this._isFileDrag(types) ? "copy" : "move";
			box.classList.add("drop-active");
		});
		box.addEventListener("dragleave", () => box.classList.remove("drop-active"));
		box.addEventListener("drop", async (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			e.stopPropagation();
			box.classList.remove("drop-active");

			if (this._isFileDrag(types)) {
				const fileIds = await this._resolveDroppedFileIds(e.dataTransfer);
				if (fileIds.length === 0) return;
				if (node.tagName === "Segment" || node.tagName === "Stinger") this._addOptionsToContainer(node.id, fileIds);
				else this._replaceBoxSrc(node.id, fileIds[0]);
				return;
			}

			const draggedOptionId = e.dataTransfer.getData(OPTION_DRAG_TYPE);
			if (!draggedOptionId || draggedOptionId === node.id) return;
			// Dropped on an Option -> insert just before it, in that Option's
			// Segment (this is what makes reordering within a Segment work,
			// not just moving an Option to a different one). Dropped on a
			// bare Segment (no Options) -> become its child.
			const targetParentId = kind === "Option" ? node.parent : node.id;
			const insertIndex = kind === "Option" ? this._insertIndexBefore(targetParentId, node.id, draggedOptionId) : undefined;
			xmlStore.reparentNode(draggedOptionId, targetParentId, insertIndex);
		});
	}

	// Index to pass to xmlStore.reparentNode so the dragged node lands
	// immediately before `targetId` within `parentId`'s children — accounting
	// for the fact that reparentNode removes the dragged node from the tree
	// (shifting later indices down by one) before reinserting it, which
	// matters when both nodes already share the same parent (a same-Segment
	// reorder).
	_insertIndexBefore(parentId, targetId, draggedId) {
		const parent = ops.findNodeById(xmlStore.root, parentId);
		if (!parent) return undefined;
		const rawIndex = parent.children.findIndex((c) => c.id === targetId);
		if (rawIndex === -1) return undefined;
		const draggedIndex = parent.children.findIndex((c) => c.id === draggedId);
		return draggedIndex !== -1 && draggedIndex < rawIndex ? rawIndex - 1 : rawIndex;
	}

	// Target is always an <Option> here (see _wireBoxDropTarget: a Segment/
	// Stinger box goes to _addOptionsToContainer instead) — only the first
	// dropped file is used, an Option has exactly one src of its own. Also
	// sets `label` from that file's name, per Hans (2026-09-15) — unconditionally,
	// same as every other single-element drop target (Segment/Stinger/Option).
	_replaceBoxSrc(nodeId, fileId) {
		const fileNode = vfs.getNode(fileId);
		if (!fileNode || fileNode.type !== "file") return;
		const exportPath = vfs.getExportPath(fileNode.id);
		const node = ops.findNodeById(xmlStore.root, nodeId);
		if (!node) return;
		const existing = findSrcAttribute(xmlStore.schema, node);
		const attrName = existing?.attrName || getSchemaSrcAttributeName(xmlStore.schema, node.tagName) || "src";
		xmlStore.updateAttributes(nodeId, { ...node.attributes, [attrName]: exportPath, label: this._labelFromFileName(fileNode) });
	}

	// Dropping one or more files onto a <Segment> or <Stinger> box adds each
	// as a new <Option> child instead of overwriting the container's own src
	// attribute — per Hans (2026-09-03, extended to multiple files and to set
	// labels 2026-09-15). A container that already had its own src (the
	// "just one Option's worth of audio" shorthand) gets that promoted to a
	// real <Option> first, so the audio it already had isn't silently
	// discarded — it ends up as the earliest Option, the newly dropped
	// file(s) after it, in drop order. This is specific to the Section
	// preview: dropping a file on a <Segment> row in the XML editor's tree
	// (wa-xml-tree.js) stays a plain src set there, per Hans.
	//
	// Each new Option gets its own file's name as `label`; the container
	// itself gets the *first* file's name, unconditionally (same as every
	// other direct drop target here) — unlike a <Layer> (see
	// _createSegmentWithOptions's _setLabelIfUnset), a Segment/Stinger drop
	// target isn't a longer-lived container the same way, so there's nothing
	// to protect by leaving an existing label alone.
	_addOptionsToContainer(containerId, fileIds) {
		const fileNodes = fileIds.map((id) => vfs.getNode(id)).filter((n) => n && n.type === "file");
		if (fileNodes.length === 0) return;
		const containerNode = ops.findNodeById(xmlStore.root, containerId);
		if (!containerNode) return;
		const optionSrcAttr = getSchemaSrcAttributeName(xmlStore.schema, "Option") || "src";
		const containerSrcAttr = getSchemaSrcAttributeName(xmlStore.schema, containerNode.tagName) || "src";
		const existingSrc = containerNode.attributes[containerSrcAttr];
		if (existingSrc !== undefined) {
			const next = { ...containerNode.attributes };
			delete next[containerSrcAttr];
			xmlStore.updateAttributes(containerId, next);
			xmlStore.insertNewChild(containerId, "Option", { [optionSrcAttr]: existingSrc });
		}
		fileNodes.forEach((fileNode) => {
			xmlStore.insertNewChild(containerId, "Option", {
				[optionSrcAttr]: vfs.getExportPath(fileNode.id),
				label: this._labelFromFileName(fileNode)
			});
		});
		this._setLabel(containerId, this._labelFromFileName(fileNodes[0]));
	}

	// Layer background (not hitting an existing Segment/Option box): a
	// dropped file creates a brand-new <Segment><Option src="..."/></Segment>
	// at the (quantized) drop position; a dragged Option gets reparented into
	// a brand-new Segment there instead, losing its own old pos (position="0"
	// relative to the new segment, i.e. omitted, means "right at its start");
	// a dragged Segment is repositioned (dropped on its own Layer) or moved
	// here entirely (dropped on a different Layer) via _moveSegment. A ghost
	// frame previews where/how-wide the resulting Segment will be, live,
	// throughout the drag.
	_wireLaneDropTarget(lane, layer, info, ghost) {
		const isAcceptable = (types) => this._isFileDrag(types) || types.includes(OPTION_DRAG_TYPE) || types.includes(SEGMENT_DRAG_TYPE);

		lane.addEventListener("dragover", (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = this._isFileDrag(types) ? "copy" : "move";
			lane.classList.add("drop-active");
			this._showGhost(ghost, e, lane, info);
		});
		lane.addEventListener("dragleave", (e) => {
			if (e.target !== lane) return;
			lane.classList.remove("drop-active");
			this._hideGhost(ghost);
		});
		lane.addEventListener("drop", async (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			lane.classList.remove("drop-active");
			this._hideGhost(ghost);

			const posString = this._dropPositionString(e, lane, info);

			const draggedSegmentId = e.dataTransfer.getData(SEGMENT_DRAG_TYPE);
			if (draggedSegmentId) {
				this._moveSegment(draggedSegmentId, layer.id, posString);
				return;
			}

			if (this._isFileDrag(types)) {
				const fileIds = await this._resolveDroppedFileIds(e.dataTransfer);
				if (fileIds.length > 0) await this._createSegmentWithOptions(layer.id, posString, fileIds, info);
				return;
			}

			const draggedOptionId = e.dataTransfer.getData(OPTION_DRAG_TYPE);
			if (!draggedOptionId) return;
			const segment = xmlStore.insertNewChild(layer.id, "Segment", { pos: posString });
			xmlStore.reparentNode(draggedOptionId, segment.id);
			this._stripPos(draggedOptionId);
		});
	}

	// Shared by _stingerDropPositionString/_stingerDropDelayString below: the
	// raw (unformatted) offset in seconds from anchorSeconds (the Stinger's
	// own resolved position, e.g. basePos for an existing Stinger) to
	// wherever the cursor is — relative, not absolute, matching how an
	// Option's own offset already stacks on top of its Stinger's anchor
	// everywhere else in this file. No pre-roll clamp here — a Stinger's own
	// pos legitimately extends earlier than its anchor (e.g. a leadin), so
	// nothing here should cut that off.
	_stingerDropOffsetSeconds(e, referenceEl, anchorSeconds, info) {
		const rect = referenceEl.getBoundingClientRect();
		const rawSeconds = this._pxToTime(e.clientX - rect.left + referenceEl.scrollLeft, info);
		return rawSeconds - anchorSeconds;
	}

	// Like _dropPositionString, but for a drop onto a Stinger's own row —
	// used for the Stinger's own `pos` and for the drag-preview ghost
	// (always pos-shaped, even for an Option — the ghost is purely visual
	// and never written to the XML). Unlike _dropPositionString there's no
	// grab-offset case (nothing is ever "re-grabbed" mid-drop here).
	_stingerDropPositionString(e, referenceEl, anchorSeconds, info) {
		return secondsToPosString(this._stingerDropOffsetSeconds(e, referenceEl, anchorSeconds, info), info, this._effectiveGridBeats(info));
	}

	// Like _stingerDropPositionString, but for a file/Option dropped onto an
	// existing Stinger's lane, which creates/repositions an <Option> — those
	// write `delay` (a signed musical fraction), not `pos`, per Hans
	// (2026-09-10).
	_stingerDropDelayString(e, referenceEl, anchorSeconds, info) {
		return secondsToDelayFractionString(this._stingerDropOffsetSeconds(e, referenceEl, anchorSeconds, info), info, this._effectiveGridBeats(info));
	}

	_dropPositionString(e, referenceEl, info) {
		const rect = referenceEl.getBoundingClientRect();
		// Repositioning an existing Option/Segment (this._dragState set) keeps
		// the same offset from the cursor that existed when it was grabbed,
		// rather than snapping its left edge under the cursor — which is only
		// correct for creating a brand-new box (a file drag, or an Option
		// dropped somewhere new), where there's no prior grab point at all.
		const grabOffsetSeconds = this._dragState?.grabOffsetSeconds ?? 0;
		const rawSeconds = this._pxToTime(e.clientX - rect.left + referenceEl.scrollLeft, info) - grabOffsetSeconds;
		// A Segment can legitimately start before bar 1 (an upbeat for the
		// whole Layer) — clamp only to the pre-roll reserve, not to 0.
		const seconds = Math.max(-info.barDuration * PRE_ROLL_BARS, rawSeconds);
		return secondsToPosString(seconds, info, this._effectiveGridBeats(info));
	}

	// Width (in seconds) the ghost preview — and the real Segment that would
	// actually get created/moved right now — should show: an in-progress
	// Option/Segment drag keeps its own existing length (so the preview
	// matches what dropping it will really look like); a file dragged from
	// File Manager (vfsDragState, published by wa-file-manager since
	// dataTransfer's real data isn't readable until drop) uses that file's
	// actual decoded duration once available. A real OS/Finder file drag has
	// no way to know its duration before drop at all — browsers don't expose
	// dragged file content until then — so it (like anything not yet decoded)
	// falls back to the same default a brand-new Segment gets.
	_ghostWidthSeconds(info) {
		if (this._dragState) {
			const dragged = ops.findNodeById(xmlStore.root, this._dragState.nodeId);
			const len = dragged ? readLength(dragged, info) : null;
			if (len !== null) return len;
		} else if (vfsDragState.fileId) {
			const fileNode = vfs.getNode(vfsDragState.fileId);
			const url = fileNode && fileNode.type === "file" ? fileNode.sessionUrl : null;
			if (url) {
				this._decode(url); // ensures a decode is at least in flight/cached
				const resolved = this._resolvedBuffers.get(url);
				if (resolved) return resolved.duration;
			}
		}
		return info.barDuration * FALLBACK_BOX_BARS;
	}

	// Position the ghost using the exact same quantize-then-format-then-parse
	// round trip _dropPositionString/a real drop would use, so the preview
	// can never drift from where the Segment will actually land.
	_showGhost(ghost, e, referenceEl, info) {
		if (!ghost) return;
		const seconds = parsePosition(this._dropPositionString(e, referenceEl, info), info);
		ghost.style.left = `${this._timeToPx(seconds, info)}px`;
		ghost.style.width = `${Math.max(this._ghostWidthSeconds(info) * this._pxPerSecond, 4)}px`;
		ghost.style.display = "block";
	}

	_hideGhost(ghost) {
		if (ghost) ghost.style.display = "none";
	}

	// Repositions a Segment (horizontal drag) and/or moves it to a different
	// Layer (vertical drag) — both are just "set its pos, and its parent if
	// that changed", so one drop handler covers both per the same drag
	// gesture. A no-op drop (same Layer, same quantized position) skips the
	// edit entirely rather than firing a pointless "change".
	_moveSegment(segmentId, targetLayerId, posString) {
		const segment = ops.findNodeById(xmlStore.root, segmentId);
		if (!segment) return;
		if (segment.parent === targetLayerId && segment.attributes.pos === posString) return;
		if (segment.parent !== targetLayerId) {
			xmlStore.reparentNode(segmentId, targetLayerId);
		}
		xmlStore.updateAttributes(segmentId, { ...segment.attributes, pos: posString });
	}

	// Each Option is left without its own explicit length, so it always
	// plays/renders at its real decoded duration — any part of that beyond
	// the Segment's own (quantized) length is what naturally shows as a tail
	// past the Segment's box (see _renderNestedOption/_renderTimedBox). The
	// Segment itself gets quantizeDroppedFileLength's rounded length from
	// the *longest* of the dropped files' decoded durations, per Hans
	// (2026-09-16) — so a short file dropped alongside a longer one never
	// gets truncated to the short one's length. If every file fails to
	// decode, the Segment is left without an explicit length too and just
	// falls back to the usual 1-bar placeholder width. Per Hans (2026-09-15,
	// extended from one file to several — see _addOptionsToContainer for the
	// label-setting this delegates to).
	async _createSegmentWithOptions(layerId, posString, fileIds, info) {
		const fileNodes = fileIds.map((id) => vfs.getNode(id)).filter((n) => n && n.type === "file");
		if (fileNodes.length === 0) return;
		const segment = xmlStore.insertNewChild(layerId, "Segment", { pos: posString });
		this._addOptionsToContainer(segment.id, fileNodes.map((n) => n.id));
		// A Layer is a longer-lived container across many drops over a
		// session, unlike the Segment/Options just created above (always
		// freshly labeled) — only give it a label if it doesn't already have
		// one of its own. Per Hans (2026-09-15).
		this._setLabelIfUnset(layerId, this._labelFromFileName(fileNodes[0]));

		const buffers = await Promise.all(fileNodes.map((n) => this._decode(n.sessionUrl)));
		const longestDuration = buffers.reduce((max, buffer) => (buffer && buffer.duration > max ? buffer.duration : max), 0);
		if (longestDuration === 0) return;
		const quantizedSeconds = quantizeDroppedFileLength(longestDuration, info);
		const segmentNow = ops.findNodeById(xmlStore.root, segment.id);
		if (segmentNow) {
			xmlStore.updateAttributes(segment.id, { ...segmentNow.attributes, length: secondsToLengthString(quantizedSeconds) });
		}
	}

	// Resets a dragged Option's own position now that it's landed in a new
	// container — strips whichever of `pos`/`delay` it's actually carrying,
	// since which one encodes "position" depends on the container it came
	// from: a Layer/Segment Option uses `pos`, a Stinger's own Option uses
	// `delay` (per Hans, 2026-09-10). Stripping both unconditionally means
	// this stays correct regardless of source, and never leaves a stale
	// `delay` behind to be misread as an actual playback delay in the new
	// (non-Stinger) context, where `delay` means something else entirely.
	_stripPos(nodeId) {
		const node = ops.findNodeById(xmlStore.root, nodeId);
		if (!node || (node.attributes.pos === undefined && node.attributes.delay === undefined)) return;
		const next = { ...node.attributes };
		delete next.pos;
		delete next.delay;
		xmlStore.updateAttributes(nodeId, next);
	}

	_clearSelection() {
		if (this._selectedIds.size === 0) return;
		this._selectedIds.clear();
		this._updateSelectionHighlight();
	}

	// Thin strips between (and above/below) layer rows — dropping a file, a
	// dragged Option, or a dragged Segment here creates a whole new <Layer>
	// at that vertical spot, with a new (or moved) Segment at the (quantized)
	// horizontal drop position. The strip below the very last real Layer is
	// special-cased ("isLast"): while something valid hovers over it, it
	// grows to a full row and gets a faint border + "Layer" label, previewing
	// the Layer that dropping now would create, instead of staying a
	// barely-visible sliver the way the above/between strips do.
	_buildDropZone(sectionNode, layers, zoneIndex, info, totalWidth, filler, compositionNode = null) {
		const isLast = zoneIndex === layers.length;
		// The section's very first (only) row reserves full row height
		// permanently, not just while something's being dragged over it —
		// same reserved-space rule as the Stinger area's own empty state
		// (see _buildStingerEmptyDropzone), per Hans.
		const isOnlyRow = isLast && layers.length === 0;
		const zone = document.createElement("div");
		zone.className = isOnlyRow ? "dropzone preview-layer" : "dropzone";
		zone.style.minWidth = `${totalWidth}px`;
		zone.style.height = `${isOnlyRow ? this._rowHeight : DROPZONE_HEIGHT}px`;

		const ghost = document.createElement("div");
		ghost.className = "segment-ghost";
		zone.appendChild(ghost);

		// The gap above a Layer holds that Layer's loop area
		if (!isLast) zone.appendChild(this._buildLoopArea(layers[zoneIndex], sectionNode, compositionNode, info, zone, layers));

		if (isLast) filler.textContent = "Layer";
		if (isOnlyRow) filler.classList.add("preview-layer");

		const isAcceptable = (types) => this._isFileDrag(types) || types.includes(OPTION_DRAG_TYPE) || types.includes(SEGMENT_DRAG_TYPE);

		const setPreviewLayerActive = (active) => {
			if (!isLast) return;
			const expanded = active || isOnlyRow;
			zone.classList.toggle("preview-layer", expanded);
			filler.classList.toggle("preview-layer", expanded);
			zone.style.height = `${expanded ? this._rowHeight : DROPZONE_HEIGHT}px`;
		};

		zone.addEventListener("dragover", (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = this._isFileDrag(types) ? "copy" : "move";
			zone.classList.add("drop-active");
			setPreviewLayerActive(true);
			ghost.style.top = "2px";
			ghost.style.height = `${zone.clientHeight - 4}px`;
			this._showGhost(ghost, e, zone, info);
		});
		zone.addEventListener("dragleave", (e) => {
			if (e.target !== zone) return;
			zone.classList.remove("drop-active");
			setPreviewLayerActive(false);
			this._hideGhost(ghost);
		});
		zone.addEventListener("drop", async (e) => {
			const types = e.dataTransfer.types;
			if (!isAcceptable(types)) return;
			e.preventDefault();
			zone.classList.remove("drop-active");
			setPreviewLayerActive(false);
			this._hideGhost(ghost);

			const posString = this._dropPositionString(e, zone, info);
			const insertIndex = this._layerInsertIndex(sectionNode, layers, zoneIndex);

			const draggedSegmentId = e.dataTransfer.getData(SEGMENT_DRAG_TYPE);
			const draggedOptionId = e.dataTransfer.getData(OPTION_DRAG_TYPE);
			const fileIds = this._isFileDrag(types) ? await this._resolveDroppedFileIds(e.dataTransfer) : [];
			if (!draggedSegmentId && !draggedOptionId && fileIds.length === 0) return; // e.g. a zip-only native drop

			const newLayer = xmlStore.insertNewChild(sectionNode.id, "Layer", {}, insertIndex);
			if (draggedSegmentId) {
				this._moveSegment(draggedSegmentId, newLayer.id, posString);
				return;
			}
			if (fileIds.length > 0) {
				await this._createSegmentWithOptions(newLayer.id, posString, fileIds, info);
				return;
			}
			const segment = xmlStore.insertNewChild(newLayer.id, "Segment", { pos: posString });
			xmlStore.reparentNode(draggedOptionId, segment.id);
			this._stripPos(draggedOptionId);
		});

		return zone;
	}

	_buildDropZoneFiller() {
		const filler = document.createElement("div");
		filler.className = "dropzone-filler";
		return filler;
	}

	_layerInsertIndex(sectionNode, layers, zoneIndex) {
		if (layers.length === 0) return sectionNode.children.length;
		if (zoneIndex === 0) return sectionNode.children.findIndex((c) => c.id === layers[0].id);
		const prevLayer = layers[zoneIndex - 1];
		return sectionNode.children.findIndex((c) => c.id === prevLayer.id) + 1;
	}

	_decode(url) {
		if (!this._bufferCache.has(url)) {
			this._bufferCache.set(
				url,
				decodeAudioBuffer(url, bridge.audioContext)
					.then((buffer) => {
						this._resolvedBuffers.set(url, buffer);
						return buffer;
					})
					.catch((err) => {
						console.warn("Section view: could not decode", url, err);
						return null;
					})
			);
		}
		return this._bufferCache.get(url);
	}
}

customElements.define("wa-section-view", WaSectionView);
