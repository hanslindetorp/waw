// Tests of the colours of the Section preview (js/utils/colors.js).
//   node scripts/test-colors.mjs
import assert from "node:assert/strict";
import { FALLBACK_COLOR, MIN_COLOR_DISTANCE, REGION_PALETTE, colorDistance, hexToRgb, isHexColor, isLight, luminance, mix, pickColor, regionStyle, rgbToHex } from "../js/utils/colors.js";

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
	assert.equal(regionStyle("#c9aa66").wave, "#000000"); // ochre
	assert.equal(regionStyle("#b6b1a6").wave, "#000000"); // stone
	assert.equal(regionStyle("#3f567a").wave, "#ffffff"); // navy
	assert.equal(regionStyle("#7e4d6d").wave, "#ffffff"); // plum
	assert.equal(regionStyle("#8b6b4e").wave, "#ffffff"); // brown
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
	assert.equal(regionStyle("nonsense").fill, FALLBACK_COLOR);
	assert.equal(regionStyle(undefined).fill, FALLBACK_COLOR);
});

test("mix goes from the first to the second colour", () => {
	assert.equal(mix("#000000", "#ffffff", 0), "#000000");
	assert.equal(mix("#000000", "#ffffff", 1), "#ffffff");
	assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
});

test("the palette is muted: no colour has a strong saturation", () => {
	for (const hex of REGION_PALETTE) {
		const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const lightness = (max + min) / 2;
		const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * lightness - 1));
		assert.ok(saturation <= 0.5, `${hex} has saturation ${saturation.toFixed(2)}`);
	}
});

test("no two palette colours look alike", () => {
	for (let i = 0; i < REGION_PALETTE.length; i++) {
		for (let j = i + 1; j < REGION_PALETTE.length; j++) {
			const d = colorDistance(REGION_PALETTE[i], REGION_PALETTE[j]);
			assert.ok(d >= 12, `${REGION_PALETTE[i]} and ${REGION_PALETTE[j]} are only ${d.toFixed(1)} apart`);
		}
	}
});

test("the distance is 0 for the same colour and grows with the difference", () => {
	assert.equal(colorDistance("#5f78b0", "#5f78b0"), 0);
	assert.ok(colorDistance("#000000", "#ffffff") > 99);
	assert.ok(colorDistance("#5f78b0", "#6a9bbd") < colorDistance("#5f78b0", "#b5574f"));
});

test("a new track does not look like its siblings", () => {
	for (let run = 0; run < 300; run++) {
		const used = [];
		for (let n = 0; n < 4; n++) {
			const color = pickColor(used);
			used.forEach((u) => assert.ok(colorDistance(color, u) >= MIN_COLOR_DISTANCE, `${color} is too like ${u}`));
			used.push(color);
		}
	}
});

test("with more tracks than far-apart colours it still gives an unused one, as like as little as possible", () => {
	for (let run = 0; run < 100; run++) {
		const used = [];
		for (let n = 0; n < REGION_PALETTE.length; n++) {
			const color = pickColor(used);
			assert.ok(!used.includes(color), `${color} was given twice`);
			used.push(color);
		}
	}
});

test("the choice is random", () => {
	assert.equal(pickColor([], () => 0), REGION_PALETTE[0]);
	assert.equal(pickColor([], () => 0.999999), REGION_PALETTE[REGION_PALETTE.length - 1]);
	const seen = new Set();
	for (let i = 0; i < 200; i++) seen.add(pickColor([]));
	assert.ok(seen.size > 8, `only ${seen.size} different colours in 200 draws`);
	const second = new Set();
	for (let i = 0; i < 200; i++) second.add(pickColor([REGION_PALETTE[0]]));
	assert.ok(second.size > 3, `only ${second.size} different second colours`);
});

test("with every colour taken it still gives one", () => {
	assert.ok(REGION_PALETTE.includes(pickColor(REGION_PALETTE)));
});

test("upper case in a saved colour counts as the same colour", () => {
	for (let i = 0; i < 50; i++) assert.notEqual(pickColor([REGION_PALETTE[0].toUpperCase()]), REGION_PALETTE[0]);
});

test("a colour outside the palette (from an older project) is kept apart from too", () => {
	for (let i = 0; i < 50; i++) assert.ok(colorDistance(pickColor(["#e3c53a"]), "#e3c53a") >= MIN_COLOR_DISTANCE);
});

if (failures) {
	console.log(`\n${failures} failed`);
	process.exit(1);
}
console.log("\nall passed");
