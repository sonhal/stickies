/**
 * Playwright smoke test against scripts/fake-gitlab.mjs.
 *
 *   node scripts/fake-gitlab.mjs &                       # fake GitLab on :4010
 *   . scripts/dev-env.sh && npm run build && node build &  # board on :3000 (or `npm run dev` on :5173)
 *   BOARD_URL=http://localhost:3000 node tests/smoke.cjs
 *
 * Uses the preinstalled Playwright + Chromium (require('playwright')). Exits non-zero on failure.
 */
const { chromium } = require('playwright');

const BASE = process.env.BOARD_URL || 'http://localhost:5173';
const FAKE = process.env.FAKE_GITLAB_URL || 'http://localhost:4010';
const only = process.argv.slice(2);

const steps = [];
const step = (name, fn) => steps.push({ name, fn });
/** Navigate and wait until the app has hydrated (keyboard handlers are live). */
async function open(p, path) {
	await p.goto(BASE + path);
	await p.waitForSelector('html[data-ready]');
}

/** The number (for /issue/<n>) of an item the fake GitLab seeded with comments by other people. */
async function itemWithSeededComments() {
	const gql = async (op, variables) =>
		(await fetch(`${FAKE}/api/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: `query ${op} { x }`, variables }) })).json();
	const list = await gql('BoardGroupWorkItems', { state: 'opened', first: 100 });
	for (const n of list.data.group.workItems.nodes) {
		const c = await gql('BoardComments', { id: n.id, first: 100 });
		const notes = c.data.workItem.widgets[0].discussions.nodes.flatMap((d) => d.notes.nodes);
		if (notes.some((x) => x.internal) && notes.some((x) => !x.userPermissions.adminNote)) return n.id.split('/').pop();
	}
	throw new Error('the fake GitLab has no seeded comments');
}

async function writes() {
	return (await (await fetch(`${FAKE}/__writes`)).json()).writes;
}

step('sign in through OAuth', async (p) => {
	await p.goto(BASE + '/');
	await p.waitForURL('**/signin**');
	await p.click('text=Sign in with GitLab');
	await p.waitForSelector('nav[aria-label="Board navigation"]');
});

step('avatars: GitLab profile pictures load, initials otherwise and when a picture fails', async (p) => {
	await open(p, '/v/active');
	// The signed-in user (alex) has a picture: shown in the sidebar footer
	await p.locator('.foot .avatar img').waitFor();
	await p.waitForFunction(() => {
		const imgs = [...document.querySelectorAll('.avatar img')];
		return imgs.length > 0 && imgs.every((i) => i.complete);
	});
	const state = await p.$$eval('.avatar', (els) =>
		els.map((e) => ({ name: e.getAttribute('title'), img: e.querySelector('img')?.naturalWidth ?? null, text: e.textContent }))
	);
	const of = (name) => state.filter((a) => a.name === name);
	if (!of('Alex Example').length || of('Alex Example').some((a) => !a.img)) throw new Error('Alex should show a loaded picture');
	// Sam has no picture; Kim's fails to load (404 in the fake): both show initials, no <img>
	if (of('Sam Sample').some((a) => a.img !== null || a.text !== 'SS')) throw new Error('Sam should show initials');
	if (of('Kim Lee').some((a) => a.img !== null || a.text !== 'KL')) throw new Error("Kim's broken picture should fall back to initials");
	if (!of('Sam Sample').length || !of('Kim Lee').length) throw new Error('expected Sam and Kim on the Active view');
});

// Before any step changes statuses or moves notes: it reads the fake's seeded history
step('matrix canvas: In progress notes carry a weekly tally from their GitLab activity; others none', async (p) => {
	// To do notes too (the board shows only In progress by default), to see they get no marks
	await open(p, '/p/priority-effort?sidebar=hidden&status=inProgress,toDo');
	const note = (t) => p.locator('.canvas .note', { hasText: t });
	await note('Nightly backfill job').locator('.tally').waitFor();
	// Started 7.1 weeks ago in the fake: one struck group of five and two marks
	const label = await note('Nightly backfill job').locator('.tally').getAttribute('aria-label');
	if (!/^In progress for 7 weeks, since /.test(label)) throw new Error(`tally says ${label}`);
	if ((await note('Nightly backfill job').locator('.tally svg').count()) !== 2) throw new Error('7 weeks should be two groups');
	// Blocked is in the same category: its clock runs from when it went In progress
	if (!(await note('Refunds are not idempotent').locator('.tally').getAttribute('aria-label')).startsWith('In progress for 2 weeks'))
		throw new Error('blocked note lost its tally');
	// Under a week, and To do: no marks; the issue id is in the tooltip, not on the note
	if (await note('Checkout fails for EU customers').locator('.tally').count()) throw new Error('a 4-day-old start has marks');
	if (await note('Import fails on files over 2 GB').locator('.tally').count()) throw new Error('a To do note has marks');
	if ((await note('Import fails on files over 2 GB').locator('.foot').textContent()).includes('#')) throw new Error('issue id still on the note');
	if (!(await note('Import fails on files over 2 GB').getAttribute('title')).includes('data#302')) throw new Error('issue id missing from the tooltip');
});

step('matrix (priority × effort) shows the work in play; a click opens the note in the side panel', async (p) => {
	await open(p, '/p/priority-effort');
	await p.waitForSelector('[aria-label="Value vs effort matrix"]');
	if ((await p.locator('.canvas .note').count()) < 3) throw new Error('too few notes');
	// Only In progress by default: no To do notes, and no details panel beside the board
	const statuses = new Set(await p.locator('.canvas .note .status-label').allTextContents());
	if (statuses.has('To do')) throw new Error(`To do notes on the default board: ${[...statuses]}`);
	if (await p.locator('[aria-label="Now discussing"]').count()) throw new Error('the walk-through panel is still there');
	if (await p.locator('aside.detail').count()) throw new Error('side panel open before a click');
	const title = await p.locator('.canvas .note .title').first().textContent();
	await p.locator('.canvas .note', { hasText: title }).click();
	await p.waitForSelector('.note.selected');
	await p.locator('aside.detail article').waitFor();
	if (!(await p.locator('aside.detail').textContent()).includes(title)) throw new Error('side panel shows another issue');
	await p.keyboard.press('Escape');
	await p.waitForSelector('aside.detail', { state: 'detached' });
});

step('matrix canvas: drag a note to another cell writes both values; Esc cancels a drag', async (p) => {
	// The team TV: the whole plane on screen, so the mouse can reach every cell
	const size = p.viewportSize();
	await p.setViewportSize({ width: 1920, height: 1080 });
	await open(p, '/p/priority-effort');
	await p.waitForSelector('[aria-label="Value vs effort matrix"] [data-cell]');
	// The cell a note is in: its band ids, and the labels of its row and column
	const where = (title) =>
		p.evaluate((t) => {
			const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === t);
			const c = n?.closest('[data-cell]');
			return c ? `${c.dataset.y}|${c.dataset.x}` : null;
		}, title);
	const title = await p.locator('.canvas .note .title').last().textContent();
	const before = await where(title);
	// The first cell (highest priority, least effort) that isn't the note's own
	const cells = p.locator('[data-cell]');
	let target = 0;
	while ((await cells.nth(target).getAttribute('data-y')) + '|' + (await cells.nth(target).getAttribute('data-x')) === before) target++;
	const want = `${await cells.nth(target).getAttribute('data-y')}|${await cells.nth(target).getAttribute('data-x')}`;
	const drag = async (escape) => {
		const nb = await p.locator('.canvas .note', { hasText: title }).boundingBox();
		const tb = await cells.nth(target).boundingBox();
		await p.mouse.move(nb.x + 30, nb.y + 20);
		await p.mouse.down();
		await p.mouse.move(tb.x + tb.width / 2, tb.y + tb.height - 15, { steps: 10 });
		if (!(await p.locator('.note.ghost').count())) throw new Error('no drag ghost');
		if (!(await p.locator('.cell.target').count())) throw new Error('target cell not highlighted');
		if (escape) await p.keyboard.press('Escape');
		await p.mouse.up();
	};
	await drag(true);
	if ((await where(title)) !== before) throw new Error('Esc did not cancel the drag');
	await drag(false);
	await p.waitForFunction(([t, w]) => {
		const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === t);
		const c = n?.closest('[data-cell]');
		return c && `${c.dataset.y}|${c.dataset.x}` === w;
	}, [title, want]);
	// Saved in GitLab: still there after a reload
	await p.waitForTimeout(300);
	await open(p, '/p/priority-effort');
	await p.waitForSelector('[data-cell]');
	if ((await where(title)) !== want) throw new Error(`dropped note not saved: ${await where(title)} != ${want}`);
	// Alt+↓ moves the selected note one priority down
	await p.locator('.canvas .note', { hasText: title }).click();
	const y0 = (await where(title)).split('|')[0];
	await p.keyboard.press('Alt+ArrowDown');
	await p.waitForFunction(([t, y]) => {
		const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === t);
		return n && n.closest('[data-cell]').dataset.y !== y;
	}, [title, y0]);
	await p.setViewportSize(size);
});

step('matrix canvas: drop a note on the Parked box parks it; drag it back onto a cell unparks it', async (p) => {
	const size = p.viewportSize();
	await p.setViewportSize({ width: 1920, height: 1080 });
	await open(p, '/p/priority-effort?sidebar=hidden');
	await p.waitForSelector('[data-bucket="parked"] [data-item]');
	const parked = () => p.locator('[data-bucket="parked"] .card .title').allTextContents();
	const onCanvas = (t) => p.locator('.canvas .note', { hasText: t }).count();
	const drag = async (from, to, dx = 0, dy = 0) => {
		const a = await from.boundingBox();
		const b = await to.boundingBox();
		await p.mouse.move(a.x + 25, a.y + 12);
		await p.mouse.down();
		await p.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 10 });
		await p.mouse.up();
	};
	// The seeded parked issues are in the box, not on the canvas
	const first = (await parked())[0];
	if (!first || (await onCanvas(first))) throw new Error('parked issues should be in the box only');
	// Park a canvas note
	const title = await p.locator('.canvas .note .title').first().textContent();
	await drag(p.locator('.canvas .note', { hasText: title }), p.locator('[data-bucket="parked"]'));
	await p.waitForFunction((t) => [...document.querySelectorAll('[data-bucket="parked"] .card .title')].some((e) => e.textContent === t), title);
	if (await onCanvas(title)) throw new Error('parked note still on the canvas');
	// Unpark it into the bottom-right cell: back in play (In progress), with that cell's values
	const cell = p.locator('[data-cell]').last();
	const want = `${await cell.getAttribute('data-y')}|${await cell.getAttribute('data-x')}`;
	await drag(p.locator('[data-bucket="parked"] .card', { hasText: title }), cell, 0, 20);
	await p.waitForFunction(([t, w]) => {
		const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === t);
		const c = n?.closest('[data-cell]');
		return c && `${c.dataset.y}|${c.dataset.x}` === w;
	}, [title, want]);
	if ((await parked()).includes(title)) throw new Error('unparked note still in the box');
	const status = await p.locator('.canvas .note', { hasText: title }).locator('.status-label').textContent();
	if (status !== 'In progress') throw new Error(`unparked status is ${status}`);
	// Saved: still unparked after a reload
	await p.waitForTimeout(300);
	await open(p, '/p/priority-effort?sidebar=hidden');
	await p.waitForSelector('[data-cell]');
	if (!(await onCanvas(title)) || (await parked()).includes(title)) throw new Error('unpark not saved');
	await p.setViewportSize(size);
});

step('matrix canvas: the Completed box lists the last 7 days; drop a note there to complete it, drag back to reopen', async (p) => {
	const size = p.viewportSize();
	await p.setViewportSize({ width: 1920, height: 1080 });
	await open(p, '/p/priority-effort?sidebar=hidden');
	const box = p.locator('[data-bucket="completed"]');
	await box.waitFor();
	const done = () => box.locator('.card .title').allTextContents();
	// Done half a day ago: listed; done 20 days ago: not (the board's own filter hides both)
	const listed = await done();
	if (!listed.includes('Rotate the payment provider keys')) throw new Error(`recent done issue missing: ${listed}`);
	if (listed.includes('Columnar storage spike')) throw new Error('20-day-old done issue listed');
	// At 1080p the box sits below the fold of the right panel, which scrolls on its own
	await box.scrollIntoViewIfNeeded();
	const drag = async (from, to, dy = 0) => {
		const a = await from.boundingBox();
		const b = await to.boundingBox();
		await p.mouse.move(a.x + 25, a.y + 12);
		await p.mouse.down();
		await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + dy, { steps: 10 });
		await p.mouse.up();
	};
	const title = await p.locator('.canvas .note .title').nth(1).textContent();
	await drag(p.locator('.canvas .note', { hasText: title }), box);
	await p.waitForFunction((t) => [...document.querySelectorAll('[data-bucket="completed"] .card .title')].some((e) => e.textContent === t), title);
	if (await p.locator('.canvas .note', { hasText: title }).count()) throw new Error('completed note still on the canvas');
	const meta = await box.locator('.card', { hasText: title }).locator('.meta').textContent();
	if (!meta.includes('today')) throw new Error(`completed card says ${meta}`);
	// Reopen it onto the first cell: In progress again, with that cell's values
	const cell = p.locator('[data-cell]').first();
	await drag(box.locator('.card', { hasText: title }), cell, 20);
	await p.waitForSelector(`.canvas .note:has-text("${title}")`);
	if ((await done()).includes(title)) throw new Error('reopened note still in the Completed box');
	const status = await p.locator('.canvas .note', { hasText: title }).locator('.status-label').textContent();
	if (status !== 'In progress') throw new Error(`reopened status is ${status}`);
	await p.setViewportSize(size);
});

step('matrix canvas: double-click empty space, type a title, Enter creates an issue there', async (p) => {
	// The team TV: the whole plane on screen, so the mouse can reach every cell
	const size = p.viewportSize();
	await p.setViewportSize({ width: 1920, height: 1080 });
	await open(p, '/p/priority-effort');
	await p.waitForSelector('[data-cell]');
	const cell = p.locator('[data-cell]').first();
	const want = `${await cell.getAttribute('data-y')}|${await cell.getAttribute('data-x')}`;
	const box = await cell.boundingBox();
	await p.mouse.dblclick(box.x + box.width - 10, box.y + box.height - 10);
	await p.waitForSelector('.draft textarea:focus');
	await p.keyboard.press('Escape');
	if (await p.locator('.draft').count()) throw new Error('Esc did not cancel the new note');
	await p.mouse.dblclick(box.x + box.width - 10, box.y + box.height - 10);
	await p.keyboard.type('Smoke sticky note');
	await p.keyboard.press('Enter');
	await p.waitForSelector('.canvas .note:has-text("Smoke sticky note")');
	const at = await p.evaluate(() => {
		const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === 'Smoke sticky note');
		const c = n.closest('[data-cell]');
		return `${c.dataset.y}|${c.dataset.x}`;
	});
	if (at !== want) throw new Error(`new note landed in ${at}, not ${want}`);
	if (await p.locator('.draft').count()) throw new Error('draft still open');
	// It starts In progress, so the default filter keeps it on the board
	const status = await p.locator('.canvas .note', { hasText: 'Smoke sticky note' }).locator('.status-label').textContent();
	if (status !== 'In progress') throw new Error(`new note status is ${status}`);
	await p.setViewportSize(size);
});

step('matrix canvas: a GitLab that skips custom fields and status on create still gets them (follow-up update)', async (p) => {
	const quirk = (on) => fetch(`${FAKE}/__quirks`, { method: 'POST', body: JSON.stringify({ createSkipsWidgets: on }) });
	const size = p.viewportSize();
	await p.setViewportSize({ width: 1920, height: 1080 });
	await quirk(true);
	try {
		await open(p, '/p/priority-effort');
		await p.waitForSelector('[data-cell]');
		const cell = p.locator('[data-cell]').nth(5);
		const want = `${await cell.getAttribute('data-y')}|${await cell.getAttribute('data-x')}`;
		const box = await cell.boundingBox();
		const before = await writes();
		await p.mouse.dblclick(box.x + box.width - 10, box.y + box.height - 10);
		await p.keyboard.type('Skipped widgets note');
		await p.keyboard.press('Enter');
		await p.waitForSelector('.canvas .note:has-text("Skipped widgets note")');
		// The create, then one update with Priority, Effort and status
		if ((await writes()) !== before + 2) throw new Error(`expected a create and a follow-up update, got ${(await writes()) - before} writes`);
		const where = () =>
			p.evaluate(() => {
				const n = [...document.querySelectorAll('.canvas .note')].find((e) => e.querySelector('.title')?.textContent === 'Skipped widgets note');
				const c = n?.closest('[data-cell]');
				return c ? `${c.dataset.y}|${c.dataset.x}` : null;
			});
		if ((await where()) !== want) throw new Error(`note landed in ${await where()}, not ${want}`);
		const status = await p.locator('.canvas .note', { hasText: 'Skipped widgets note' }).locator('.status-label').textContent();
		if (status !== 'In progress') throw new Error(`status is ${status}`);
		if (await p.locator('#triage').getByText('Skipped widgets note').count()) throw new Error('the note fell into triage');
		// Saved in GitLab, not just on screen
		await open(p, '/p/priority-effort');
		await p.waitForSelector('[data-cell]');
		if ((await where()) !== want) throw new Error('values not saved in GitLab');
	} finally {
		await quirk(false);
		await p.setViewportSize(size);
	}
});

step('prioritization: the filter is in the URL (?f=), ?status= is a shorthand for its Status rules', async (p) => {
	const labels = async () => new Set(await p.locator('.note .status-label').allTextContents());
	const params = () => new URL(p.url()).searchParams;
	// Default: the config filter shows only In progress
	await open(p, '/p/priority-effort');
	await p.waitForSelector('[aria-label="Value vs effort matrix"]');
	await p.waitForSelector('text=Status is any of inProgress');
	const def = await labels();
	if (def.has('Done') || def.has('To do')) throw new Error(`default board shows ${[...def]}`);
	// ?status= sets the Status rules: only done, then everything but to do and done
	await open(p, '/p/priority-effort?status=done');
	await p.waitForSelector('text=Status is any of done');
	const done = await labels();
	if (!done.has('Done') || done.size !== 1) throw new Error(`?status=done shows ${[...done]}`);
	await open(p, '/p/priority-effort?status=!toDo,!done&sidebar=hidden');
	await p.waitForSelector('text=Status is none of toDo, done');
	const rest = await labels();
	if (rest.has('To do') || rest.has('Done') || rest.size === 0) throw new Error(`?status=!toDo,!done shows ${[...rest]}`);
	// A filter bar edit puts the whole filter in ?f= (keeping ?sidebar, dropping ?status)
	await p.click('text=+ Filter');
	await p.locator('.menu-label, button, [role="option"]').getByText('Priority', { exact: true }).first().click();
	await p.getByText('High', { exact: true }).first().click();
	await p.click('button:has-text("Apply")');
	await p.waitForURL((u) => u.searchParams.has('f'));
	if (params().has('status') || params().get('sidebar') !== 'hidden') throw new Error(`after an edit: ${p.url()}`);
	// Reload and a copied link keep every rule
	await p.reload();
	await p.waitForSelector('html[data-ready]');
	await p.waitForSelector('text=Status is none of toDo, done');
	await p.waitForSelector('text=Priority is any of High');
	// A broken ?f= falls back to the config filter, with a notice
	await open(p, '/p/priority-effort?f=garbage');
	await p.waitForSelector("text=The filter in this link couldn't be read");
	await p.waitForSelector('text=Status is any of inProgress');
	// Reset filter removes both params
	await open(p, '/p/priority-effort?status=done&sidebar=hidden');
	await p.click('text=Reset filter');
	await p.waitForURL((u) => !u.searchParams.has('status'));
	if (new URL(p.url()).search !== '?sidebar=hidden') throw new Error(`after reset: ${p.url()}`);
});

step('the old Eisenhower address redirects to priority × effort, keeping the query', async (p) => {
	await open(p, '/p/standup?status=done');
	await p.waitForURL('**/p/priority-effort?status=done');
	await p.waitForSelector('text=Status is any of done');
});

step('list view groups and opens the detail panel', async (p) => {
	await open(p, '/v/my-issues');
	await p.waitForSelector('.list .row');
	await p.locator('.row .hit').first().click();
	await p.waitForSelector('aside.detail article');
});

step('inline edit: status via keyboard (s) is saved', async (p) => {
	const before = await writes();
	await p.keyboard.press('Escape');
	await p.locator('.row .hit').first().click();
	await p.waitForSelector('aside.detail article');
	const current = (await p.locator('aside.detail dd').first().textContent()) ?? '';
	await p.keyboard.press('s');
	await p.waitForSelector('[role="dialog"][aria-label="Edit Status"] input');
	await p.keyboard.type(current.includes('To do') ? 'In progress' : 'To do');
	await p.keyboard.press('Enter');
	for (let i = 0; i < 20 && (await writes()) === before; i++) await p.waitForTimeout(150);
	if ((await writes()) !== before + 1) throw new Error('no write reached GitLab');
});

step('inline edit: a number field (Story points) is saved as a number', async (p) => {
	await open(p, '/v/my-issues');
	await p.locator('.row .hit').first().click();
	await p.waitForSelector('aside.detail article');
	const before = await writes();
	await p.locator('aside.detail dt', { hasText: 'Story points' }).locator('xpath=following-sibling::dd[1]').locator('button').first().click();
	await p.locator('[role="dialog"][aria-label="Edit Story points"] input[type="number"]').fill('7');
	await p.keyboard.press('Enter');
	for (let i = 0; i < 20 && (await writes()) === before; i++) await p.waitForTimeout(150);
	if ((await writes()) !== before + 1) throw new Error('no write reached GitLab');
	const ref = (await p.locator('aside.detail .ref').innerText()).trim();
	const v = await p.evaluate(async (r) => {
		const b = (await (await fetch('/api/board')).json()).board;
		const key = b.registry.fields.find((f) => f.name === 'Story points').key;
		return b.items.find((i) => i.ref === r)?.values[key];
	}, ref);
	if (v?.value !== 7) throw new Error(`story points are ${JSON.stringify(v)}`);
});

step('weight is hidden: not in the panel, not on w or in the shortcut sheet, and the server refuses it', async (p) => {
	await p.waitForSelector('aside.detail article');
	if (await p.locator('aside.detail dt', { hasText: /^Weight$/ }).count()) throw new Error('the panel still shows Weight');
	const reg = await p.evaluate(async () => (await (await fetch('/api/board')).json()).board.registry.fields.map((f) => f.key));
	if (reg.includes('native:weight')) throw new Error('weight is still in the registry');
	const before = await writes();
	await p.keyboard.press('w');
	await p.waitForTimeout(200);
	if (await p.locator('[role="dialog"][aria-label="Edit Weight"]').count()) throw new Error('w still opens a weight editor');
	await p.keyboard.press('?');
	await p.waitForSelector('.sheet[role="dialog"]');
	const sheet = await p.locator('.sheet[role="dialog"]').innerText();
	if (!sheet.includes('Change status')) throw new Error('the shortcut sheet lacks Change status');
	if (sheet.includes('Change weight')) throw new Error('the shortcut sheet lists W for the hidden weight');
	await p.keyboard.press('Escape');
	await p.waitForSelector('.sheet[role="dialog"]', { state: 'detached' });
	const status = await p.evaluate(async () => {
		const id = (await (await fetch('/api/board')).json()).board.items[0].id;
		const r = await fetch('/api/items/update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ itemId: id, field: 'native:weight', value: 3 }) });
		return r.status;
	});
	if (status < 400) throw new Error(`a weight write was accepted (${status})`);
	if ((await writes()) !== before) throw new Error('a weight write reached GitLab');
});

step('a write GitLab rejects is rolled back with a toast', async (p) => {
	await p.waitForSelector('aside.detail article');
	const before = await p.locator('aside.detail h2:has(button)').textContent();
	await p.click('aside.detail h2 button');
	await p.fill('aside.detail textarea.title-input', '[reject] nope');
	await p.keyboard.press('Enter');
	await p.waitForSelector('.toast.error:has-text("permission")');
	const after = await p.locator('aside.detail h2:has(button)').textContent();
	if (after !== before) throw new Error(`title not rolled back: ${after}`);
});

step("GitLab's top-level permission error says 'no permission' (review M2)", async (p) => {
	await p.waitForSelector('aside.detail article');
	const before = await p.locator('aside.detail h2:has(button)').textContent();
	const res = p.waitForResponse((r) => r.url().endsWith('/api/items/update'));
	await p.click('aside.detail h2 button');
	await p.fill('aside.detail textarea.title-input', '[forbid] nope');
	await p.keyboard.press('Enter');
	if ((await res).status() !== 403) throw new Error(`expected 403, got ${(await res).status()}`);
	await p.waitForSelector(`.toast.error:has-text("You don't have permission")`);
	if ((await p.locator('aside.detail h2:has(button)').textContent()) !== before) throw new Error('title not rolled back');
});

step('Escape in the title editor cancels without saving (review M1)', async (p) => {
	await p.waitForSelector('aside.detail article');
	const title = await p.locator('aside.detail h2:has(button)').textContent();
	const before = await writes();
	await p.click('aside.detail h2 button');
	await p.fill('aside.detail textarea.title-input', 'ESCAPED TITLE');
	await p.keyboard.press('Escape');
	await p.waitForTimeout(600);
	if ((await writes()) !== before) throw new Error('Escape sent a write to GitLab');
	if ((await p.locator('aside.detail h2:has(button)').textContent()) !== title) throw new Error('title changed after Escape');
});

step('edit the description in the side panel: full Markdown loads, Ctrl+Enter saves', async (p) => {
	await p.waitForSelector('aside.detail article');
	await p.click('aside.detail button:has-text("description")');
	const ta = p.locator('aside.detail textarea[aria-label^="Description"]');
	await ta.waitFor();
	const before = await writes();
	await ta.fill(`${await ta.inputValue()}\n\nEdited by the smoke test.`);
	await p.keyboard.press('Control+Enter');
	await p.waitForSelector('.toast:has-text("Description saved")');
	if ((await writes()) !== before + 1) throw new Error('description save did not reach GitLab');
	await p.waitForSelector('aside.detail :text("Edited by the smoke test.")');
});

step('comments: the panel lists them, a new comment and a reply are saved', async (p) => {
	await p.waitForSelector('aside.detail section[aria-label="Comments"]');
	await p.waitForSelector('aside.detail section[aria-label="Comments"] :text-matches("No comments yet|Reply")');
	const before = await writes();
	const box = p.locator('aside.detail textarea[aria-label="New comment"]');
	await box.fill('/close\nCommented by the smoke test.');
	await p.keyboard.press('Control+Enter');
	await p.waitForSelector('aside.detail .comment :text("Commented by the smoke test.")');
	if ((await writes()) !== before + 1) throw new Error('comment did not reach GitLab');
	// Sent to GitLab as "\/close" (neutralized, so GitLab shows it instead of running it); shown here as "/close"
	await p.locator('aside.detail .comment .body', { hasText: /^\s*\/close\s*Commented by the smoke test\.\s*$/ }).waitFor();
	if ((await box.inputValue()) !== '') throw new Error('comment box not cleared after saving');
	const thread = p.locator('aside.detail .thread', { hasText: 'Commented by the smoke test.' });
	await thread.locator('button', { hasText: 'Reply' }).click();
	await thread.locator('textarea[aria-label="Reply"]').fill('Replied by the smoke test.');
	await thread.locator('button.primary', { hasText: 'Reply' }).click();
	await thread.locator('.replies :text("Replied by the smoke test.")').waitFor();
	if ((await writes()) !== before + 2) throw new Error('reply did not reach GitLab');
	// Markdown renders; HTML and unsafe links in the text are dropped
	const xss = '**bold** and `code` [docs](https://example.com) [bad](javascript:alert(1))\n<img src=x onerror="window.__xss=1"><script>window.__xss=2</script><b onclick="window.__xss=3">b</b>';
	await box.fill(xss);
	await p.keyboard.press('Control+Enter');
	const md = p.locator('aside.detail .comment .body', { hasText: 'and' }).last();
	await md.locator('strong', { hasText: 'bold' }).waitFor();
	await md.locator('code', { hasText: 'code' }).waitFor();
	const docs = md.locator('a', { hasText: 'docs' });
	if (!(await docs.getAttribute('href'))?.startsWith('https://example.com') || (await docs.getAttribute('target')) !== '_blank' || !(await docs.getAttribute('rel'))?.includes('noopener'))
		throw new Error('a Markdown link is not a safe new-tab link');
	if ((await md.locator('a', { hasText: 'bad' }).getAttribute('href')) !== null) throw new Error('a javascript: link survived');
	if (await md.locator('img, script, [onclick], [onerror]').count()) throw new Error('unsafe HTML survived sanitizing');
	if (await p.evaluate(() => window.__xss)) throw new Error('script ran from a comment');
	// Edit my own comment
	const mine = p.locator('aside.detail .comment', { hasText: 'Replied by the smoke test.' });
	await mine.hover();
	await mine.locator('button', { hasText: 'Edit' }).click();
	const editBox = p.locator('aside.detail textarea[aria-label="Edit comment"]');
	if ((await editBox.inputValue()) !== 'Replied by the smoke test.') throw new Error('the editor did not start from the comment text');
	await editBox.fill('Replied, then edited, by the smoke test.');
	await p.keyboard.press('Control+Enter');
	await p.locator('aside.detail .comment', { hasText: 'Replied, then edited, by the smoke test.' }).locator('.edited').waitFor();
	if ((await writes()) !== before + 4) throw new Error('edit did not reach GitLab');
	// Delete it, after the confirmation
	const edited = p.locator('aside.detail .comment', { hasText: 'Replied, then edited' });
	await edited.hover();
	await edited.locator('button', { hasText: 'Delete' }).click();
	await p.locator('[role="alertdialog"] button', { hasText: 'Delete comment' }).click();
	await p.waitForSelector('.toast:has-text("Comment deleted")');
	if (await p.locator('aside.detail .comment', { hasText: 'Replied, then edited' }).count()) throw new Error('deleted comment still shown');
	if ((await writes()) !== before + 5) throw new Error('delete did not reach GitLab');
	// Esc in the comment box leaves the box, not the panel
	await box.focus();
	await p.keyboard.press('Escape');
	await p.waitForSelector('aside.detail article');
});

step("comments by others: no Edit/Delete; internal notes marked; the kiosk reads them without internal notes", async (p, ctx, browser) => {
	const n = await itemWithSeededComments();
	await open(p, `/issue/${n}`);
	const others = p.locator('section[aria-label="Comments"] .comment', { hasText: 'split this into two smaller pieces' });
	await others.waitFor();
	await others.hover();
	if (await others.locator('button', { hasText: 'Edit' }).count()) throw new Error("someone else's comment offers Edit");
	await p.locator('section[aria-label="Comments"] .comment', { hasText: 'enterprise plan' }).locator('.internal').waitFor();
	const k = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const kp = await k.newPage();
	await kp.goto(BASE + '/kiosk/' + (process.env.KIOSK_KEY || 'fake-kiosk-key-0123456789abcdef'));
	await kp.waitForSelector('html[data-ready]');
	await kp.goto(BASE + `/issue/${n}`);
	await kp.locator('section[aria-label="Comments"] .comment', { hasText: 'split this into two smaller pieces' }).waitFor();
	if (await kp.locator('section[aria-label="Comments"] :text("enterprise plan")').count()) throw new Error('the kiosk shows an internal note');
	if (await kp.locator('section[aria-label="Comments"] textarea, section[aria-label="Comments"] button:has-text("Reply")').count())
		throw new Error('the kiosk offers to comment');
	const res = await kp.request.post(BASE + '/api/items/comments', {
		headers: { origin: BASE, 'content-type': 'application/json' },
		data: { itemId: `gid://gitlab/WorkItem/${n}`, body: 'from the kiosk' }
	});
	if (res.status() !== 403) throw new Error(`kiosk comment got ${res.status()}`);
	await k.close();
	await open(p, '/v/my-issues');
	await p.locator('.row .hit').first().click();
});

