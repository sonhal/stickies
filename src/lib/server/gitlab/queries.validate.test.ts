/**
 * Runs the board's work item query through the real GraphQL validator, against a small schema that
 * copies the shape of GitLab's types for the parts the query uses.
 *
 * The fake GitLab used by the other tests never validates queries, so a query GitLab would reject
 * (e.g. review H2: one response key with conflicting types) passed every test. This catches that
 * class of bug: field-merge conflicts, fragments on the wrong type, misspelled fields.
 *
 * The SDL is a hand-written subset, not GitLab's real schema. When scripts/introspect.ts has been
 * run against your instance, compare it with the introspected types and fix any difference here
 * and in queries.ts together.
 */
import { describe, expect, it } from 'vitest';
import { buildSchema, parse, validate } from 'graphql';
import {
	ALL_CAPABILITIES,
	COMMENTS_QUERY,
	wrappedGroupWorkItemsQuery,
	wrappedMergeRequestsQuery,
	wrappedProjectWorkItemsQuery,
	type WrappedCapabilities, STATUS_HISTORY_ASC_QUERY, STATUS_HISTORY_QUERY, createNoteMutation, destroyNoteMutation, updateNoteMutation, workItemFragment } from './queries';

const SDL = /* GraphQL */ `
	scalar Time
	scalar Date
	scalar WorkItemsCustomFieldID

	enum IssuableState { opened closed all locked }
	enum WorkItemState { OPEN CLOSED }
	enum WorkItemWidgetType { DESCRIPTION ASSIGNEES LABELS MILESTONE ITERATION WEIGHT START_AND_DUE_DATE HIERARCHY STATUS CUSTOM_FIELDS NOTES }
	enum NotesFilterType { ALL_NOTES ONLY_COMMENTS ONLY_ACTIVITY }
	enum WorkItemDiscussionsSort { CREATED_ASC CREATED_DESC }
	scalar WorkItemID
	scalar NoteableID
	scalar DiscussionID
	scalar NoteID
	enum WorkItemStatusCategoryEnum { TRIAGE TO_DO IN_PROGRESS DONE CANCELED }
	enum CustomFieldType { SINGLE_SELECT MULTI_SELECT NUMBER TEXT DATE }

	type Query { workItem(id: ID!): WorkItem }
	type Mutation {
		createNote(input: CreateNoteInput!): CreateNotePayload
		updateNote(input: UpdateNoteInput!): UpdateNotePayload
		destroyNote(input: DestroyNoteInput!): DestroyNotePayload
	}
	input UpdateNoteInput { id: NoteID! body: String }
	type UpdateNotePayload { errors: [String!]! note: Note }
	input DestroyNoteInput { id: NoteID! }
	type DestroyNotePayload { errors: [String!]! note: Note }
	type NotePermissions { adminNote: Boolean! }
	input CreateNoteInput { noteableId: NoteableID! body: String! discussionId: DiscussionID internal: Boolean }
	type CreateNotePayload { errors: [String!]! note: Note }
	type PageInfo { hasNextPage: Boolean! endCursor: String }
	type Note { id: NoteID! body: String! createdAt: Time! lastEditedAt: Time system: Boolean! internal: Boolean author: UserCore discussion: Discussion userPermissions: NotePermissions! }
	type NoteConnection { nodes: [Note] }
	type Discussion { id: DiscussionID! notes: NoteConnection! }
	type DiscussionConnection { pageInfo: PageInfo! nodes: [Discussion] }
	type WorkItemWidgetNotes implements WorkItemWidget { type: WorkItemWidgetType discussions(first: Int, after: String, filter: NotesFilterType, sort: WorkItemDiscussionsSort): DiscussionConnection }

	type WorkItemType { id: ID! name: String! }
	type Namespace { id: ID! fullPath: ID! name: String! }
	type UserCore { id: ID! username: String! name: String! avatarUrl: String }
	type UserCoreConnection { nodes: [UserCore] }
	type Label { id: ID! title: String! color: String! }
	type LabelConnection { nodes: [Label] }
	type Milestone { id: ID! title: String! dueDate: Time }
	type IterationCadence { id: ID! title: String! }
	type Iteration { id: ID! title: String startDate: Time dueDate: Time iterationCadence: IterationCadence! }

	type WorkItem {
		id: ID!
		iid: String!
		title: String!
		state: WorkItemState!
		createdAt: Time!
		updatedAt: Time!
		closedAt: Time
		webUrl: String
		reference(full: Boolean = false): String!
		workItemType: WorkItemType!
		namespace: Namespace
		widgets: [WorkItemWidget!]
		userPermissions: WorkItemPermissions!
	}
	type WorkItemPermissions { deleteWorkItem: Boolean! updateWorkItem: Boolean! }

	interface WorkItemWidget { type: WorkItemWidgetType }
	type WorkItemWidgetDescription implements WorkItemWidget { type: WorkItemWidgetType description: String }
	type WorkItemWidgetAssignees implements WorkItemWidget { type: WorkItemWidgetType assignees: UserCoreConnection }
	type WorkItemWidgetLabels implements WorkItemWidget { type: WorkItemWidgetType labels: LabelConnection }
	type WorkItemWidgetMilestone implements WorkItemWidget { type: WorkItemWidgetType milestone: Milestone }
	type WorkItemWidgetIteration implements WorkItemWidget { type: WorkItemWidgetType iteration: Iteration }
	type WorkItemWidgetWeight implements WorkItemWidget { type: WorkItemWidgetType weight: Int }
	type WorkItemWidgetStartAndDueDate implements WorkItemWidget { type: WorkItemWidgetType startDate: Date dueDate: Date }

	type WorkItemTypeCountsByState { all: Int! closed: Int! }
	type WorkItemTypeCounts { workItemType: WorkItemType! countsByState: WorkItemTypeCountsByState! }
	type WorkItemWidgetHierarchy implements WorkItemWidget {
		type: WorkItemWidgetType
		parent: WorkItem
		rolledUpCountsByType: [WorkItemTypeCounts!]
	}

	type WorkItemStatus { id: ID name: String color: String category: WorkItemStatusCategoryEnum }
	type WorkItemWidgetStatus implements WorkItemWidget { type: WorkItemWidgetType status: WorkItemStatus }

	type CustomField { id: WorkItemsCustomFieldID! name: String! fieldType: CustomFieldType! }
	type CustomFieldSelectOption { id: ID! value: String! }
	interface WorkItemCustomFieldValue { customField: CustomField! }
	type WorkItemSelectFieldValue implements WorkItemCustomFieldValue { customField: CustomField! selectedOptions: [CustomFieldSelectOption!] }
	type WorkItemNumberFieldValue implements WorkItemCustomFieldValue { customField: CustomField! value: Float }
	type WorkItemTextFieldValue implements WorkItemCustomFieldValue { customField: CustomField! value: String }
	type WorkItemDateFieldValue implements WorkItemCustomFieldValue { customField: CustomField! value: Date }
	type WorkItemWidgetCustomFields implements WorkItemWidget { type: WorkItemWidgetType customFieldValues: [WorkItemCustomFieldValue!] }
`;

