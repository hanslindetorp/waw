// Colours for the boxes of the Section preview (Logic-like: a solid region in the track's colour,
// a name band on top, a black waveform on a light region and a white one on a dark region).
// No DOM here, so it can be tested in Node:   node scripts/test-colors.mjs

// The colours a new track gets (a <Layer> or a <Stinger>), a mix of light and dark ones.
export const REGION_PALETTE = [
	"#d9503f", // red
	"#e8822a", // orange
	"#e3c53a", // yellow
	"#8cc63f", // lime
	"#3fae5a", // green
	"#2fb8a6", // teal
	"#3bb4e0", // cyan
	"#3b78e7", // blue
	"#4b44c9", // indigo
	"#8e4fc9", // purple
	"#d457b5", // pink
	"#a8452f", // brick
	"#7a5c3b", // brown
	"#2f4f7f", // navy
	"#5f6b7a", // slate
	"#b4b4b4" // grey
];

const HEX = /^#[0-9a-f]{6}$/i;
export const isHexColor = (value) => typeof value === "string" && HEX.test(value);

export function hexToRgb(hex) {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]) {
	const part = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
	return `#${part(r)}${part(g)}${part(b)}`;
}

// WCAG relative luminance, 0 (black) to 1 (white).
export function luminance(hex) {
	const [r, g, b] = hexToRgb(hex).map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Light means that black has more contrast against it than white does (L > about 0.179).
export const isLight = (hex) => luminance(hex) > 0.179;

// `amount` of `towards` mixed into `hex` (0 = hex, 1 = towards).
export function mix(hex, towards, amount) {
	const a = hexToRgb(hex);
	const b = hexToRgb(towards);
	return rgbToHex(a.map((v, i) => v + (b[i] - v) * amount));
}

// Everything a box needs, from the colour of its track:
//   fill    the region        head   the band with the name      border  the outline
//   fg      the name's colour  wave   the waveform: black on a light region, white on a dark one
// A selected region is lighter (as in Logic), and its waveform is chosen for that lighter fill.
export function regionStyle(hex, selected = false) {
	const base = isHexColor(hex) ? hex : REGION_PALETTE[7];
	const fill = selected ? mix(base, "#ffffff", 0.35) : base;
	const light = isLight(fill);
	return {
		fill,
		head: light ? mix(fill, "#000000", 0.14) : mix(fill, "#ffffff", 0.18),
		border: light ? mix(fill, "#000000", 0.45) : mix(fill, "#000000", 0.4),
		fg: light ? "#000000" : "#ffffff",
		wave: light ? "#000000" : "#ffffff"
	};
}

// A colour for a new track: at random among the palette colours that the track's siblings do not
// use yet; when all are used, at random among all of them. `random` can be replaced in a test.
export function pickColor(used = [], random = Math.random) {
	const taken = new Set([...used].filter(isHexColor).map((c) => c.toLowerCase()));
	const free = REGION_PALETTE.filter((c) => !taken.has(c.toLowerCase()));
	const from = free.length ? free : REGION_PALETTE;
	return from[Math.min(from.length - 1, Math.floor(random() * from.length))];
}