step('create issue (c) prefilled and opened, with Priority and Effort set in the dialog', async (p) => {
	const before = await writes();
	await p.keyboard.press('Escape');
	await p.locator('main').click({ position: { x: 5, y: 5 } });
	await p.keyboard.press('c');
	await p.waitForSelector('dialog.create input.title');
	await p.fill('dialog.create input.title', 'Created by the smoke test');
	const pick = async (name) => {
		const sel = p.locator(`dialog.create label:has-text("${name}") select`);
		await sel.waitFor();
		const label = (await sel.locator('option').nth(1).textContent()).trim();
		await sel.selectOption({ index: 1 });
		return label;
	};
	const prio = await pick('Priority');
	const effort = await pick('Effort');
	await p.click('dialog.create button.primary');
	await p.waitForSelector('.toast:has-text("Created")');
	if ((await writes()) !== before + 1) throw new Error('create did not reach GitLab');
	const panel = p.locator('aside.detail article');
	await panel.waitFor();
	for (const [name, label] of [['Priority', prio], ['Effort', effort]]) {
		const dd = panel.locator('dt', { hasText: name }).locator('xpath=following-sibling::dd[1]');
		if (!((await dd.textContent()) ?? '').includes(label)) throw new Error(`${name} "${label}" was not set on create`);
	}
});

