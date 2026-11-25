// Tests of the pure part of the video sound routing (js/waxml-integration/sound-node.js).
//   node scripts/test-video-sound.mjs
import assert from "node:assert/strict";
import { elementKey, findSoundNode, soundNodeIndex, soundSupported } from "../js/waxml-integration/sound-node.js";

let failures = 0;
function test(name, fn) {
	try {
		fn();
		console.log(`ok   ${name}`);
	} catch (err) {
		failures++;
		console.log(`FAIL ${name}\n     ${err.message}`);
	}
}

const node = (tagName, attributes = {}, children = []) => ({ tagName, attributes, children });
const SCHEMA = { elements: { MediaElementAudioSourceNode: {} } };

test("elementKey drops the # and blanks", () => {
	assert.equal(elementKey("#video"), "video");
	assert.equal(elementKey(" video "), "video");
	assert.equal(elementKey(undefined), "");
});

test("findSoundNode finds the node at the root and deep inside a Mixer", () => {
	const top = node("Waxml", {}, [node("Var"), node("MediaElementAudioSourceNode", { element: "#video" })]);
	assert.equal(findSoundNode(top).attributes.element, "#video");
	const deep = node("Waxml", {}, [node("Mixer", {}, [node("Channel", {}, [node("MediaElementAudioSourceNode", { element: "video" })])])]);
	assert.ok(findSoundNode(deep));
});

test("findSoundNode ignores other elements and other targets", () => {
	const other = node("Waxml", {}, [node("MediaElementAudioSourceNode", { element: "#intro" }), node("MediaStreamAudioSourceNode", { element: "#video" })]);
	assert.equal(findSoundNode(other), null);
	assert.equal(findSoundNode(other, "intro").attributes.element, "#intro");
	assert.equal(findSoundNode(null), null);
});

test("soundNodeIndex is the end of the root's children", () => {
	assert.equal(soundNodeIndex(node("Waxml", {}, [node("Var"), node("Var")])), 2);
	assert.equal(soundNodeIndex(null), 0);
});

test("support needs both the engine's Map and the schema's element", () => {
	assert.equal(soundSupported({ mediaElements: new Map() }, SCHEMA), true);
	assert.equal(soundSupported({}, SCHEMA), false);
	assert.equal(soundSupported({ mediaElements: new Map() }, { elements: {} }), false);
	assert.equal(soundSupported({ mediaElements: {} }, SCHEMA), false);
	assert.equal(soundSupported(undefined, null), false);
});

if (failures) {
	console.log(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nall passed");
