/**
 * Dragging sticky notes on a prioritization board, shared by the canvas and the boxes beside it
 * (Parked, Completed) so a note can be dragged from one to another. Pointer events, not HTML drag and drop: the note follows the
 * pointer freely and the drop target is whatever is under it.
 *
 * Drop targets are marked in the DOM: `data-drop="cell"` with `data-x` / `data-y` (the cell's option
 * ids), or `data-drop="bucket"` with `data-bucket` (a box beside the plane: parked, completed).
 * The component that owns the window listeners (StickyCanvas) calls move / up / cancel / key;
 * anything that holds notes calls down.
 */
/** The boxes beside the plane that notes can be dropped in and dragged out of */
export type Bucket = 'parked' | 'completed';
export type DropTarget = { kind: 'cell'; x: string; y: string } | { kind: 'bucket'; bucket: Bucket };
export type DragSource = 'canvas' | Bucket;

export interface ActiveDrag {
	id: string;
	from: DragSource;
	left: number;
	top: number;
	w: number;
	h: number;
	target: DropTarget | null;
}

const THRESHOLD = 5;

export function sameTarget(a: DropTarget | null, b: DropTarget | null): boolean {
	if (!a || !b) return false;
	if (a.kind === 'bucket') return b.kind === 'bucket' && a.bucket === b.bucket;
	return b.kind === 'cell' && a.x === b.x && a.y === b.y;
}

/** The drop target at a point on screen: the nearest marked element under it. */
export function targetAt(px: number, py: number): DropTarget | null {
	const el = document.elementFromPoint(px, py)?.closest<HTMLElement>('[data-drop]');
	if (!el) return null;
	const bucket = el.dataset.bucket;
	if (el.dataset.drop === 'bucket' && (bucket === 'parked' || bucket === 'completed')) return { kind: 'bucket', bucket };
	if (el.dataset.drop === 'cell' && el.dataset.x && el.dataset.y) return { kind: 'cell', x: el.dataset.x, y: el.dataset.y };
	return null;
}

export class NoteDrag {
	drag = $state<ActiveDrag | null>(null);
	/** Set while a click right after a drag must be ignored (it ended on the note it started on) */
	swallowClick = false;
	private press: { id: string; from: DragSource; x: number; y: number; offX: number; offY: number; w: number; h: number } | null = null;

	constructor(
		/** Called once per finished drag that ends over a target */
		private ondrop: (id: string, from: DragSource, to: DropTarget) => void
	) {}

	down(e: PointerEvent, id: string, from: DragSource) {
		if (e.button !== 0 || !e.isPrimary) return;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		this.press = { id, from, x: e.clientX, y: e.clientY, offX: e.clientX - r.left, offY: e.clientY - r.top, w: r.width, h: r.height };
	}

	move(e: PointerEvent) {
		const p = this.press;
		if (!p) return;
		if (!this.drag) {
			if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < THRESHOLD) return;
			this.drag = { id: p.id, from: p.from, left: 0, top: 0, w: p.w, h: p.h, target: null };
		}
		e.preventDefault();
		this.drag.left = e.clientX - p.offX;
		this.drag.top = e.clientY - p.offY;
		this.drag.target = targetAt(e.clientX, e.clientY);
	}

	up(e: PointerEvent) {
		if (!this.press) return;
		this.press = null;
		const d = this.drag;
		if (!d) return;
		this.drag = null;
		this.swallowClick = true;
		setTimeout(() => (this.swallowClick = false));
		const to = targetAt(e.clientX, e.clientY);
		if (to) this.ondrop(d.id, d.from, to);
	}

	cancel() {
		this.press = null;
		this.drag = null;
	}

	/** Esc while dragging cancels it (and nothing else: the event stops here) */
	key(e: KeyboardEvent) {
		if (this.drag && e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.cancel();
		}
	}
}