step('delete: Cancel and Esc in the confirmation delete nothing', async (p) => {
	// The issue created in the previous step is open in the panel.
	await p.waitForSelector('aside.detail h2:has-text("Created by the smoke test")');
	const before = await writes();
	await p.click('aside.detail button:has-text("Delete issue…")');
	await p.waitForSelector('[role="alertdialog"]:has-text("can\'t be undone")');
	const focused = await p.evaluate(() => document.activeElement?.textContent?.trim());
	if (focused !== 'Cancel') throw new Error(`focus starts on "${focused}", not Cancel`);
	await p.click('[role="alertdialog"] button:has-text("Cancel")');
	await p.waitForSelector('[role="alertdialog"]', { state: 'detached' });
	await p.click('aside.detail button:has-text("Delete issue…")');
	await p.waitForSelector('[role="alertdialog"]');
	await p.keyboard.press('Escape');
	await p.waitForSelector('[role="alertdialog"]', { state: 'detached' });
	await p.waitForTimeout(300);
	if ((await writes()) !== before) throw new Error('cancelling sent a write to GitLab');
	await p.waitForSelector('aside.detail h2:has-text("Created by the smoke test")');
});

step('delete an issue through the panel’s confirmation', async (p) => {
	const before = await writes();
	await p.click('aside.detail button:has-text("Delete issue…")');
	await p.click('[role="alertdialog"] button.danger');
	await p.waitForSelector('.toast:has-text("Deleted")');
	await p.waitForSelector('[role="alertdialog"]', { state: 'detached' });
	if (await p.locator('aside.detail').count()) throw new Error('the panel of the deleted issue is still open');
	if (await p.locator('text=Created by the smoke test').count()) throw new Error('the deleted issue is still on the board');
	if ((await writes()) !== before + 1) throw new Error('delete did not reach GitLab once');
	// Not back after a reload either: GitLab (and the server cache) no longer have it.
	await p.reload();
	await p.waitForSelector('html[data-ready]');
	await p.waitForSelector('.list .row');
	if (await p.locator('text=Created by the smoke test').count()) throw new Error('the deleted issue came back after a reload');
});

