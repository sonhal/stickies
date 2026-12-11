/**
 * Label management (the /labels page and "Create label" in the label picker): shapes and limits
 * shared by the browser and the server. The server re-checks everything (src/lib/server/write/labels.ts).
 */

/** GitLab's own cap on a label title */
export const LABEL_NAME_MAX = 255;
/** The board's cap on a label description (GitLab allows more; a label description is a line or two) */
export const LABEL_DESCRIPTION_MAX = 1000;
/** Hex colours only (#rgb or #rrggbb). GitLab also takes CSS colour names; the board doesn't need them. */
export const LABEL_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Where a label lives: the board's group (`group`), or one of its projects by full path (as the board names projects). */
export type LabelNamespaceKey = string;

export interface LabelNamespace {
	key: LabelNamespaceKey;
	kind: 'group' | 'project';
	name: string;
	fullPath: string;
}

/** One label as the /labels page shows it */
export interface ManagedLabel {
	/** GitLab's numeric label id (REST) */
	id: number;
	name: string;
	color: string;
	textColor: string;
	description: string;
	/** Open issues with this label, when GitLab says */
	openIssues: number | null;
}

/** GitLab's suggested label colours, in the order its own colour picker shows them. */
export const LABEL_PRESETS = [
	'#009966',
	'#8fbc8f',
	'#3cb371',
	'#00b140',
	'#013220',
	'#6699cc',
	'#0000ff',
	'#e6e6fa',
	'#9400d3',
	'#330066',
	'#808080',
	'#36454f',
	'#f7e7ce',
	'#c21e56',
	'#cc338b',
	'#dc143c',
	'#ff0000',
	'#cd5b45',
	'#eee600',
	'#ed9121',
	'#c39953'
];

/** A stable preset colour for a new label's name, so "Create label" in a picker needs no extra step. */
export function presetColorFor(name: string): string {
	let h = 0;
	for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return LABEL_PRESETS[h % LABEL_PRESETS.length];
}

/** Black or white text, whichever reads better on `color` (#rgb or #rrggbb). */
export function textColorOn(color: string): string {
	if (!LABEL_COLOR.test(color)) return '#1f1f1f';
	const hex = color.length === 4 ? color.replace(/[0-9a-f]/gi, (c) => c + c).slice(1) : color.slice(1);
	const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
	const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
	return lum > 0.4 ? '#1f1f1f' : '#ffffff';
}

/** Trimmed name, or the reason it can't be used. */
export function checkLabelName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
	const name = raw.trim();
	if (!name) return { ok: false, error: "A label needs a name" };
	if (name.length > LABEL_NAME_MAX) return { ok: false, error: `A label name can be at most ${LABEL_NAME_MAX} characters` };
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(name)) return { ok: false, error: "A label name can't contain line breaks or control characters" };
	return { ok: true, name };
}
