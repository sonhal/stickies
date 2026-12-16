/**
 * The /wrapped page's data: a slim copy of a year of the team's work items and merged merge
 * requests, without descriptions or custom fields. The server builds it
 * (src/lib/server/gitlab/wrapped.ts); stats.ts reads it in the browser, so days and hours are in
 * the viewer's own time zone.
 *
 * Optional numbers are null when this GitLab doesn't have the part of the API they come from
 * (checked once with an introspection probe), so the page can leave their slide out.
 */

export interface WrappedItem {
	id: string;
	ref: string;
	title: string;
	url: string | null;
	isEpic: boolean;
	/** ISO timestamps */
	created: string;
	closed: string | null;
	/** How a closed item ended; null while it is open */
	outcome: 'done' | 'canceled' | null;
	projectId: string | null;
	/** The nearest epic above the item */
	epicId: string | null;
	assignees: string[];
	labels: string[];
	/** Who opened it (WorkItem.author) */
	author: string | null;
	/** Who closed it (WorkItem.closedBy) */
	closedBy: string | null;
	/** WorkItem.userDiscussionsCount */
	discussions: number | null;
	/** Award emoji widget: thumbs up */
	upvotes: number | null;
	/** Award emoji widget: every reaction's name, e.g. "tada" (one entry per reaction) */
	emoji: string[] | null;
	/** Time tracking widget, seconds */
	timeSpent: number | null;
	/** Development widget: merge requests that close it */
	closingMrs: number | null;
	/** Linked items widget: how many items it blocks */
	blocking: number | null;
}

export interface WrappedPerson {
	id: string;
	name: string;
	username: string;
	avatarUrl: string | null;
}

export interface WrappedMergeRequest {
	author: string | null;
	mergedAt: string;
	additions: number | null;
	deletions: number | null;
}

export interface WrappedMergeRequests {
	/** GitLab's own count of MRs merged in the year (may be higher than `items.length`) */
	count: number;
	/** Sum of time to merge in seconds, over all of them; null when GitLab doesn't report it */
	totalTimeToMerge: number | null;
	items: WrappedMergeRequest[];
	/** `items` stopped at the page's limit */
	capped: boolean;
}

export interface WrappedData {
	year: number;
	groupLabel: string;
	/** Every group read: GITLAB_GROUP first, then WRAPPED_GROUPS */
	groups: string[];
	items: WrappedItem[];
	people: WrappedPerson[];
	labels: { id: string; label: string; color: string | null }[];
	projects: { id: string; name: string }[];
	epics: { id: string; title: string }[];
	/** null: merge requests couldn't be read (no access, or an older GitLab) */
	mergeRequests: WrappedMergeRequests | null;
	/** e.g. "only the 5000 most recently updated closed items were loaded" */
	warnings: string[];
}