step('board: drag a card to another column saves the status', async (p) => {
	await open(p, '/v/active');
	await p.waitForSelector('.card');
	const before = await writes();
	const src = p.locator('.cell[aria-label="To do"] .card').first();
	const ref = await src.locator('.ref').textContent();
	// A stepped mouse drag (Chromium starts native HTML5 drag-and-drop from real mouse moves).
	const a = await src.boundingBox();
	const t = await p.locator('.cell[aria-label="In progress"]').boundingBox();
	await p.mouse.move(a.x + 40, a.y + 20);
	await p.mouse.down();
	for (let i = 1; i <= 10; i++) await p.mouse.move(a.x + 40 + ((t.x + 60 - a.x - 40) * i) / 10, a.y + 20 + ((t.y + 40 - a.y - 20) * i) / 10);
	await p.mouse.up();
	await p.waitForSelector(`.cell[aria-label="In progress"] .card:has(.ref:text-is("${ref}"))`);
	for (let i = 0; i < 20 && (await writes()) === before; i++) await p.waitForTimeout(150);
	if ((await writes()) !== before + 1) throw new Error('drag did not reach GitLab');
});

step('board: Alt+Arrow moves the focused card (keyboard alternative)', async (p) => {
	const before = await writes();
	const card = p.locator('.cell[aria-label="In progress"] .card').first();
	const ref = await card.locator('.ref').textContent();
	await card.focus();
	await p.keyboard.press('Alt+ArrowRight');
	await p.waitForSelector(`.cell[aria-label="Blocked"] .card:has(.ref:text-is("${ref}"))`);
	for (let i = 0; i < 20 && (await writes()) === before; i++) await p.waitForTimeout(150);
	if ((await writes()) !== before + 1) throw new Error('keyboard move did not reach GitLab');
});

