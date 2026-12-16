/**
 * A tiny fake GitLab for local demos, screenshots and Playwright smoke tests.
 * NOT a GitLab emulator: it answers exactly the operations the board sends (by operation name),
 * in the shapes from src/lib/server/gitlab/fixtures/, and keeps mutations in memory.
 *
 *   node scripts/fake-gitlab.mjs            # listens on http://localhost:4010
 *   FAKE_GITLAB_PORT=4011 node scripts/fake-gitlab.mjs
 *   FAKE_TOKEN_SCOPES=api node scripts/fake-gitlab.mjs   # kiosk token with api, for KIOSK_EDIT=true
 *
 * Then run the board with GITLAB_URL=http://localhost:4010 (see README → "Try it without GitLab").
 * OAuth: /oauth/authorize redirects straight back with a code (no login screen).
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', 'src', 'lib', 'server', 'gitlab', 'fixtures');
const PORT = Number(process.env.FAKE_GITLAB_PORT ?? 4010);
const BASE = `http://localhost:${PORT}`;
// Scopes /personal_access_tokens/self reports for GITLAB_TOKEN, e.g. FAKE_TOKEN_SCOPES=api to try KIOSK_EDIT
const TOKEN_SCOPES = (process.env.FAKE_TOKEN_SCOPES ?? 'read_api').split(',').map((s) => s.trim()).filter(Boolean);
const SCOPE = process.env.FAKE_GITLAB_SCOPE ?? 'api';

const caps = JSON.parse(readFileSync(join(fixtures, 'capabilities.json'), 'utf8'));
caps.dateValue = { name: 'WorkItemDateFieldValue' };
const schema = JSON.parse(readFileSync(join(fixtures, 'schema.json'), 'utf8'));
// The demo has no unknown-type field noise in the main list, but keeps one to show read-only text.
const group = schema.group;
group.groupMembers.nodes.push(
	{ user: { id: 'gid://gitlab/User/103', username: 'kim', name: 'Kim Lee' } },
	{ user: { id: 'gid://gitlab/User/104', username: 'priya', name: 'Priya Shah' } },
	{ user: { id: 'gid://gitlab/User/105', username: 'jo', name: 'Jo Park' } }
);
group.projects.nodes.push({ id: 'gid://gitlab/Project/24', name: 'Data', fullPath: 'acme/platform/data', webUrl: 'https://gitlab.example.com/acme/platform/data', archived: false });
group.labels.nodes = group.labels.nodes.filter((l) => l.title !== 'customer');
group.labels.nodes.push(
	{ id: 'gid://gitlab/GroupLabel/305', title: 'area::data', color: '#8f6fd6' },
	{ id: 'gid://gitlab/GroupLabel/306', title: 'tech debt', color: '#e2a03f' }
);
// Four efforts, biggest first like the other options (GitLab's order is the ranking): X-Large, Large, Medium, Small
group.customFields.nodes
	.find((f) => f.name === 'Effort')
	.selectOptions.unshift({ id: 'gid://gitlab/Issuables::CustomFieldSelectOption/84', value: 'X-Large' });

// "Parked": a custom status in the To do category (open), for work put aside for now. The
// prioritization board lists it in its own box, off the canvas.
for (const t of group.workItemTypes.nodes.filter((t) => t.name === 'Issue'))
	for (const d of t.widgetDefinitions ?? [])
		d.allowedStatuses?.push({ id: 'gid://gitlab/WorkItems::Statuses::Custom::Status/32', name: 'Parked', color: '#8a6d3b', category: 'TO_DO' });
const users = Object.fromEntries(group.groupMembers.nodes.map((m) => [m.user.id, m.user]));
// Profile pictures: some members uploaded one (served below), the rest have none and show initials.
const AVATAR_COLORS = { 101: '#3b7dd8', 104: '#3ba86b' };
for (const u of Object.values(users)) {
	const n = u.id.split('/').pop();
	// Kim (103) has a picture that won't load (404 here): the board falls back to initials.
	u.avatarUrl = AVATAR_COLORS[n] || n === '103' ? `${BASE}/uploads/-/system/user/avatar/${n}/avatar.svg` : null;
}
schema.currentUser.avatarUrl = users[schema.currentUser.id]?.avatarUrl ?? null;
/** A stand-in "photo": a head and shoulders on a colored background. */
const avatarSvg = (color) =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${color}"/><circle cx="32" cy="25" r="12" fill="#fff" opacity=".9"/><path d="M10 64c2-14 11-20 22-20s20 6 22 20z" fill="#fff" opacity=".9"/></svg>`;
const statuses = new Map();
for (const t of group.workItemTypes.nodes)
	for (const d of t.widgetDefinitions ?? []) for (const s of d.allowedStatuses ?? []) statuses.set(s.id, s);
const labelsById = Object.fromEntries(group.labels.nodes.map((l) => [l.id, l]));
// Project labels: not in the group's schema list (GitLab's group.labels has group labels only),
// but usable on that project's items and managed on the /labels page through REST.
const projectLabels = {
	'acme/platform/api': [{ id: 'gid://gitlab/ProjectLabel/601', title: 'flaky', color: '#ed9121', description: 'Fails now and then' }],
	'acme/platform/web': [],
	'acme/platform/data': []
};
for (const list of Object.values(projectLabels)) for (const l of list) labelsById[l.id] = l;
let nextLabelId = 700;
const milestonesById = Object.fromEntries(group.milestones.nodes.map((m) => [m.id, m]));
const iterationsById = Object.fromEntries(group.iterations.nodes.map((m) => [m.id, m]));
const fieldsById = Object.fromEntries(group.customFields.nodes.map((f) => [f.id, f]));
const typesByName = Object.fromEntries(group.workItemTypes.nodes.map((t) => [t.name, t]));
const typesById = Object.fromEntries(group.workItemTypes.nodes.map((t) => [t.id, t]));
const projects = Object.fromEntries(group.projects.nodes.map((p) => [p.fullPath, p]));

// ---- Deterministic demo data ------------------------------------------------------------------

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const NOW = Date.parse(process.env.FAKE_GITLAB_NOW ?? new Date().toISOString());
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();
const dateIn = (d) => new Date(NOW + d * 86_400_000).toISOString().slice(0, 10);

