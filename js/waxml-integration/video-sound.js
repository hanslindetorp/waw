// The sound of the Video input in the WAXML audio graph.
//
// waxml.js can take a media element's sound into the graph (<MediaElementAudioSourceNode
// element="#video"/>, with the element handed over in `waxml.mediaElements` — see
// docs/waxml-audio-sources-spec.md). It is not built yet, so this is inert until the engine
// owns that Map and the schema knows the element: the video then plays as it always has.
//
// With it: the <video> is registered under "video", and when its sound is on and the document
// has no element pointing at it, one is added at the root. The speaker button mutes the
// <video> itself, which silences the graph too. The microphone is not involved at all.

import { xmlStore } from "../xml-editor/xml-store.js";
import { SOUND_ELEMENT, VIDEO_KEY, findSoundNode, soundNodeIndex, soundSupported } from "./sound-node.js";

export function videoSoundSupported() {
	return soundSupported(window.waxml, xmlStore.schema);
}

// Hands `videoEl` to the engine and, when `sound` is on, makes sure the document routes it.
// Returns true when the graph carries the sound (so the caller may leave playing to it).
export function attachVideoSound(videoEl, sound) {
	if (!videoSoundSupported()) return false;
	window.waxml.mediaElements.set(VIDEO_KEY, videoEl);
	if (sound) ensureVideoSoundNode();
	return true;
}

// Takes the video back when it is removed. The node in the document stays — with no element
// the engine leaves it silent.
export function detachVideoSound(videoEl) {
	if (window.waxml?.mediaElements?.get?.(VIDEO_KEY) === videoEl) window.waxml.mediaElements.delete(VIDEO_KEY);
}

export function ensureVideoSoundNode() {
	const root = xmlStore.root;
	if (!root || findSoundNode(root)) return null;
	// A structural edit: the graph is reloaded shortly after (player-store.js).
	return xmlStore.insertNewChild(root.id, SOUND_ELEMENT, { id: VIDEO_KEY, element: `#${VIDEO_KEY}` }, soundNodeIndex(root), { select: false });
}

// Called when the transport starts (a click): the engine's AudioContext must be awake or the
// video, whose sound only goes through the graph now, is silent.
export function wakeAudio() {
	try {
		if (videoSoundSupported() && window.waxml.mediaElements.has(VIDEO_KEY)) window.waxml.init();
	} catch (err) {
		console.warn("Could not start the audio engine:", err);
	}
}