step('epics: list with progress and an epic page with its issues', async (p) => {
	await open(p, '/epics');
	await p.waitForSelector('[role="progressbar"]');
	await p.locator('a.tr').first().click();
	await p.waitForURL(/\/epics\/\d+/);
	await p.waitForSelector('.list .row');
});

step('projects: the sidebar links /project/<path>, which opens the project issues view', async (p) => {
	await open(p, '/');
	const link = p.locator('nav[aria-label="Board navigation"] h2:text-is("Projects") + ul a', { hasText: 'Web' });
	await link.click();
	await p.waitForURL('**/project/acme/platform/web');
	await open(p, '/v/project-boards');
	await p.locator('h1', { hasText: 'Project boards' }).first().waitFor();
});

step('command palette jumps to a view', async (p) => {
	await p.keyboard.press('Escape');
	await p.keyboard.press('Control+k');
	await p.waitForSelector('[aria-label="Command palette"] input');
	await p.keyboard.type('by priority');
	await p.keyboard.press('Enter');
	await p.waitForURL('**/v/by-priority');
});

step('save a modified view and find it after reload', async (p) => {
	await open(p, '/v/my-issues');
	await p.click('button:has-text("Display")');
	await p.locator('[aria-label="Display options"] select').first().selectOption({ label: 'Priority' });
	await p.keyboard.press('Escape');
	await p.waitForURL('**?v=*');
	await p.click('button:has-text("Save as new view")');
	await p.waitForURL(/\/v\/u-/);
	await p.reload();
	await p.waitForSelector('nav >> text=My issues (copy)');
});