const S = {
	triage: 'gid://gitlab/WorkItems::Statuses::Custom::Status/30',
	todo: 'gid://gitlab/WorkItems::Statuses::SystemDefined::Status/1',
	doing: 'gid://gitlab/WorkItems::Statuses::SystemDefined::Status/2',
	done: 'gid://gitlab/WorkItems::Statuses::SystemDefined::Status/3',
	wont: 'gid://gitlab/WorkItems::Statuses::SystemDefined::Status/4',
	blocked: 'gid://gitlab/WorkItems::Statuses::Custom::Status/31',
	parked: 'gid://gitlab/WorkItems::Statuses::Custom::Status/32'
};
const PRIO = fieldsById['gid://gitlab/Issuables::CustomField/7'];
const EFFORT = fieldsById['gid://gitlab/Issuables::CustomField/8'];
const COMP = fieldsById['gid://gitlab/Issuables::CustomField/9'];

/** The group every fake epic lives in */
const GROUP_PATH = 'acme/platform';
/** FAKE_GITLAB_YEAR: the group the team used before moving to acme/platform (try WRAPPED_GROUPS=acme/legacy) */
const LEGACY_GROUP = 'acme/legacy';

/** Raw items, in GitLab's shape, keyed by id */
const items = new Map();
let nextIid = { 'acme/platform': 10, 'acme/platform/api': 100, 'acme/platform/web': 200, 'acme/platform/data': 300 };
let nextId = 2000;

function makeItem({ type = 'Issue', path, title, desc = '', status, assignees = [], labels = [], weight = null, due = null, start = null, parent = null, prio, effort, comps = [], points = null, customer = null, milestone = null, iteration = null, closedDays = null, updatedDays = 1, createdIso = null, closedIso = null, extra = {} }) {
	const id = `gid://gitlab/WorkItem/${nextId++}`;
	nextIid[path] ??= 1;
	const iid = nextIid[path]++;
	const isEpic = type === 'Epic';
	const closed = closedDays !== null || closedIso !== null;
	const closedAt = closedIso ?? (closed ? daysAgo(closedDays) : null);
	const raw = {
		id,
		iid: String(iid),
		title,
		state: closed ? 'CLOSED' : 'OPEN',
		createdAt: createdIso ?? daysAgo(40 + Math.floor(rnd() * 40)),
		updatedAt: closedAt ?? daysAgo(updatedDays),
		closedAt,
		webUrl: isEpic ? `${BASE}/groups/${path}/-/epics/${iid}` : `${BASE}/${path}/-/work_items/${iid}`,
		reference: isEpic ? `${path}&${iid}` : `${path}#${iid}`,
		workItemType: { id: typesByName[type].id, name: type },
		namespace: isEpic
			? { id: 'gid://gitlab/Group/9', fullPath: path, name: 'Platform' }
			: projects[path]
				? { id: `gid://gitlab/Namespaces::ProjectNamespace/${projects[path].id.split('/').pop()}`, fullPath: path, name: projects[path].name }
				: { id: `gid://gitlab/Namespaces::ProjectNamespace/${path}`, fullPath: path, name: path.split('/').pop() },
		_: { status, assignees, labels, weight, due, start, parent, prio, effort, comps, points, customer, milestone, iteration, desc, extra }
	};
	items.set(id, raw);
	return id;
}

function opt(field, label) {
	return label ? field.selectOptions.find((o) => o.value === label)?.id ?? null : null;
}

const E1 = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Payments v2', desc: 'Move payments to the new provider before the Q4 freeze.', start: dateIn(-60), due: dateIn(40) });
const E2 = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Onboarding revamp', desc: 'Cut time-to-first-value in half.', start: dateIn(-20), due: dateIn(70) });
const E3 = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Observability', desc: 'Dashboards and alerts for every service.' });
const E4 = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Data platform', desc: 'Faster imports, exports and reporting.' });

