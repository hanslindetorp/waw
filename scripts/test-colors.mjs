// Tests of the colours of the Section preview (js/utils/colors.js).
//   node scripts/test-colors.mjs
import assert from "node:assert/strict";
import { REGION_PALETTE, hexToRgb, isHexColor, isLight, luminance, mix, pickColor, regionStyle, rgbToHex } from "../js/utils/colors.js";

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

test("hex and rgb convert both ways", () => {
	assert.deepEqual(hexToRgb("#ff8000"), [255, 128, 0]);
	assert.equal(rgbToHex([255, 128, 0]), "#ff8000");
	assert.equal(rgbToHex([300, -5, 0.4]), "#ff0000");
});

test("only #rrggbb counts as a colour", () => {
	assert.equal(isHexColor("#4fa3ff"), true);
	assert.equal(isHexColor("#4FA3FF"), true);
	assert.equal(isHexColor("#4fa"), false);
	assert.equal(isHexColor("red"), false);
	assert.equal(isHexColor(undefined), false);
});

test("black and white are the extremes of luminance", () => {
	assert.equal(luminance("#000000"), 0);
	assert.ok(Math.abs(luminance("#ffffff") - 1) < 1e-9);
});

test("light regions get a black waveform and dark ones a white", () => {
	assert.equal(regionStyle("#e3c53a").wave, "#000000"); // yellow
	assert.equal(regionStyle("#b4b4b4").wave, "#000000"); // grey
	assert.equal(regionStyle("#2f4f7f").wave, "#ffffff"); // navy
	assert.equal(regionStyle("#4b44c9").wave, "#ffffff"); // indigo
	assert.equal(regionStyle("#7a5c3b").wave, "#ffffff"); // brown
});

test("the name is as readable as the waveform", () => {
	for (const hex of REGION_PALETTE) {
		const s = regionStyle(hex);
		assert.equal(s.fg, s.wave);
		const sel = regionStyle(hex, true);
		assert.equal(sel.fg, sel.wave);
	}
});

test("the palette has both kinds, so that both waveforms occur", () => {
	const light = REGION_PALETTE.filter(isLight).length;
	assert.ok(light >= 4 && light <= REGION_PALETTE.length - 4, `${light} light of ${REGION_PALETTE.length}`);
});

test("a selected region is lighter than an unselected one", () => {
	for (const hex of REGION_PALETTE) assert.ok(luminance(regionStyle(hex, true).fill) > luminance(regionStyle(hex).fill));
});

test("a bad colour falls back instead of throwing", () => {
	assert.equal(regionStyle("nonsense").fill, REGION_PALETTE[7]);
	assert.equal(regionStyle(undefined).fill, REGION_PALETTE[7]);
});

test("mix goes from the first to the second colour", () => {
	assert.equal(mix("#000000", "#ffffff", 0), "#000000");
	assert.equal(mix("#000000", "#ffffff", 1), "#ffffff");
	assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});

test("a new track gets a colour that its siblings do not have", () => {
	const used = REGION_PALETTE.slice(0, 15);
	for (let i = 0; i < 20; i++) assert.equal(pickColor(used), REGION_PALETTE[15]);
});

test("the choice is random among the free colours", () => {
	assert.equal(pickColor([], () => 0), REGION_PALETTE[0]);
	assert.equal(pickColor([], () => 0.999999), REGION_PALETTE[REGION_PALETTE.length - 1]);
	assert.equal(pickColor([REGION_PALETTE[0]], () => 0), REGION_PALETTE[1]);
	const seen = new Set();
	for (let i = 0; i < 200; i++) seen.add(pickColor([]));
	assert.ok(seen.size > 8, `only ${seen.size} different colours in 200 draws`);
});

test("with every colour taken it still gives one", () => {
	assert.ok(REGION_PALETTE.includes(pickColor(REGION_PALETTE)));
});

test("upper case in a saved colour is still recognised as taken", () => {
	assert.notEqual(pickColor([REGION_PALETTE[0].toUpperCase()], () => 0), REGION_PALETTE[0]);
});

if (failures) {
	console.log(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nall passed");