step('a cross-origin write is refused', async (p) => {
	const res = await p.request.post(BASE + '/api/items/update', {
		headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
		data: { itemId: 'gid://gitlab/WorkItem/2000', field: 'native:weight', value: 1 }
	});
	if (res.status() !== 403) throw new Error(`cross-origin write got ${res.status()}`);
});

step('labels: create, rename and delete on /labels, and the board picks each change up', async (p) => {
	const boardLabels = () =>
		p.evaluate(async () => (await (await fetch('/api/board')).json()).board.registry.fields.find((f) => f.key === 'native:labels').options.map((o) => o.label));
	await open(p, '/');
	await p.locator('nav[aria-label="Board navigation"] a[href="/labels"]').click();
	await p.waitForURL('**/labels');
	const list = p.locator('ul.list[aria-busy="false"]');
	await list.locator('.chip', { hasText: 'tech debt' }).waitFor();
	// Create
	await p.click('button:has-text("New label")');
	await p.fill('.new input[placeholder^="e.g."]', 'smoke label');
	await p.click('.new button:has-text("Create label")');
	await list.locator('.chip', { hasText: 'smoke label' }).waitFor();
	if (!(await boardLabels()).includes('smoke label')) throw new Error('a new label is not on the board');
	// Rename
	await list.locator('li', { has: p.locator('.chip', { hasText: 'smoke label' }) }).locator('button:has-text("Edit")').click();
	await list.locator('li form input[placeholder^="e.g."]').fill('smoke renamed');
	await list.locator('li form button:has-text("Save")').click();
	await list.locator('.chip', { hasText: 'smoke renamed' }).waitFor();
	const renamed = await boardLabels();
	if (!renamed.includes('smoke renamed') || renamed.includes('smoke label')) throw new Error(`the board kept the old name: ${renamed}`);
	// Delete, after the confirmation
	await list.locator('li', { has: p.locator('.chip', { hasText: 'smoke renamed' }) }).locator('button:has-text("Delete")').click();
	await p.click('dialog[open] button:has-text("Delete label")');
	await p.waitForSelector('text=Deleted label “smoke renamed”');
	if ((await boardLabels()).includes('smoke renamed')) throw new Error('a deleted label is still on the board');
	// A project lists only its own labels
	await p.selectOption('.where select', { label: 'API · acme/platform/api' });
	await list.locator('.chip', { hasText: 'flaky' }).waitFor();
	if (await list.locator('.chip', { hasText: 'tech debt' }).count()) throw new Error('a project lists group labels as its own');
});

