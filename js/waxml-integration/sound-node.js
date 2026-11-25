// The pure part of video-sound.js (no DOM, no store), so that it can be tested in Node:
//   node scripts/test-video-sound.mjs

export const SOUND_ELEMENT = "MediaElementAudioSourceNode";
export const VIDEO_KEY = "video";

// The name an `element` attribute points at: "#video" and "video" both mean "video".
export function elementKey(value) {
	return String(value ?? "").trim().replace(/^#/, "");
}

// The first <MediaElementAudioSourceNode> anywhere in the tree (a Mixer may hold one too)
// whose `element` points at `key`, or null.
export function findSoundNode(root, key = VIDEO_KEY) {
	if (!root) return null;
	if (root.tagName === SOUND_ELEMENT && elementKey(root.attributes?.element) === key) return root;
	for (const child of root.children || []) {
		const found = findSoundNode(child, key);
		if (found) return found;
	}
	return null;
}

// Where a new source goes among the root's children: at the end.
export function soundNodeIndex(root) {
	return root?.children?.length ?? 0;
}

// Whether the engine and the schema both know the element. The engine says so by owning a
// `mediaElements` Map (see docs/waxml-audio-sources-spec.md).
export function soundSupported(waxml, schema) {
	return waxml?.mediaElements instanceof Map && !!schema?.elements?.[SOUND_ELEMENT];
}