const people = Object.keys(users);
const issues = [
	['acme/platform/api', 'Checkout fails for EU customers with a VAT id', E1, 'Critical', 'Medium', S.doing, 5],
	['acme/platform/api', 'Retry webhook deliveries with backoff', E1, 'High', 'Large', S.todo, 3],
	['acme/platform/web', 'New card form with inline validation', E1, 'High', 'Medium', S.doing, 3],
	['acme/platform/api', 'Refunds are not idempotent', E1, 'Critical', 'Small', S.blocked, 2],
	['acme/platform/api', 'Remove the legacy payment adapter', E1, 'Low', 'X-Large', S.todo, 5],
	['acme/platform/web', 'Welcome checklist on the dashboard', E2, 'Medium', 'Medium', S.todo, 2],
	['acme/platform/web', 'Invite teammates from the empty state', E2, 'High', 'Small', S.doing, 1],
	['acme/platform/api', 'Sign in with a magic link', E2, 'Medium', 'Large', S.triage, null],
	['acme/platform/web', 'Sample project for new workspaces', E2, 'Low', 'Small', S.todo, 1],
	['acme/platform/api', 'Trace ids in every log line', E3, 'Medium', 'Small', S.doing, 2],
	['acme/platform/api', 'Alert on queue depth', E3, 'High', 'Small', S.todo, 1],
	['acme/platform/web', 'Error budget dashboard', E3, 'Low', 'Medium', S.todo, 3],
	['acme/platform/data', 'Export reports as CSV', E4, 'High', 'X-Large', S.todo, 8],
	['acme/platform/data', 'Nightly backfill job', E4, 'Medium', 'Medium', S.doing, 3],
	['acme/platform/data', 'Import fails on files over 2 GB', E4, 'Critical', 'Small', S.todo, 1],
	['acme/platform/api', 'Rate limit the public search endpoint', null, 'High', 'Small', S.todo, 2],
	['acme/platform/web', 'Dark mode for the settings page', null, 'Low', 'Small', S.todo, 1],
	['acme/platform/web', 'Upgrade the charting library', null, 'Medium', null, S.triage, 2],
	['acme/platform/api', 'Slow query on the audit log', null, null, null, S.triage, null],
	['acme/platform/data', 'Saved search alerts', null, 'Medium', 'Medium', S.todo, null],
	// Parked for now: off the canvas, listed in the board's Parked box
	['acme/platform/web', 'Offline mode for the mobile web app', E2, 'Medium', 'X-Large', S.parked, 8],
	['acme/platform/api', 'GraphQL subscriptions for order updates', E1, 'Low', 'Large', S.parked, 5],
	['acme/platform/data', 'Move reporting to a columnar warehouse', E4, 'High', 'X-Large', S.parked, 13]
];
issues.forEach(([path, title, parent, prio, effort, status, weight], i) => {
	makeItem({
		path,
		title,
		parent,
		prio,
		effort,
		status,
		weight,
		desc: `## Context\n${title}. Reported by the **support** team.\n\n- [x] reproduce\n- [ ] fix\n- [ ] add a test`,
		assignees: i % 5 === 4 ? [] : [people[i % people.length]],
		labels: [
			...(i % 3 === 0 ? ['gid://gitlab/GroupLabel/301'] : []),
			path.endsWith('api') ? 'gid://gitlab/GroupLabel/302' : path.endsWith('web') ? 'gid://gitlab/GroupLabel/303' : 'gid://gitlab/GroupLabel/305'
		],
		due: i % 4 === 0 ? dateIn((i % 7) * 3 - 2) : null,
		comps: i % 2 ? ['API'] : ['Web', 'Billing'].slice(0, (i % 3) + 1),
		points: i % 3 ? (i % 8) + 1 : null,
		customer: i % 6 === 0 ? 'Big Co' : null,
		milestone: i % 2 ? 'gid://gitlab/Milestone/401' : null,
		iteration: i % 3 === 0 ? 'gid://gitlab/Iteration/501' : null,
		updatedDays: (i % 9) + 0.2
	});
});
// FAKE_GITLAB_EXTRA=N: N more generic open issues, to see how the views and matrices cope with volume.
// Deterministic (uses rnd), spread over every priority, effort, weight and status.
const EXTRA = Math.max(0, Math.min(500, Number(process.env.FAKE_GITLAB_EXTRA ?? 0) || 0));
{
	const verbs = ['Refactor', 'Document', 'Speed up', 'Add tests for', 'Clean up', 'Monitor', 'Simplify', 'Migrate', 'Audit', 'Cache'];
	const things = ['the billing service', 'user settings', 'the search index', 'report exports', 'the admin panel', 'webhooks', 'session handling', 'the import pipeline', 'email templates', 'feature flags', 'the public API docs', 'background jobs'];
	const prios = ['Critical', 'High', 'Medium', 'Low'];
	const efforts = ['Small', 'Medium', 'Large', 'X-Large'];
	const statuses = [S.todo, S.todo, S.doing, S.doing, S.blocked, S.triage];
	const paths = ['acme/platform/api', 'acme/platform/web', 'acme/platform/data'];
	const epics = [E1, E2, E3, E4, null];
	for (let n = 0; n < EXTRA; n++) {
		makeItem({
			path: paths[n % paths.length],
			title: `${verbs[n % verbs.length]} ${things[(n * 7) % things.length]}`,
			parent: epics[(n * 3) % epics.length],
			prio: prios[Math.floor(rnd() * prios.length)],
			effort: efforts[Math.floor(rnd() * efforts.length)],
			status: statuses[Math.floor(rnd() * statuses.length)],
			weight: [1, 2, 3, 5, 8][Math.floor(rnd() * 5)],
			assignees: n % 4 ? [people[n % people.length]] : [],
			updatedDays: (n % 9) + 0.5
		});
	}
}

// A few tasks under issues
const firstIssue = [...items.values()].find((r) => r.title.startsWith('Checkout fails')).id;
makeItem({ type: 'Task', path: 'acme/platform/api', title: 'Write a failing test for the VAT case', parent: firstIssue, status: S.done, assignees: [people[1]], closedDays: 1 });
makeItem({ type: 'Task', path: 'acme/platform/api', title: 'Patch the tax calculator', parent: firstIssue, status: S.doing, assignees: [people[1]] });
// Recently completed / canceled
makeItem({ path: 'acme/platform/api', title: 'Rotate the payment provider keys', parent: E1, prio: 'High', effort: 'Small', status: S.done, weight: 1, closedDays: 0.5, assignees: [people[0]] });
makeItem({ path: 'acme/platform/web', title: 'Fix the pricing page layout on Safari', prio: 'Medium', effort: 'Small', status: S.done, weight: 1, closedDays: 3, assignees: [people[2]] });
makeItem({ path: 'acme/platform/web', title: 'Old onboarding tour', parent: E2, prio: 'Low', status: S.wont, closedDays: 5 });
makeItem({ path: 'acme/platform/data', title: 'Columnar storage spike', parent: E4, prio: 'Low', effort: 'Medium', status: S.done, closedDays: 20 });