step('Prioritization section: priority × effort renders (no Eisenhower), Display is hidden, views have no Matrix', async (p) => {
	await open(p, '/');
	const nav = p.locator('nav[aria-label="Board navigation"]');
	await nav.locator('h2', { hasText: 'Prioritization' }).waitFor();
	if (await nav.locator('a[href="/p/standup"]').count()) throw new Error('the Eisenhower tool is still listed');
	await nav.locator('a[href="/p/priority-effort"]').click();
	await p.waitForURL('**/p/priority-effort');
	await p.waitForSelector('text=Quick wins');
	if (await p.locator('button:has-text("Display")').count()) throw new Error('tool page shows the Display menu');
	await open(p, '/v/my-issues');
	await p.click('button:has-text("Display")');
	if (await p.locator('[aria-label="Layout"] button', { hasText: 'Matrix' }).count()) throw new Error('views still offer a Matrix layout');
	await p.keyboard.press('Escape');
});

step('the sidebar hides completely and comes back (button, tab, [ key, remembered)', async (p) => {
	await open(p, '/p/priority-effort');
	const width = () => p.$eval('main.main', (m) => m.getBoundingClientRect().width);
	const before = await width();
	await p.click('button[aria-label="Hide sidebar"]');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	if ((await width()) <= before) throw new Error('hiding the sidebar did not widen the content');
	await p.reload();
	await p.waitForSelector('html[data-ready]');
	if (!(await p.locator('button[aria-label="Show sidebar"]').count())) throw new Error('hidden sidebar not remembered');
	await p.keyboard.press('[');
	await p.waitForSelector('button[aria-label="Hide sidebar"]');
	await p.keyboard.press('[');
	await p.click('button[aria-label="Show sidebar"]');
	await p.locator('nav a[href="/v/my-issues"]').waitFor();
});

step('full issue page: open from the panel, links, Esc back, sub-issues, not found', async (p) => {
	const path = () => new URL(p.url()).pathname;
	await open(p, '/v/my-issues');
	await p.locator('.row .hit').first().click();
	await p.waitForSelector('aside.detail article');
	if (new URL(p.url()).search) throw new Error(`the side panel changed the URL: ${p.url()}`);
	// Panel → full page; the side panel stays closed for it
	await p.click('aside.detail a[aria-label="Open as page"]');
	await p.waitForURL(/\/issue\/\d+$/);
	await p.waitForSelector('article.page');
	const issueUrl = path();
	if (await p.locator('aside.detail').count()) throw new Error('side panel shown next to the full page');
	// Shortcuts act on the page's item: S opens the status editor in Properties
	await p.keyboard.press('s');
	await p.waitForSelector('aside.props [role="dialog"], aside.props [role="listbox"]');
	await p.keyboard.press('Escape');
	if (await p.locator('aside.detail').count()) throw new Error('S opened the side panel');
	// The ••• menu has the item actions; the Properties column can be hidden and comes back
	await p.click('button[title="More actions"]');
	await p.waitForSelector('[role="dialog"] >> text=Copy ID');
	await p.keyboard.press('Escape');
	await p.click('button[aria-label="Hide properties"]');
	await p.waitForSelector('aside.props', { state: 'detached' });
	await p.click('button[aria-label="Show properties"]');
	await p.waitForSelector('aside.props');
	// Parent link → the parent's page; Esc goes back, twice back to the list
	const crumb = p.locator('article.page a.crumb').first();
	if (await crumb.count()) {
		await crumb.click();
		await p.waitForFunction((u) => location.pathname !== u, issueUrl);
		await p.waitForSelector('article.page h3:has-text("Child items")');
		if (!(await p.locator(`article.page a.child[href="${issueUrl}"]`).count())) throw new Error('parent page does not list the issue as a sub-issue');
		await p.keyboard.press('Escape');
		await p.waitForFunction((u) => location.pathname === u, issueUrl);
		await p.waitForSelector('article.page a.crumb'); // the issue's page is back (the epic has no parent)
	}
	await p.keyboard.press('Escape');
	await p.waitForURL('**/v/my-issues');
	// A link opened fresh: with ?sidebar=hidden, and Esc goes home (keeping the sidebar param)
	await open(p, issueUrl + '?sidebar=hidden');
	await p.waitForSelector('article.page');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	await p.keyboard.press('Escape');
	await p.waitForFunction((u) => location.pathname !== u, issueUrl);
	if (new URL(p.url()).searchParams.get('sidebar') !== 'hidden') throw new Error(`?sidebar=hidden lost going home: ${p.url()}`);
	await p.click('button[aria-label="Show sidebar"]');
	// Unknown item; the old ?issue= param does nothing
	await open(p, '/issue/999999');
	await p.waitForSelector('text=Issue not found');
	await open(p, '/v/my-issues?issue=' + issueUrl.split('/').pop());
	await p.waitForSelector('.list .row');
	await p.waitForTimeout(200);
	if (await p.locator('aside.detail').count()) throw new Error('?issue= still opens the panel');
});

step("child items follow GitLab's hierarchy: epic → epic | issue, issue → task", async (p) => {
	// An epic offers epics and issues
	await open(p, '/epics');
	await p.locator('a[href^="/epics/"]').first().waitFor();
	const epicId = (await p.locator('a[href^="/epics/"]').first().getAttribute('href')).split('/').pop();
	await open(p, `/issue/${epicId}`);
	await p.waitForSelector('article.page');
	await p.locator('article.page button:has-text("+ Add child item")').click();
	const kinds = await p.locator('[role="dialog"] .menu-item').allInnerTexts();
	if (kinds.join() !== 'Epic,Issue') throw new Error(`epic offers ${kinds}`);
	await p.keyboard.press('Escape');
	// An issue offers tasks: "New task" with the issue as parent, and only issues as possible parents
	await open(p, '/v/my-issues');
	await p.locator('.row .hit').first().click();
	await p.click('aside.detail a[aria-label="Open as page"]');
	await p.waitForSelector('article.page');
	const issueId = new URL(p.url()).pathname.split('/').pop();
	await p.locator('article.page button:has-text("+ Add task")').click();
	await p.waitForSelector('dialog[open] >> text=New task');
	const titleOf = (id) => p.evaluate(async (id) => (await (await fetch('/api/board')).json()).board.items.find((i) => i.id.endsWith('/' + id))?.title, id);
	const parent = p.locator('dialog[open] .picker-trigger');
	const issueTitle = await titleOf(issueId);
	if (!issueTitle || !(await parent.innerText()).includes(issueTitle)) throw new Error('task not preset under its issue');
	// The parent list is searchable; Escape closes only the list, a second one the dialog
	await parent.click();
	const epicTitle = await titleOf(epicId);
	if (epicTitle && (await p.locator('dialog[open] .parent-list [role="option"]', { hasText: epicTitle }).count())) throw new Error('an epic is offered as a task parent');
	await p.keyboard.press('Escape');
	await p.waitForSelector('dialog[open] .parent-list', { state: 'detached' });
	await p.keyboard.press('Escape');
	await p.waitForSelector('dialog[open]', { state: 'detached' });
});

