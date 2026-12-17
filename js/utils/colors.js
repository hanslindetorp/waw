// Colours for the boxes of the Section preview (Logic-like: a solid region in the track's colour,
// a name band on top, a black waveform on a light region and a white one on a dark region).
// No DOM here, so it can be tested in Node:   node scripts/test-colors.mjs

// The colours a new track gets (a <Layer> or a <Stinger>): muted, sober tones of about the same
// saturation, so that they look right together. Some are light and some dark, which gives both black
// and white waveforms. The order is not the order they are given out in (that is random, see pickColor).
export const REGION_PALETTE = [
	"#b5574f", // brick
	"#c8815a", // terracotta
	"#c9aa66", // ochre
	"#9aab5c", // olive
	"#6fa481", // sage
	"#4f9c98", // teal
	"#6a9bbd", // steel blue
	"#5f78b0", // slate blue
	"#9a6fae", // mauve
	"#bd6f90", // rose
	"#7e4d6d", // plum
	"#8b6b4e", // brown
	"#3f567a", // navy
	"#3f7a80", // deep teal
	"#6f7782", // graphite
	"#b6b1a6" // stone
];

// The colour that a track without one of its own is shown in (never saved, only a fallback).
export const FALLBACK_COLOR = "#5f78b0";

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
	const base = isHexColor(hex) ? hex : FALLBACK_COLOR;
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

// How different two colours look, as the distance in CIE Lab (about 2 is just visible, 10 is
// clearly different, 30 and more are different colours).
export function colorDistance(a, b) {
	const lab = (hex) => {
		const [r, g, b2] = hexToRgb(hex).map((v) => {
			const c = v / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
		const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b2) / 0.95047);
		const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b2);
		const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b2) / 1.08883);
		return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
	};
	const [l1, a1, b1] = lab(a);
	const [l2, a2, b2] = lab(b);
	return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
};

// A new track's colour must differ at least this much from every colour already in use, if the
// palette has one that does.
export const MIN_COLOR_DISTANCE = 30;

// A colour for a new track, at random among the palette colours that are not too like the colours
// in `used` (the track's siblings). If none is far enough from all of them, at random among the
// three that come closest to it, never one already in use while an unused one is left. `random` can be replaced in a test.
export function pickColor(used = [], random = Math.random) {
	const taken = [...used].filter(isHexColor);
	const pick = (list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
	if (!taken.length) return pick(REGION_PALETTE);
	const scored = REGION_PALETTE.map((color) => ({ color, gap: Math.min(...taken.map((t) => colorDistance(color, t))) }));
	const far = scored.filter((c) => c.gap >= MIN_COLOR_DISTANCE);
	if (far.length) return pick(far).color;
	// None is far enough: the three that come closest to it, but never a colour that is already used
	// as long as there is one that is not.
	const unused = scored.filter((c) => c.gap > 0);
	return pick((unused.length ? unused : scored).sort((a, b) => b.gap - a.gap).slice(0, 3)).color;
}
