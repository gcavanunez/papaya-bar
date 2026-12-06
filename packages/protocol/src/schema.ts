import { Schema } from 'effect'

/**
 * What papaya-sync's API takes and answers, shared by the server, the extension and the
 * dashboard. Times are ISO strings.
 */

/**
 * A library index as TinyBase holds it: tables of rows of cells, and values. The server
 * doesn't read the rows, so any JSON cell passes, whatever the library's schema becomes.
 */
export const Index = Schema.Struct({
	tables: Schema.Record(
		Schema.String,
		Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json)),
	),
	values: Schema.Record(Schema.String, Schema.Json),
})
export type Index = typeof Index.Type

export const PushInfo = Schema.Struct({
	id: Schema.String,
	browserId: Schema.String,
	/** 1 for a browser's first push, then up by one */
	seq: Schema.Int,
	/** The push before it, or null for the first */
	parent: Schema.NullOr(Schema.String),
	/** When the server took it */
	at: Schema.String,
	/** The browser's name when it pushed */
	name: Schema.String,
	epoch: Schema.String,
	revision: Schema.Int,
	schemaVersion: Schema.Int,
	openSessionId: Schema.String,
	sessions: Schema.Int,
	tabs: Schema.Int,
	/** The index's size as JSON */
	bytes: Schema.Int,
})
export type PushInfo = typeof PushInfo.Type

export const BrowserInfo = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The browser asking (never, from the dashboard) */
	current: Schema.Boolean,
	signedIn: Schema.String,
	lastSeen: Schema.String,
	/** When it was signed out; it pushes no more until it signs in again */
	signedOut: Schema.NullOr(Schema.String),
	head: Schema.NullOr(PushInfo),
})
export type BrowserInfo = typeof BrowserInfo.Type

export const PushInput = Schema.Struct({
	/** The push this one follows: the browser's latest as far as it knows, null for its first */
	parent: Schema.NullOr(Schema.String),
	name: Schema.String,
	epoch: Schema.String,
	revision: Schema.Int,
	schemaVersion: Schema.Int,
	openSessionId: Schema.String,
	/** Every saved-tabs entry the index refers to; all must be uploaded already */
	entries: Schema.Array(Schema.String),
	index: Index,
})
export type PushInput = typeof PushInput.Type

export const Pushed = Schema.Struct({ push: PushInfo, index: Index })

/** Saved tabs by id: a session's or a checkpoint's tabs, groups and windows, as JSON */
export const Entries = Schema.Record(Schema.String, Schema.Json)

export const ServerInfo = Schema.Struct({ service: Schema.String, version: Schema.String })

/**
 * Leave to open a browser's live library once: a WebSocket to `path` (on the same server),
 * within a minute. Its own browser may write it; anyone else of yours only follows it.
 */
export const LiveTicket = Schema.Struct({
	path: Schema.String,
	writer: Schema.Boolean,
	expires: Schema.String,
})

export const User = Schema.Struct({ email: Schema.String })
export const Browser = Schema.Struct({ id: Schema.String, name: Schema.String })

/** A code is on its way; `pending` goes back with it */
export const CodeSent = Schema.Struct({ pending: Schema.String, expires: Schema.String })

/** A browser signed in: its token, shown once */
export const SignedIn = Schema.Struct({ token: Schema.String, user: User, browser: Browser })

/** Who's calling: a browser by its token, or the dashboard (no browser) by its cookie */
export const Caller = Schema.Struct({ user: User, browser: Schema.NullOr(Browser) })
