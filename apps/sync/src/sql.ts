import { Context } from 'effect'

/**
 * The storage seam. Everything papaya-sync keeps is in SQLite, reached through these four
 * calls. At home they run on bun:sqlite (sql-bun.ts); on Cloudflare they would run on a
 * Durable Object's own SQLite, which is synchronous too. Nothing else in the service knows
 * which.
 */
export type SqlValue = string | number | null | Uint8Array

export interface Sql {
	all<T>(query: string, ...params: SqlValue[]): T[]
	get<T>(query: string, ...params: SqlValue[]): T | undefined
	run(query: string, ...params: SqlValue[]): { changes: number }
	/** Run `work` as one transaction: all of it is stored, or none of it */
	transaction<T>(work: () => T): T
}

export class Db extends Context.Service<Db, Sql>()('papaya-sync/Db') {}

/**
 * The schema, one step per version (PRAGMA user_version). Steps are only ever added.
 *
 * - user: who may sign in (the allowlist). `removed` keeps a removed person's pushes; adding
 *   them again brings those back.
 * - code: sign-in codes waiting to be typed, by the hash of their pending id
 * - browser: each signed-in browser, its token's hash (null once revoked) and its latest push
 * - entry: saved tabs, by the id the browser gave them, gzipped JSON, stored once
 * - push: every push; `base` 1 holds the whole index, 0 its change from the push before
 * - web_session: signed in on the dashboard, by the hash of the cookie's secret
 */
const MIGRATIONS = [
	`CREATE TABLE user (
		id TEXT PRIMARY KEY,
		email TEXT NOT NULL UNIQUE,
		created INTEGER NOT NULL,
		removed INTEGER
	);
	CREATE TABLE code (
		pending_hash TEXT PRIMARY KEY,
		email TEXT NOT NULL,
		user_id TEXT,
		code_hash TEXT NOT NULL,
		created INTEGER NOT NULL,
		expires INTEGER NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX code_by_email ON code (email, created);
	CREATE TABLE browser (
		user_id TEXT NOT NULL,
		id TEXT NOT NULL,
		name TEXT NOT NULL,
		token_hash TEXT UNIQUE,
		created INTEGER NOT NULL,
		signed_in INTEGER NOT NULL,
		last_seen INTEGER NOT NULL,
		revoked INTEGER,
		head TEXT,
		PRIMARY KEY (user_id, id)
	);
	CREATE TABLE entry (
		user_id TEXT NOT NULL,
		id TEXT NOT NULL,
		data BLOB NOT NULL,
		bytes INTEGER NOT NULL,
		created INTEGER NOT NULL,
		PRIMARY KEY (user_id, id)
	) WITHOUT ROWID;
	CREATE TABLE push (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		browser_id TEXT NOT NULL,
		seq INTEGER NOT NULL,
		parent TEXT,
		created INTEGER NOT NULL,
		name TEXT NOT NULL,
		epoch TEXT NOT NULL,
		revision INTEGER NOT NULL,
		schema_version INTEGER NOT NULL,
		open_session TEXT NOT NULL,
		sessions INTEGER NOT NULL,
		tabs INTEGER NOT NULL,
		bytes INTEGER NOT NULL,
		base INTEGER NOT NULL,
		data BLOB NOT NULL,
		UNIQUE (user_id, browser_id, seq)
	);`,
	// Signed in on the dashboard: sessions kept in a cookie, by the hash of their secret
	`CREATE TABLE web_session (
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		token_hash TEXT NOT NULL UNIQUE,
		created INTEGER NOT NULL,
		last_seen INTEGER NOT NULL,
		expires INTEGER NOT NULL,
		user_agent TEXT
	);`,
]

/** Bring the database up to the latest schema */
export function migrate(sql: Sql): void {
	const version = sql.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
	if (version > MIGRATIONS.length)
		throw new Error(
			`This database was written by a newer papaya-sync (schema ${version}); update papaya-sync to open it`,
		)
	for (let step = version; step < MIGRATIONS.length; step++) {
		sql.transaction(() => {
			for (const statement of MIGRATIONS[step]!.split(/;\s*$/m)) {
				if (statement.trim()) sql.run(statement)
			}
			sql.run(`PRAGMA user_version = ${step + 1}`)
		})
	}
}