const schema = buildSchema(SDL);
const errorsFor = (fragment: string) =>
	validate(schema, parse(`query Q($id: ID!) { workItem(id: $id) { ...BoardWorkItem } }\n${fragment}`)).map((e) => e.message);

describe('work item fragment against a GitLab-shaped schema', () => {
	it('is valid with every capability on', () => {
		expect(errorsFor(workItemFragment(ALL_CAPABILITIES))).toEqual([]);
	});

	it('is valid with optional capabilities off', () => {
		const off = Object.fromEntries(Object.keys(ALL_CAPABILITIES).map((k) => [k, false])) as unknown as typeof ALL_CAPABILITIES;
		expect(errorsFor(workItemFragment(off))).toEqual([]);
	});

	it('the validator rejects the old unaliased custom field values (review H2)', () => {
		// Proves this test would have caught H2: same key `value`, types Float / String / Date.
		const broken = workItemFragment(ALL_CAPABILITIES)
			.replace('numberValue: value', 'value')
			.replace('textValue: value', 'value')
			.replace('dateValue: value', 'value');
		expect(errorsFor(broken).join('\n')).toMatch(/"value" conflict because they return conflicting types/);
	});
});

describe('comments query and mutation against a GitLab-shaped schema', () => {
	// workItem(id:) is ID! in this subset; GitLab's is WorkItemID!. Swap for validation only.
	const commentsSchema = buildSchema(SDL.replace('workItem(id: ID!)', 'workItem(id: WorkItemID!)'));
	it('the status history queries are valid', () => {
		expect(validate(commentsSchema, parse(STATUS_HISTORY_QUERY)).map((e) => e.message)).toEqual([]);
		expect(validate(commentsSchema, parse(STATUS_HISTORY_ASC_QUERY)).map((e) => e.message)).toEqual([]);
	});
	it('discussions is forward-only, as on GitLab: `last` is rejected', () => {
		// The first status history query used discussions(last:), which GitLab rejects; every item's history failed
		const old = STATUS_HISTORY_QUERY.replace('$first: Int!', '$last: Int!').replace('first: $first, sort: CREATED_DESC', 'last: $last');
		expect(validate(commentsSchema, parse(old)).map((e) => e.message).join('\n')).toMatch(/Unknown argument "last"/);
	});

	it('the comments query is valid', () => {
		expect(validate(commentsSchema, parse(COMMENTS_QUERY)).map((e) => e.message)).toEqual([]);
	});
	it.each([
		['createNote', createNoteMutation],
		['updateNote', updateNoteMutation],
		['destroyNote', destroyNoteMutation]
	])('the %s mutation is valid', (_name, doc) => {
		expect(validate(commentsSchema, parse(doc)).map((e) => e.message)).toEqual([]);
	});
});