// FAKE_GITLAB_YEAR=1: a year of history for /wrapped (the year in review): issues closed and
// canceled since 1 January, two epics that landed, merged merge requests, reactions, comments.
// Off by default, so the board's own demo, screenshots and smoke tests stay as they are.
const mergeRequests = [];
if (process.env.FAKE_GITLAB_YEAR) {
	let s2 = 11;
	const r2 = () => ((s2 = (s2 * 48271) % 2147483647) / 2147483647);
	const pick = (list) => list[Math.floor(r2() * list.length)];
	const now = new Date(NOW);
	const year = now.getFullYear();
	// A busy spring and autumn, a quiet July and December
	const monthWeight = [5, 6, 9, 8, 7, 6, 3, 5, 8, 11, 9, 4];
	// Thursday is the team's day; few weekend closes
	const dayWeight = [0.4, 1, 1.1, 1.2, 1.5, 1.1, 0.3];
	const hours = [9, 9, 10, 10, 10, 11, 11, 13, 13, 14, 14, 14, 15, 15, 16, 16, 17, 18, 21, 23, 0];
	function closeTime() {
		for (;;) {
			const m = (() => {
				let t = r2() * monthWeight.reduce((a, b) => a + b, 0);
				for (let i = 0; i < 12; i++) if ((t -= monthWeight[i]) < 0) return i;
				return 11;
			})();
			const d = new Date(year, m, 1 + Math.floor(r2() * 31), pick(hours), Math.floor(r2() * 60));
			if (d.getMonth() !== m || d.getTime() > NOW - 3600_000) continue;
			if (r2() > dayWeight[d.getDay()] / 1.5) continue;
			return d;
		}
	}
	const SSO = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Single sign-on for enterprise', createdIso: new Date(year - 1, 10, 3).toISOString(), closedIso: new Date(year, 5, 12, 15, 4).toISOString(), status: S.done });
	const MOB = makeItem({ type: 'Epic', path: 'acme/platform', title: 'Mobile app 1.0', createdIso: new Date(year, 1, 2).toISOString(), closedIso: new Date(year, 8, 25, 11, 30).toISOString(), status: S.done });
	const epicsFor = [E1, E1, E2, E3, E4, SSO, SSO, MOB, MOB, MOB, null, null];
	const featureLabel = { id: 'gid://gitlab/GroupLabel/307', title: 'feature', color: '#1f75cb' };
	group.labels.nodes.push(featureLabel);
	labelsById[featureLabel.id] = featureLabel;
	const LBL = { feature: featureLabel.id, api: 'gid://gitlab/GroupLabel/302', web: 'gid://gitlab/GroupLabel/303', data: 'gid://gitlab/GroupLabel/305', debt: 'gid://gitlab/GroupLabel/306' };
	const bug = 'gid://gitlab/GroupLabel/301';
	const verbs = ['Fix', 'Add', 'Improve', 'Refactor', 'Remove', 'Speed up', 'Document', 'Migrate', 'Test'];
	const things = ['login redirect loop', 'invoice PDF export', 'search ranking', 'flaky checkout test', 'rate limiter', 'settings page', 'webhook retries', 'SSO metadata parsing', 'push notifications', 'nightly import', 'audit log filters', 'mobile tab bar', 'dark mode contrast', 'CSV encoding', 'session timeout'];
	const paths = ['acme/platform/api', 'acme/platform/api', 'acme/platform/web', 'acme/platform/data'];
	const emojiPool = ['thumbsup', 'thumbsup', 'thumbsup', 'tada', 'tada', 'rocket', 'heart', 'eyes', 'fire', '100'];
	for (let n = 0; n < 240; n++) {
		const closed = closeTime();
		// Most issues take days, some minutes, a few over a year
		const ageDays = r2() < 0.08 ? r2() * 0.02 : r2() < 0.06 ? 300 + r2() * 400 : Math.pow(r2(), 2) * 45 + 0.2;
		const created = new Date(closed.getTime() - ageDays * 86_400_000);
		// The team moved to acme/platform in July: earlier work lives in the old group
		const path = closed.getMonth() < 6 ? `${LEGACY_GROUP}/app` : pick(paths);
		const who = people[Math.floor(Math.pow(r2(), 1.4) * people.length)];
		const pair = r2() < 0.12 ? [who, people[(people.indexOf(who) + 1) % people.length]] : [who];
		const canceled = r2() < 0.09;
		const isBug = r2() < 0.35;
		makeItem({
			path,
			title: `${pick(verbs)} ${pick(things)}`,
			parent: closed.getMonth() < 6 ? null : pick(epicsFor),
			status: canceled ? S.wont : S.done,
			assignees: pair,
			labels: [isBug ? bug : LBL.feature, path.endsWith('api') ? LBL.api : path.endsWith('web') ? LBL.web : LBL.data, ...(r2() < 0.15 ? [LBL.debt] : [])],
			createdIso: created.toISOString(),
			closedIso: closed.toISOString(),
			extra: {
				author: pick(people),
				closedBy: canceled ? people[2] : who,
				emoji: Array.from({ length: Math.floor(Math.pow(r2(), 3) * 9) }, () => pick(emojiPool)),
				discussions: Math.floor(Math.pow(r2(), 2.5) * 14),
				spent: r2() < 0.4 ? Math.round(r2() * 12) * 3600 : 0,
				mrs: canceled ? 0 : r2() < 0.7 ? 1 : 0,
				blocking: r2() < 0.1 ? 1 + Math.floor(r2() * 3) : 0
			}
		});
	}
	// Show-stealers: the most-discussed and most-loved issues, and the oldest one still open
	makeItem({ path: 'acme/platform/api', title: 'Should we rewrite the billing service in Rust?', status: S.wont, assignees: [people[0]], labels: [LBL.debt], createdIso: new Date(year, 2, 4, 10).toISOString(), closedIso: new Date(year, 4, 20, 16, 40).toISOString(), extra: { author: people[3], closedBy: people[2], discussions: 47, emoji: ['eyes', 'eyes', 'fire', 'thumbsup'] } });
	makeItem({ path: 'acme/platform/web', title: 'Dark mode', status: S.done, assignees: [people[1]], labels: [LBL.feature, LBL.web], parent: MOB, createdIso: new Date(year - 1, 6, 1).toISOString(), closedIso: new Date(year, 9, 9, 14, 2).toISOString(), extra: { author: people[4], emoji: ['thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'thumbsup', 'heart', 'heart', 'tada', 'tada', 'tada'], discussions: 12, mrs: 2 } });
	makeItem({ path: 'acme/platform/api', title: 'Upgrade to the new major version of the ORM', status: S.todo, labels: [LBL.debt, LBL.api], createdIso: new Date(year - 3, 3, 17).toISOString(), extra: { author: people[0], discussions: 9, emoji: ['eyes'] } });
	for (let n = 0; n < 30; n++) {
		makeItem({ path: pick(paths), title: `${pick(verbs)} ${pick(things)}`, status: pick([S.todo, S.todo, S.triage, S.doing]), assignees: r2() < 0.5 ? [pick(people)] : [], labels: [LBL.feature], createdIso: closeTime().toISOString(), extra: { author: pick(people) } });
	}
	for (let n = 0; n < 380; n++) {
		const author = people[Math.floor(Math.pow(r2(), 1.3) * people.length)];
		const additions = Math.round(Math.pow(r2(), 3) * 900) + 3;
		const deletions = author === people[3] ? Math.round(r2() * 1400) : Math.round(Math.pow(r2(), 3) * 500);
		const mergedAt = closeTime();
		mergeRequests.push({ group: mergedAt.getMonth() < 6 ? LEGACY_GROUP : GROUP_PATH, mergedAt: mergedAt.toISOString(), author, diffStatsSummary: { additions, deletions }, timeToMerge: Math.round((2 + Math.pow(r2(), 2) * 70) * 3600) });
	}
	mergeRequests.sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

// ---- Rendering raw items in GitLab's shape ------------------------------------------------------

function render(raw) {
	const d = raw._;
	const isEpic = raw.workItemType.name === 'Epic';
	const widgets = [
		{ type: 'DESCRIPTION', description: d.desc },
		{ type: 'ASSIGNEES', assignees: { nodes: d.assignees.map((id) => users[id]).filter(Boolean) } },
		{ type: 'LABELS', labels: { nodes: d.labels.map((id) => labelsById[id]).filter(Boolean) } },
		{ type: 'START_AND_DUE_DATE', startDate: d.start, dueDate: d.due }
	];
	const children = [...items.values()].filter((r) => r._.parent === raw.id);
	const counts = {};
	for (const c of children) {
		const t = c.workItemType.name;
		counts[t] ??= { all: 0, opened: 0, closed: 0 };
		counts[t].all++;
		counts[t][c.state === 'CLOSED' ? 'closed' : 'opened']++;
	}
	// Pretend older closed children exist too, so progress reflects GitLab's roll-up, not just the board.
	if (isEpic && counts.Issue) {
		counts.Issue.all += 2;
		counts.Issue.closed += 2;
	}
	widgets.push({
		type: 'HIERARCHY',
		parent: d.parent && items.get(d.parent)
			? { id: d.parent, title: items.get(d.parent).title, state: items.get(d.parent).state, workItemType: { name: items.get(d.parent).workItemType.name } }
			: d.parent ? { id: d.parent } : null,
		rolledUpCountsByType: Object.entries(counts).map(([name, c]) => ({ workItemType: { name }, countsByState: c }))
	});
	if (!isEpic) {
		widgets.push(
			{ type: 'MILESTONE', milestone: d.milestone ? milestonesById[d.milestone] : null },
			{ type: 'ITERATION', iteration: d.iteration ? iterationsById[d.iteration] : null },
			{ type: 'WEIGHT', weight: d.weight },
			{ type: 'STATUS', status: d.status ? statuses.get(d.status) ?? null : null }
		);
		const cfv = [];
		const typeName = raw.workItemType.name;
		for (const f of group.customFields.nodes) {
			const applies = !f.workItemTypes.length || f.workItemTypes.some((t) => t.name === typeName);
			if (!applies) continue;
			const ref = { id: f.id, name: f.name, fieldType: f.fieldType };
			if (f === PRIO) cfv.push({ customField: ref, selectedOptions: d.prio ? [{ id: opt(PRIO, d.prio) ?? d.prio, value: optLabel(PRIO, d.prio) }] : [] });
			else if (f === EFFORT) cfv.push({ customField: ref, selectedOptions: d.effort ? [{ id: opt(EFFORT, d.effort) ?? d.effort, value: optLabel(EFFORT, d.effort) }] : [] });
			else if (f === COMP) cfv.push({ customField: ref, selectedOptions: (d.comps ?? []).map((c) => ({ id: opt(COMP, c) ?? c, value: optLabel(COMP, c) })) });
			else if (f.fieldType === 'NUMBER') cfv.push({ customField: ref, numberValue: d.points });
			else if (f.fieldType === 'TEXT') cfv.push({ customField: ref, textValue: d.customer });
			else cfv.push({ customField: ref });
		}
		widgets.push({ type: 'CUSTOM_FIELDS', customFieldValues: cfv });
	}
	// Read by /wrapped (the year in review); the board's own query doesn't ask for them
	const x = d.extra ?? {};
	widgets.push(
		{ type: 'AWARD_EMOJI', upvotes: (x.emoji ?? []).filter((e) => e === 'thumbsup').length, downvotes: 0, awardEmoji: { nodes: (x.emoji ?? []).map((name) => ({ name })) } },
		{ type: 'TIME_TRACKING', totalTimeSpent: x.spent ?? 0, timeEstimate: null },
		{ type: 'DEVELOPMENT', closingMergeRequestsCount: x.mrs ?? 0 },
		{ type: 'LINKED_ITEMS', blockingCount: x.blocking ?? 0 }
	);
	const author = users[x.author ?? d.assignees[0] ?? people[0]] ?? null;
	const closedBy = raw.state === 'CLOSED' ? (users[x.closedBy ?? d.assignees[0] ?? people[0]] ?? null) : null;
	const { _, ...rest } = raw;
	return { ...rest, author, closedBy, userDiscussionsCount: x.discussions ?? 0, widgets, userPermissions: permissionsFor(raw) };
}

/** The demo user may delete everything, except items with "[forbid]" in the title (like a non-Owner). */
function permissionsFor(raw) {
	return { deleteWorkItem: !raw.title.includes('[forbid]'), updateWorkItem: true };
}

/**
 * Like GitLab: the item goes, and so do the parent links under it (they're their own records), so
 * its children stay without a parent. Refused for "[forbid]" items, in GitLab's no-permission
 * shape (null payload plus a top-level error), which the caller sends.
 */
function applyDelete(input) {
	const raw = items.get(input?.id);
	if (!raw || !permissionsFor(raw).deleteWorkItem) return null;
	items.delete(raw.id);
	for (const r of items.values()) if (r._.parent === raw.id) r._.parent = null;
	return { errors: [] };
}

/** d.prio etc. hold either a label (seed data) or an option id (after a mutation) */
function optLabel(field, v) {
	return field.selectOptions.find((o) => o.id === v || o.value === v)?.value ?? v;
}

// ---- Mutations -------------------------------------------------------------------------------

function applyUpdate(input) {
	const raw = items.get(input.id);
	if (!raw) return { errors: ["The resource that you are attempting to access does not exist or you don't have permission to perform this action"], workItem: null };
	const d = raw._;
	// Lets the smoke test check rollback: GitLab refuses this title like a permission error.
	if (typeof input.title === 'string' && input.title.includes('[reject]'))
		return { errors: ["The resource that you are attempting to access does not exist or you don't have permission to perform this action"], workItem: null };
	if (input.title !== undefined) raw.title = input.title;
	if (input.descriptionWidget && typeof input.descriptionWidget.description === 'string') d.desc = input.descriptionWidget.description;
	if (input.statusWidget) {
		if (d.status !== input.statusWidget.status) addStatusNote(raw.id, input.statusWidget.status);
		d.status = input.statusWidget.status;
		const cat = statuses.get(d.status)?.category;
		raw.state = cat === 'DONE' || cat === 'CANCELED' ? 'CLOSED' : 'OPEN';
		raw.closedAt = raw.state === 'CLOSED' ? new Date().toISOString() : null;
	}
	if (input.assigneesWidget) d.assignees = input.assigneesWidget.assigneeIds;
	if (input.labelsWidget) {
		const add = input.labelsWidget.addLabelIds ?? [];
		const remove = new Set(input.labelsWidget.removeLabelIds ?? []);
		d.labels = [...new Set([...d.labels.filter((l) => !remove.has(l)), ...add])];
	}
	if (input.hierarchyWidget && 'parentId' in input.hierarchyWidget) d.parent = input.hierarchyWidget.parentId;
	if (input.milestoneWidget) d.milestone = input.milestoneWidget.milestoneId;
	if (input.iterationWidget) d.iteration = input.iterationWidget.iterationId;
	if (input.weightWidget) d.weight = input.weightWidget.weight;
	if (input.startAndDueDateWidget) {
		if ('startDate' in input.startAndDueDateWidget) d.start = input.startAndDueDateWidget.startDate;
		if ('dueDate' in input.startAndDueDateWidget) d.due = input.startAndDueDateWidget.dueDate;
	}
	for (const cf of input.customFieldsWidget ?? []) {
		if (cf.customFieldId === PRIO.id) d.prio = cf.selectedOptionIds?.[0] ?? null;
		else if (cf.customFieldId === EFFORT.id) d.effort = cf.selectedOptionIds?.[0] ?? null;
		else if (cf.customFieldId === COMP.id) d.comps = cf.selectedOptionIds ?? [];
		else if ('numberValue' in cf) d.points = cf.numberValue;
		else if ('textValue' in cf) d.customer = cf.textValue;
	}
	raw.updatedAt = new Date().toISOString();
	return { errors: [], workItem: render(raw) };
}

/**
 * Like some real GitLab instances: workItemCreate makes the item but silently skips its custom fields
 * and status (new board notes came out without Priority or Effort). Off by default; smoke tests turn it
 * on with POST /__quirks { createSkipsWidgets: true }.
 */
const quirks = { createSkipsWidgets: false };

function applyCreate(input) {
	if (quirks.createSkipsWidgets) input = { ...input, customFieldsWidget: undefined, statusWidget: undefined };
	const type = typesById[input.workItemTypeId]?.name ?? 'Issue';
	const path = input.namespacePath;
	const isEpic = type === 'Epic';
	// Like GitLab: an epic lives in the group, everything else in one of its projects.
	if (isEpic ? path !== GROUP_PATH : !projects[path]) return { errors: ['Namespace not found'], workItem: null };
	const parent = input.hierarchyWidget?.parentId ?? null;
	if (isEpic && parent && items.get(parent)?.workItemType.name !== 'Epic') return { errors: ["Parent can't be assigned: an epic can only have an epic as its parent"], workItem: null };
	// Epics have no status widget; makeItem builds the group namespace, `acme/platform&12` reference and epic URL.
	const id = makeItem({ type, path, title: input.title, desc: input.description ?? '', status: isEpic ? undefined : (input.statusWidget?.status ?? S.todo), parent, assignees: input.assigneesWidget?.assigneeIds ?? [], labels: input.labelsWidget?.labelIds ?? [], updatedDays: 0 });
	const res = applyUpdate({ id, customFieldsWidget: isEpic ? [] : (input.customFieldsWidget ?? []), milestoneWidget: input.milestoneWidget, weightWidget: input.weightWidget, iterationWidget: input.iterationWidget, startAndDueDateWidget: input.startAndDueDateWidget });
	return res;
}

// ---- Comments (notes) ------------------------------------------------------------------------------

/** Discussions per work item id: [{ id, notes: [note] }] */
const discussions = new Map();
let nextNote = 9000;
let nextDiscussion = 0xa000;
function addNote(itemId, body, authorId, discussionId = null, at = new Date().toISOString()) {
	const list = discussions.get(itemId) ?? [];
	let d = discussionId ? list.find((x) => x.id === discussionId) : null;
	if (discussionId && !d) return null;
	if (!d) {
		d = { id: `gid://gitlab/Discussion/${(nextDiscussion++).toString(16)}`, notes: [] };
		list.push(d);
		discussions.set(itemId, list);
	}
	const note = {
		id: `gid://gitlab/Note/${nextNote++}`,
		body,
		createdAt: at,
		lastEditedAt: null,
		system: false,
		internal: false,
		author: users[authorId] ?? null,
		// The signed-in demo user (alex) may edit and delete their own notes
		userPermissions: { adminNote: authorId === 'gid://gitlab/User/101' },
		discussion: { id: d.id }
	};
	d.notes.push(note);
	return note;
}
{
	// A couple of demo threads on the first open issues
	const open = [...items.values()].filter((r) => r.state === 'OPEN' && r.workItemType.name !== 'Epic').slice(0, 2);
	const ids = Object.keys(users);
	for (const [n, r] of open.entries()) {
		const first = addNote(r.id, 'Can we split this into two smaller pieces?', ids[(n + 1) % ids.length], null, daysAgo(2));
		addNote(r.id, 'Yes, I will open a follow-up for the second half.', ids[n % ids.length], first.discussion.id, daysAgo(1));
		const secret = addNote(r.id, 'Internal: the customer is on the enterprise plan.', ids[(n + 2) % ids.length], null, daysAgo(1));
		secret.internal = true;
	}
}
/** GitLab's activity entry for a status change (a system note), as the board reads it back */
function addStatusNote(itemId, statusId, at = new Date().toISOString()) {
	const name = statuses.get(statusId)?.name;
	if (!name) return;
	const n = addNote(itemId, `set status to **${name}**`, 'gid://gitlab/User/101', null, at);
	n.system = true;
	n.userPermissions = { adminNote: false };
}
{
	// Status history for what's in progress: started 0.5 to ~19 weeks ago, so the tally marks vary.
	// One goes In progress → Blocked (same category: its clock keeps running); one went back to To do once.
	const WEEKS = [0.5, 19.4, 2.5, 1.2, 4.2, 7.1, 9.5, 5.3];
	const doing = [...items.values()].filter((r) => r.state === 'OPEN' && statuses.get(r._.status)?.category === 'IN_PROGRESS');
	for (const [n, r] of doing.entries()) {
		const days = WEEKS[n % WEEKS.length] * 7;
		addStatusNote(r.id, S.todo, daysAgo(days + 20));
		if (n === 2) {
			addStatusNote(r.id, S.doing, daysAgo(days + 15));
			addStatusNote(r.id, S.todo, daysAgo(days + 10));
		}
		addStatusNote(r.id, r._.status === S.blocked ? S.doing : r._.status, daysAgo(days));
		if (r._.status === S.blocked) addStatusNote(r.id, S.blocked, daysAgo(days / 2));
	}
}
const findNote = (id) => {
	for (const list of discussions.values())
		for (const d of list) {
			const i = d.notes.findIndex((x) => x.id === id);
			if (i !== -1) return { d, i, list };
		}
	return null;
}

// ---- HTTP ---------------------------------------------------------------------------------------

const json = (res, status, body, headers = {}) => {
	res.writeHead(status, { 'content-type': 'application/json', ...headers });
	res.end(JSON.stringify(body));
};
const readBody = (req) =>
	new Promise((resolve) => {
		let s = '';
		req.on('data', (c) => (s += c));
		req.on('end', () => resolve(s));
	});

let writes = 0;
const server = createServer(async (req, res) => {
	const url = new URL(req.url, BASE);
	try {
		if (url.pathname === '/oauth/authorize') {
			const back = new URL(url.searchParams.get('redirect_uri'));
			back.searchParams.set('code', 'fake-code');
			back.searchParams.set('state', url.searchParams.get('state'));
			res.writeHead(302, { location: back.href });
			return res.end();
		}
		if (url.pathname === '/oauth/token') {
			await readBody(req);
			return json(res, 200, { access_token: `fake-access-${Date.now()}`, refresh_token: `fake-refresh-${Date.now()}`, expires_in: 7200, created_at: Math.floor(Date.now() / 1000), scope: SCOPE, token_type: 'Bearer' });
		}
		if (url.pathname === '/oauth/revoke') return json(res, 200, {});
		const avatar = /^\/uploads\/-\/system\/user\/avatar\/(\d+)\/avatar\.svg$/.exec(url.pathname);
		if (avatar && AVATAR_COLORS[avatar[1]]) {
			res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600' });
			return res.end(avatarSvg(AVATAR_COLORS[avatar[1]]));
		}
		if (url.pathname === '/api/v4/user') return json(res, 200, { id: 101, username: 'alex', name: 'Alex Example' });
		if (url.pathname === '/api/v4/version') return json(res, 200, { version: '18.6.0-fake', revision: 'fake' });
		if (url.pathname === '/api/v4/personal_access_tokens/self') return json(res, 200, { scopes: TOKEN_SCOPES });
		if (url.pathname === '/__writes') return json(res, 200, { writes });
		if (url.pathname === '/__quirks' && req.method === 'POST') {
			const body = JSON.parse((await readBody(req)) || '{}');
			quirks.createSkipsWidgets = !!body.createSkipsWidgets;
			return json(res, 200, quirks);
		}
		if (url.pathname === '/api/graphql' && req.method === 'POST') {
			const body = JSON.parse(await readBody(req));
			const op = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? (body.query.includes('metadata') ? 'Metadata' : '');
			const v = body.variables ?? {};
			switch (op) {
				case 'BoardCapabilities':
					return json(res, 200, { data: caps });
				case 'BoardSchema':
					return json(res, 200, { data: schema });
				case 'WrappedCapabilities':
					return json(res, 200, {
						data: {
							workItem: { fields: ['author', 'closedBy', 'userDiscussionsCount'].map((name) => ({ name })) },
							awardEmoji: { name: 'WorkItemWidgetAwardEmoji' },
							timeTracking: { fields: [{ name: 'totalTimeSpent' }] },
							development: { fields: [{ name: 'closingMergeRequestsCount' }] },
							linkedItems: { fields: [{ name: 'blockingCount' }] },
							mergeRequests: { fields: [{ name: 'count' }, { name: 'totalTimeToMerge' }] }
						}
					});
				case 'WrappedMergeRequests': {
					const from = Date.parse(v.mergedAfter);
					const to = Date.parse(v.mergedBefore);
					const all = mergeRequests.filter((m) => m.group === v.fullPath && Date.parse(m.mergedAt) >= from && Date.parse(m.mergedAt) < to);
					const start = v.after ? Number(v.after) : 0;
					const page = all.slice(start, start + v.first);
					const more = start + v.first < all.length;
					const conn = {
						count: all.length,
						totalTimeToMerge: all.reduce((n, m) => n + m.timeToMerge, 0),
						pageInfo: { hasNextPage: more, endCursor: more ? String(start + v.first) : null },
						nodes: page.map(({ mergedAt, author, diffStatsSummary }) => ({ mergedAt, author: users[author], diffStatsSummary }))
					};
					return json(res, 200, { data: { group: { mergeRequests: conn } } });
				}
				case 'BoardGroupWorkItems':
				case 'BoardProjectWorkItems':
				case 'WrappedGroupWorkItems':
				case 'WrappedProjectWorkItems': {
					const want = v.state === 'closed' ? 'CLOSED' : 'OPEN';
					const groupWide = op === 'BoardGroupWorkItems' || op === 'WrappedGroupWorkItems';
					// A group query lists that group's items: acme/legacy (FAKE_GITLAB_YEAR) is a group of its own
					const groupOf = (r) => (r.namespace.fullPath.startsWith(`${LEGACY_GROUP}/`) ? LEGACY_GROUP : GROUP_PATH);
					const all = [...items.values()]
						.filter((r) => r.state === want && (groupWide ? groupOf(r) === (v.fullPath ?? GROUP_PATH) : r.namespace.fullPath === v.fullPath))
						.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
					const start = v.after ? Number(v.after) : 0;
					const page = all.slice(start, start + v.first);
					const more = start + v.first < all.length;
					const conn = { pageInfo: { hasNextPage: more, endCursor: more ? String(start + v.first) : null }, nodes: page.map(render) };
					return json(res, 200, { data: { [groupWide ? 'group' : 'project']: { workItems: conn } } });
				}
				case 'BoardDescription': {
					const raw = items.get(v.id);
					return json(res, 200, { data: { workItem: raw ? { id: raw.id, widgets: [{ type: 'DESCRIPTION', description: raw._.desc }] } : null } });
				}
				case 'BoardStatusHistory':
				case 'BoardStatusHistoryAsc': {
					const raw = items.get(v.id);
					// filter: ONLY_ACTIVITY; forward-only like GitLab (first/after), newest first with sort: CREATED_DESC
					const all = (discussions.get(v.id) ?? []).filter((d) => d.notes.every((x) => x.system));
					const ordered = op === 'BoardStatusHistory' ? [...all].reverse() : all;
					const start = v.after ? Number(v.after) : 0;
					const page = ordered.slice(start, start + v.first);
					const end = start + page.length;
					const nodes = page.map((d) => ({ id: d.id, notes: { nodes: d.notes.map(({ id, body, createdAt, system }) => ({ id, body, createdAt, system })) } }));
					const pageInfo = { hasNextPage: end < ordered.length, endCursor: String(end) };
					return json(res, 200, { data: { workItem: raw ? { id: raw.id, widgets: [{ type: 'NOTES', discussions: { pageInfo, nodes } }] } : null } });
				}
				case 'BoardComments': {
					const raw = items.get(v.id);
					// filter: ONLY_COMMENTS (no activity entries)
					const nodes = (discussions.get(v.id) ?? [])
						.filter((d) => d.notes.some((x) => !x.system))
						.slice(0, v.first)
						.map((d) => ({ id: d.id, notes: { nodes: d.notes } }));
					return json(res, 200, {
						data: { workItem: raw ? { id: raw.id, widgets: [{ type: 'NOTES', discussions: { pageInfo: { hasNextPage: false }, nodes } }] } : null }
					});
				}
				case 'BoardCreateNote': {
					writes++;
					const { noteableId, body: text, discussionId } = v.input ?? {};
					const note = items.has(noteableId) ? addNote(noteableId, text, 'gid://gitlab/User/101', discussionId ?? null) : null;
					return json(res, 200, { data: { createNote: note ? { errors: [], note } : { errors: ['Note could not be created'], note: null } } });
				}
				case 'BoardUpdateNote': {
					writes++;
					const f = findNote(v.input?.id);
					if (!f || !f.d.notes[f.i].userPermissions.adminNote)
						return json(res, 200, { data: { updateNote: null }, errors: [{ message: "The resource that you are attempting to access does not exist or you don't have permission to perform this action" }] });
					Object.assign(f.d.notes[f.i], { body: v.input.body, lastEditedAt: new Date().toISOString() });
					return json(res, 200, { data: { updateNote: { errors: [], note: f.d.notes[f.i] } } });
				}
				case 'BoardDestroyNote': {
					writes++;
					const f = findNote(v.input?.id);
					if (!f || !f.d.notes[f.i].userPermissions.adminNote)
						return json(res, 200, { data: { destroyNote: null }, errors: [{ message: "The resource that you are attempting to access does not exist or you don't have permission to perform this action" }] });
					f.d.notes.splice(f.i, 1);
					if (!f.d.notes.length) f.list.splice(f.list.indexOf(f.d), 1);
					return json(res, 200, { data: { destroyNote: { errors: [] } } });
				}
				case 'BoardUpdateWorkItem':
					writes++;
					// "[forbid]" in a title: GitLab's real no-permission shape (ResourceNotAvailable): a null
					// payload plus a top-level error, as opposed to "[reject]" (errors inside the payload).
					if (typeof v.input?.title === 'string' && v.input.title.includes('[forbid]'))
						return json(res, 200, {
							data: { workItemUpdate: null },
							errors: [{ message: "The resource that you are attempting to access does not exist or you don't have permission to perform this action", path: ['workItemUpdate'] }]
						});
					return json(res, 200, { data: { workItemUpdate: applyUpdate(v.input) } });
				case 'BoardCreateWorkItem':
					writes++;
					return json(res, 200, { data: { workItemCreate: applyCreate(v.input) } });
				case 'BoardDeleteWorkItem': {
					writes++;
					const done = applyDelete(v.input);
					if (!done)
						return json(res, 200, {
							data: { workItemDelete: null },
							errors: [{ message: "The resource that you are attempting to access does not exist or you don't have permission to perform this action", path: ['workItemDelete'] }]
						});
					return json(res, 200, { data: { workItemDelete: done } });
				}
				case 'Metadata':
					return json(res, 200, { data: { metadata: { version: '18.6.0-fake', revision: 'fake', enterprise: true } } });
				case 'Describe':
					return json(res, 200, { data: { __type: null } });
				default:
					return json(res, 200, { errors: [{ message: `fake-gitlab: unknown operation ${op}` }] });
			}
		}
		// REST labels API (the /labels page): /groups/:id/labels and /projects/:id/labels, own labels only.
		// "[forbid]" in a name answers 403, like a user without the right role.
		const lm = /^\/api\/v4\/(groups|projects)\/([^/]+)\/labels(?:\/(\d+))?$/.exec(url.pathname);
		if (lm) {
			const [, kind, encoded, idText] = lm;
			const path = decodeURIComponent(encoded);
			const list = kind === 'groups' ? (path === group.fullPath ? group.labels.nodes : null) : projectLabels[path];
			if (!list) return json(res, 404, { message: '404 Not found' });
			const gidPrefix = kind === 'groups' ? 'gid://gitlab/GroupLabel/' : 'gid://gitlab/ProjectLabel/';
			const restLabel = (l) => ({
				id: Number(l.id.slice(l.id.lastIndexOf('/') + 1)),
				name: l.title,
				color: l.color,
				text_color: '#FFFFFF',
				description: l.description ?? null,
				open_issues_count: [...items.values()].filter((r) => r.state === 'OPEN' && r._.labels.includes(l.id)).length,
				is_project_label: kind === 'projects'
			});
			const find = () => list.find((l) => l.id === gidPrefix + idText);
			const taken = (name, except) => list.some((l) => l !== except && l.title.toLowerCase() === String(name).toLowerCase());
			if (req.method === 'GET' && !idText) return json(res, 200, list.map(restLabel));
			const body = req.method === 'DELETE' ? {} : JSON.parse((await readBody(req)) || '{}');
			if (String(body.name ?? body.new_name ?? '').includes('[forbid]')) return json(res, 403, { message: '403 Forbidden' });
			if (req.method === 'POST' && !idText) {
				writes++;
				if (taken(body.name)) return json(res, 409, { message: 'Label already exists' });
				const l = { id: gidPrefix + nextLabelId++, title: body.name, color: body.color, description: body.description ?? null };
				list.push(l);
				labelsById[l.id] = l;
				return json(res, 201, restLabel(l));
			}
			const l = idText ? find() : null;
			if (!l) return json(res, 404, { message: '404 Label Not Found' });
			if (req.method === 'PUT') {
				writes++;
				if (body.new_name !== undefined && taken(body.new_name, l)) return json(res, 400, { message: { title: ['has already been taken'] } });
				if (body.new_name !== undefined) l.title = body.new_name;
				if (body.color !== undefined) l.color = body.color;
				if (body.description !== undefined) l.description = body.description;
				return json(res, 200, restLabel(l));
			}
			if (req.method === 'DELETE') {
				writes++;
				list.splice(list.indexOf(l), 1);
				delete labelsById[l.id];
				for (const r of items.values()) r._.labels = r._.labels.filter((x) => x !== l.id);
				res.writeHead(204);
				return res.end();
			}
		}
		json(res, 404, { message: '404 Not Found' });
	} catch (err) {
		console.error(err);
		json(res, 500, { message: String(err) });
	}
});

server.listen(PORT, () => console.log(`fake GitLab on ${BASE} (${items.size} work items)`));