step('?sidebar=hidden hides the sidebar and stays until you show it', async (p) => {
	const q = () => new URL(p.url()).searchParams;
	const has = (name, value) =>
		p.waitForFunction(([n, v]) => {
			const got = new URL(location.href).searchParams.get(n);
			return v === undefined ? got === null : v === '*' ? got !== null : got === v;
		}, [name, value]);
	// Toggling the sidebar never writes it into the URL
	await open(p, '/v/my-issues');
	await p.keyboard.press('[');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	await p.waitForTimeout(200);
	if (q().has('sidebar')) throw new Error('toggling the sidebar put it in the URL');
	await p.keyboard.press('[');
	await p.waitForSelector('button[aria-label="Hide sidebar"]');
	// With the param: hidden, and kept through a view change (?v=) and a reload
	await open(p, '/v/my-issues?sidebar=hidden');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	await p.click('button:has-text("Display")');
	await p.click('[aria-label="Layout"] button:has-text("Board")');
	await has('v', '*');
	if (q().get('sidebar') !== 'hidden') throw new Error(`view change dropped ?sidebar=hidden: ${p.url()}`);
	await p.keyboard.press('Escape'); // close the Display popover
	await p.reload();
	await p.waitForSelector('html[data-ready]');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	// The epics list writes its own query string and must keep it
	await open(p, '/epics?sidebar=hidden');
	await p.locator('input[type="search"], input[placeholder*="Search" i]').first().fill('x');
	await has('q', 'x');
	if (q().get('sidebar') !== 'hidden') throw new Error(`epics dropped ?sidebar=hidden: ${p.url()}`);
	// Showing the sidebar yourself drops the param; hiding it again doesn't bring it back
	await p.keyboard.press('Escape');
	await p.click('button[aria-label="Show sidebar"]');
	await has('sidebar', undefined);
	await p.keyboard.press('[');
	await p.waitForSelector('button[aria-label="Show sidebar"]');
	await p.waitForTimeout(200);
	if (q().has('sidebar')) throw new Error('toggling the sidebar put it back in the URL');
	await p.keyboard.press('['); // shown again, as the steps after this expect
});

step('an old matrix share link opens as a list with a notice', async (p) => {
	const LZ = require('lz-string');
	const old = {
		version: 1, id: 'old', name: 'Old matrix', layout: 'matrix',
		filter: { op: 'and', rules: [] }, orderBy: [],
		display: { properties: [], subIssues: 'flat', showEmptyGroups: false, completed: 'none' },
		matrix: { x: { field: { field: 'native:weight' } }, y: { field: { name: 'Priority' } } }
	};
	await open(p, '/v/shared?v=' + LZ.compressToEncodedURIComponent(JSON.stringify(old)));
	await p.waitForSelector('text=moved to Prioritization');
	if (await p.locator('[aria-label="Value vs effort matrix"]').count()) throw new Error('old link still drew a matrix');
});

step('the kiosk shows config views and cannot write', async (p, ctx, browser) => {
	const k = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const kp = await k.newPage();
	await kp.goto(BASE + '/kiosk/' + (process.env.KIOSK_KEY || 'fake-kiosk-key-0123456789abcdef') + '?sidebar=hidden');
	await kp.waitForSelector('html[data-ready]');
	// ?sidebar=hidden is passed through the kiosk redirect and survives a reload
	if (new URL(kp.url()).search !== '?sidebar=hidden') throw new Error(`kiosk redirect lost ?sidebar=hidden: ${kp.url()}`);
	await kp.waitForSelector('button[aria-label="Show sidebar"]');
	await kp.reload();
	await kp.waitForSelector('html[data-ready]');
	await kp.waitForSelector('button[aria-label="Show sidebar"]');
	await kp.click('button[aria-label="Show sidebar"]');
	await kp.waitForSelector('text=Kiosk · read-only');
	// KIOSK_VIEWS lists "priority-effort" (a prioritization tool) first, so "/" opens it
	if (process.env.KIOSK_VIEWS?.startsWith('priority-effort')) await kp.waitForSelector('[aria-label="Value vs effort matrix"]');
	if (await kp.locator('text=New issue').count()) throw new Error('kiosk offers "New issue"');
	const res = await kp.request.post(BASE + '/api/items/update', {
		headers: { origin: BASE, 'content-type': 'application/json' },
		data: { itemId: 'gid://gitlab/WorkItem/2000', field: 'native:weight', value: 1 }
	});
	if (res.status() !== 403) throw new Error(`kiosk write got ${res.status()}`);
	const del = await kp.request.post(BASE + '/api/items/delete', {
		headers: { origin: BASE, 'content-type': 'application/json' },
		data: { itemId: 'gid://gitlab/WorkItem/2000' }
	});
	if (del.status() !== 403) throw new Error(`kiosk delete got ${del.status()}`);
	// Labels are managed by signed-in users only, never by the kiosk (even with KIOSK_EDIT)
	if (await kp.locator('nav a[href="/labels"]').count()) throw new Error('kiosk links to /labels');
	if ((await kp.request.get(BASE + '/api/labels')).status() !== 403) throw new Error('kiosk can list labels');
	const label = await kp.request.post(BASE + '/api/labels', {
		headers: { origin: BASE, 'content-type': 'application/json' },
		data: { namespace: 'group', name: 'kiosk', color: '#ffffff' }
	});
	if (label.status() !== 403) throw new Error(`kiosk label create got ${label.status()}`);
	await k.close();
});

(async () => {
	const browser = await chromium.launch();
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const p = await ctx.newPage();
	p.setDefaultTimeout(8000);
	const errors = [];
	p.on('pageerror', (e) => errors.push(e.message));
	if (process.env.SMOKE_DEBUG) {
		p.on('console', (m) => console.log('  console:', m.text().slice(0, 300)));
		p.on('crash', () => console.log('  PAGE CRASHED'));
	}
	let failed = 0;
	for (const s of steps) {
		if (only.length && !only.some((o) => s.name.includes(o)) && !s.name.startsWith('sign in')) continue;
		const t = Date.now();
		try {
			await s.fn(p, ctx, browser);
			console.log(`✓ ${s.name} (${Date.now() - t} ms)`);
		} catch (err) {
			failed++;
			console.log(`✗ ${s.name}: ${err.message.split('\n')[0]}`);
			console.log(`    at ${p.url()}`);
			await p.screenshot({ path: `smoke-failure-${steps.indexOf(s)}.png` }).catch(() => {});
		}
	}
	if (errors.length) {
		failed++;
		console.log('✗ page errors:', errors);
	}
	await browser.close();
	console.log(failed ? `${failed} failed` : 'all passed');
	process.exit(failed ? 1 : 0);
})();