describe('/wrapped queries against a GitLab-shaped schema', () => {
	// The extra parts the year in review reads, per GitLab's GraphQL reference
	const wrappedSchema = buildSchema(
		SDL.replace('userPermissions: WorkItemPermissions!\n\t}', 'userPermissions: WorkItemPermissions!\n\t\tauthor: UserCore\n\t\tclosedBy: UserCore\n\t\tuserDiscussionsCount: Int!\n\t}')
			.replace('type Query { workItem(id: ID!): WorkItem }', 'type Query { workItem(id: ID!): WorkItem group(fullPath: ID!): Group project(fullPath: ID!): Project }') +
			/* GraphQL */ `
	enum IssueType { EPIC ISSUE TASK }
	enum WorkItemSort { UPDATED_DESC }
	enum MergeRequestState { opened closed merged locked all }
	type WorkItemConnection { pageInfo: PageInfo! nodes: [WorkItem] }
	type Group {
		workItems(includeDescendants: Boolean, state: IssuableState, types: [IssueType!], sort: WorkItemSort, first: Int, after: String): WorkItemConnection
		mergeRequests(includeSubgroups: Boolean, state: MergeRequestState, mergedAfter: Time, mergedBefore: Time, first: Int, after: String): MergeRequestConnection
	}
	type Project { workItems(state: IssuableState, types: [IssueType!], sort: WorkItemSort, first: Int, after: String): WorkItemConnection }
	type AwardEmoji { name: String! emoji: String unicode: String! }
	type AwardEmojiConnection { nodes: [AwardEmoji] }
	type WorkItemWidgetAwardEmoji implements WorkItemWidget { type: WorkItemWidgetType upvotes: Int! downvotes: Int! awardEmoji(first: Int, after: String): AwardEmojiConnection }
	type WorkItemWidgetTimeTracking implements WorkItemWidget { type: WorkItemWidgetType timeEstimate: Int totalTimeSpent: Int }
	type WorkItemWidgetDevelopment implements WorkItemWidget { type: WorkItemWidgetType closingMergeRequestsCount: Int! }
	type WorkItemWidgetLinkedItems implements WorkItemWidget { type: WorkItemWidgetType blocked: Boolean blockedByCount: Int blockingCount: Int }
	type MergeRequestAuthor { id: ID! username: String! name: String! avatarUrl: String }
	type DiffStatsSummary { additions: Int! deletions: Int! changes: Int! fileCount: Int! }
	type MergeRequest { mergedAt: Time author: MergeRequestAuthor diffStatsSummary: DiffStatsSummary }
	type MergeRequestConnection { count(limit: Int): Int! totalTimeToMerge: Float pageInfo: PageInfo! nodes: [MergeRequest] }
`
	);
	const on: WrappedCapabilities = { author: true, closedBy: true, discussions: true, awardEmoji: true, timeTracking: true, closingMrs: true, blocking: true, timeToMerge: true };
	const off = Object.fromEntries(Object.keys(on).map((k) => [k, false])) as unknown as WrappedCapabilities;
	const offCaps = Object.fromEntries(Object.keys(ALL_CAPABILITIES).map((k) => [k, false])) as unknown as typeof ALL_CAPABILITIES;
	const check = (doc: string) => validate(wrappedSchema, parse(doc)).map((e) => e.message);

	it.each([
		['every part on', ALL_CAPABILITIES, on],
		['every part off', offCaps, off]
	])('the item queries are valid with %s', (_name, c, w) => {
		expect(check(wrappedGroupWorkItemsQuery(c, w))).toEqual([]);
		expect(check(wrappedProjectWorkItemsQuery(c, w))).toEqual([]);
	});
	it('the merge request query is valid', () => {
		expect(check(wrappedMergeRequestsQuery(on))).toEqual([]);
		expect(check(wrappedMergeRequestsQuery(off))).toEqual([]);
	});
});
