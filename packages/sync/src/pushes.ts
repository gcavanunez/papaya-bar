import { randomBytes } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Context, Effect, Layer } from 'effect'
import type { Caller } from './accounts'
import { cleanName } from './accounts'
import { apply, diff, type Cell, type Change, type Index } from './delta'
import { InvalidInput, MissingEntries, NotFound, StalePush } from './errors'
import { Db, type Sql } from './sql'

/**
 * Pushes, as `git push` does them: a browser uploads the saved tabs the server hasn't got,
 * then commits its index, which becomes that browser's latest push. Nothing is merged, and
 * a browser only ever pushes as itself; its other browsers read its pushes.
 *
 * Every push is kept. Saved tabs are stored once, by id, gzipped. A push's index is stored
 * as its change from the push before, with the whole index every BASE_EVERY pushes (or when
 * the change is no smaller than half of it), so reading an old push replays a few changes.
 */

/** Pushes between two whole copies of a browser's index, at most */
export const BASE_EVERY = 32
/** Ids in one request, at most: a library holds a few thousand */
const MAX_IDS = 100_000
const QUERY_CHUNK = 500

const iso = (at: number) => new Date(at).toISOString()

const pack = (value: unknown) => {
	const json = JSON.stringify(value)
	return { data: gzipSync(json), bytes: Buffer.byteLength(json) }
}
const unpack = <T>(data: Uint8Array) => JSON.parse(gunzipSync(data).toString('utf8')) as T

/** Saved tabs are named by the browser: a UUID, or anything as plain */
export const validEntryId = (id: unknown): id is string =>
	typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(id)

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object' && !Array.isArray(value)

export interface PushInfo {
	readonly id: string
	readonly browserId: string
	/** 1 for a browser's first push, then up by one */
	readonly seq: number
	/** The push before it, or null for the first */
	readonly parent: string | null
	/** When the server took it */
	readonly at: string
	/** The browser's name when it pushed */
	readonly name: string
	readonly epoch: string
	readonly revision: number
	readonly schemaVersion: number
	readonly openSessionId: string
	readonly sessions: number
	readonly tabs: number
	/** The index's size as JSON */
	readonly bytes: number
}

export interface BrowserInfo {
	readonly id: string
	readonly name: string
	/** The browser asking */
	readonly current: boolean
	readonly signedIn: string
	readonly lastSeen: string
	/** When its token was revoked; it pushes no more until it signs in again */
	readonly signedOut: string | null
	readonly head: PushInfo | null
}

export interface PushInput {
	/** The push this one follows: the browser's latest as far as it knows, null for its first */
	readonly parent: string | null
	readonly name: string
	readonly epoch: string
	readonly revision: number
	readonly schemaVersion: number
	readonly openSessionId: string
	/** Every saved-tabs entry the index refers to; all must be uploaded already */
	readonly entries: ReadonlyArray<string>
	readonly index: Index
}

interface PushRow {
	id: string
	browser_id: string
	seq: number
	parent: string | null
	created: number
	name: string
	epoch: string
	revision: number
	schema_version: number
	open_session: string
	sessions: number
	tabs: number
	bytes: number
	base: number
}

const PUSH_COLUMNS =
	'id, browser_id, seq, parent, created, name, epoch, revision, schema_version, open_session, sessions, tabs, bytes, base'
/** The same columns of `push` aliased as `p`, and a placeholder for each */
const PUSH_COLUMNS_OF_P = PUSH_COLUMNS.split(', ')
	.map((column) => `p.${column}`)
	.join(', ')
const PUSH_MARKS = PUSH_COLUMNS.split(', ')
	.map(() => '?')
	.join(', ')

const pushInfo = (row: PushRow): PushInfo => ({
	id: row.id,
	browserId: row.browser_id,
	seq: row.seq,
	parent: row.parent,
	at: iso(row.created),
	name: row.name,
	epoch: row.epoch,
	revision: row.revision,
	schemaVersion: row.schema_version,
	openSessionId: row.open_session,
	sessions: row.sessions,
	tabs: row.tabs,
	bytes: row.bytes,
})

/** Run a query once per chunk of ids, so no statement holds too many parameters */
function chunked<T>(
	ids: ReadonlyArray<string>,
	query: (chunk: string[], marks: string) => T[],
): T[] {
	const out: T[] = []
	for (let i = 0; i < ids.length; i += QUERY_CHUNK) {
		const chunk = ids.slice(i, i + QUERY_CHUNK)
		out.push(...query(chunk, chunk.map(() => '?').join(', ')))
	}
	return out
}

function checkIds(ids: ReadonlyArray<unknown>): Effect.Effect<string[], InvalidInput> {
	if (ids.length > MAX_IDS)
		return Effect.fail(new InvalidInput({ message: `At most ${MAX_IDS} ids at once` }))
	const bad = ids.find((id) => !validEntryId(id))
	if (bad !== undefined)
		return Effect.fail(
			new InvalidInput({ message: `Not a saved-tabs id: ${JSON.stringify(bad)}` }),
		)
	return Effect.succeed([...new Set(ids as string[])])
}

/** A browser's index as of push `seq`: its last whole copy, with each change since applied */
function indexAt(sql: Sql, userId: string, browserId: string, seq: number): Index {
	const rows = sql.all<{ seq: number; base: number; data: Uint8Array }>(
		`SELECT seq, base, data FROM push
		 WHERE user_id = ? AND browser_id = ? AND seq <= ? AND seq >= COALESCE(
		   (SELECT MAX(seq) FROM push WHERE user_id = ? AND browser_id = ? AND base = 1 AND seq <= ?), 1)
		 ORDER BY seq`,
		userId,
		browserId,
		seq,
		userId,
		browserId,
		seq,
	)
	if (!rows[0]?.base) throw new Error(`No whole index stored before push ${seq} of ${browserId}`)
	let index = unpack<Index>(rows[0].data)
	for (const row of rows.slice(1)) index = apply(index, unpack<Change>(row.data))
	return index
}

/** How many sessions an index holds, and how many tabs they have between them */
function countsOf(index: Index) {
	const sessions = Object.values(index.tables.sessions ?? {})
	const tabs = sessions.reduce((sum, row) => sum + (Number(row.tabCount) || 0), 0)
	return { sessions: sessions.length, tabs }
}

export interface Interface {
	/** Which of these saved-tabs entries the server hasn't got */
	readonly missing: (
		userId: string,
		ids: ReadonlyArray<unknown>,
	) => Effect.Effect<ReadonlyArray<string>, InvalidInput>
	/** Store saved-tabs entries by id; one already stored is kept as it was (they never change) */
	readonly storeEntries: (
		userId: string,
		entries: Record<string, unknown>,
	) => Effect.Effect<{ readonly stored: number; readonly kept: number }, InvalidInput>
	readonly readEntries: (
		userId: string,
		ids: ReadonlyArray<unknown>,
	) => Effect.Effect<
		{ readonly entries: Record<string, Cell>; readonly missing: ReadonlyArray<string> },
		InvalidInput
	>
	/** Make this the caller's latest push. Refused if `parent` isn't its latest, or tabs are missing. */
	readonly commit: (
		caller: Caller,
		input: PushInput,
	) => Effect.Effect<PushInfo, InvalidInput | StalePush | MissingEntries>
	/** The account's browsers, the caller's first, then by when each last pushed */
	readonly browsers: (
		userId: string,
		current?: string,
	) => Effect.Effect<ReadonlyArray<BrowserInfo>>
	/** A browser's pushes, newest first; `before` (a seq) pages back through them */
	readonly history: (
		userId: string,
		browserId: string,
		options?: { readonly before?: number; readonly limit?: number },
	) => Effect.Effect<ReadonlyArray<PushInfo>, NotFound>
	/** A push and its whole index */
	readonly read: (
		userId: string,
		pushId: string,
	) => Effect.Effect<{ readonly push: PushInfo; readonly index: Index }, NotFound>
}

export class Service extends Context.Service<Service, Interface>()('papaya-sync/Pushes') {}

export const make = (options: { readonly now?: () => number } = {}) =>
	Effect.gen(function* () {
		const sql = yield* Db
		const now = options.now ?? Date.now

		const storedOf = (userId: string, ids: ReadonlyArray<string>) =>
			new Set(
				chunked(ids, (chunk, marks) =>
					sql.all<{ id: string }>(
						`SELECT id FROM entry WHERE user_id = ? AND id IN (${marks})`,
						userId,
						...chunk,
					),
				).map((row) => row.id),
			)

		const missing: Interface['missing'] = (userId, raw) =>
			Effect.map(checkIds(raw), (ids) => {
				const stored = storedOf(userId, ids)
				return ids.filter((id) => !stored.has(id))
			})

		const storeEntries: Interface['storeEntries'] = (userId, entries) =>
			Effect.gen(function* () {
				const ids = yield* checkIds(Object.keys(entries))
				const notObject = ids.find((id) => !isRecord(entries[id]))
				if (notObject)
					return yield* new InvalidInput({
						message: `Saved tabs ${notObject} aren't an object`,
					})
				const at = now()
				let stored = 0
				sql.transaction(() => {
					for (const id of ids) {
						const { data, bytes } = pack(entries[id])
						stored += sql.run(
							'INSERT OR IGNORE INTO entry (user_id, id, data, bytes, created) VALUES (?, ?, ?, ?, ?)',
							userId,
							id,
							data,
							bytes,
							at,
						).changes
					}
				})
				return { stored, kept: ids.length - stored }
			})

		const readEntries: Interface['readEntries'] = (userId, raw) =>
			Effect.map(checkIds(raw), (ids) => {
				const rows = chunked(ids, (chunk, marks) =>
					sql.all<{ id: string; data: Uint8Array }>(
						`SELECT id, data FROM entry WHERE user_id = ? AND id IN (${marks})`,
						userId,
						...chunk,
					),
				)
				const entries: Record<string, Cell> = {}
				for (const row of rows) entries[row.id] = unpack<Cell>(row.data)
				return { entries, missing: ids.filter((id) => !(id in entries)) }
			})

		const commit: Interface['commit'] = (caller, input) =>
			Effect.gen(function* () {
				const entryIds = yield* checkIds(input.entries)
				if (!isRecord(input.index.tables) || !isRecord(input.index.values))
					return yield* new InvalidInput({
						message: 'A push needs an index: its tables and values',
					})
				const { userId, browserId } = caller
				return yield* Effect.suspend(() =>
					sql.transaction((): Effect.Effect<PushInfo, StalePush | MissingEntries> => {
						const browser = sql.get<{ head: string | null }>(
							'SELECT head FROM browser WHERE user_id = ? AND id = ?',
							userId,
							browserId,
						)
						const head = browser?.head ?? null
						if ((input.parent ?? null) !== head)
							return Effect.fail(
								new StalePush({
									message:
										'This browser has pushed from somewhere else since (a copied profile?). Push as a new browser, or start from that push.',
									head,
								}),
							)
						const stored = storedOf(userId, entryIds)
						const absent = entryIds.filter((id) => !stored.has(id))
						if (absent.length)
							return Effect.fail(
								new MissingEntries({
									message: `${absent.length} saved tabs aren't uploaded yet; upload them, then push again`,
									missing: absent.slice(0, 1000),
								}),
							)

						const parent = head
							? sql.get<{ seq: number }>('SELECT seq FROM push WHERE id = ?', head)
							: undefined
						const seq = (parent?.seq ?? 0) + 1
						const whole = pack(input.index)
						let base = true
						let data = whole.data
						if (parent) {
							const lastBase =
								sql.get<{ seq: number }>(
									'SELECT MAX(seq) AS seq FROM push WHERE user_id = ? AND browser_id = ? AND base = 1',
									userId,
									browserId,
								)?.seq ?? 0
							const change = pack(
								diff(indexAt(sql, userId, browserId, parent.seq), input.index),
							)
							if (seq - lastBase < BASE_EVERY && change.bytes * 2 < whole.bytes) {
								base = false
								data = change.data
							}
						}
						const id = `psh_${randomBytes(12).toString('base64url')}`
						const name = cleanName(input.name)
						const { sessions, tabs } = countsOf(input.index)
						const row: PushRow = {
							id,
							browser_id: browserId,
							seq,
							parent: head,
							created: now(),
							name,
							epoch: input.epoch,
							revision: input.revision,
							schema_version: input.schemaVersion,
							open_session: input.openSessionId,
							sessions,
							tabs,
							bytes: whole.bytes,
							base: base ? 1 : 0,
						}
						sql.run(
							`INSERT INTO push (${PUSH_COLUMNS}, user_id, data) VALUES (${PUSH_MARKS}, ?, ?)`,
							row.id,
							row.browser_id,
							row.seq,
							row.parent,
							row.created,
							row.name,
							row.epoch,
							row.revision,
							row.schema_version,
							row.open_session,
							row.sessions,
							row.tabs,
							row.bytes,
							row.base,
							userId,
							data,
						)
						sql.run(
							'UPDATE browser SET head = ?, name = ? WHERE user_id = ? AND id = ?',
							id,
							name,
							userId,
							browserId,
						)
						return Effect.succeed(pushInfo(row))
					}),
				)
			})

		const browsers: Interface['browsers'] = (userId, current) =>
			Effect.sync(() =>
				sql
					.all<
						{
							b_id: string
							b_name: string
							signed_in: number
							last_seen: number
							revoked: number | null
						} & Partial<PushRow>
					>(
						`SELECT b.id AS b_id, b.name AS b_name, b.signed_in, b.last_seen, b.revoked, ${PUSH_COLUMNS_OF_P}
						 FROM browser b LEFT JOIN push p ON p.id = b.head
						 WHERE b.user_id = ?
						 ORDER BY (b.id = ?) DESC, COALESCE(p.created, b.signed_in) DESC`,
						userId,
						current ?? '',
					)
					.map(
						(row): BrowserInfo => ({
							id: row.b_id,
							name: row.b_name,
							current: row.b_id === current,
							signedIn: iso(row.signed_in),
							lastSeen: iso(row.last_seen),
							signedOut: row.revoked ? iso(row.revoked) : null,
							head: row.id ? pushInfo(row as PushRow) : null,
						}),
					),
			)

		const history: Interface['history'] = (userId, browserId, options = {}) =>
			Effect.gen(function* () {
				const known = sql.get(
					'SELECT 1 FROM browser WHERE user_id = ? AND id = ?',
					userId,
					browserId,
				)
				if (!known)
					return yield* new NotFound({ message: 'No browser of yours has that id' })
				const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
				return sql
					.all<PushRow>(
						`SELECT ${PUSH_COLUMNS} FROM push WHERE user_id = ? AND browser_id = ? AND seq < ?
						 ORDER BY seq DESC LIMIT ?`,
						userId,
						browserId,
						options.before ?? Number.MAX_SAFE_INTEGER,
						limit,
					)
					.map(pushInfo)
			})

		const read: Interface['read'] = (userId, pushId) =>
			Effect.gen(function* () {
				const row = sql.get<PushRow>(
					`SELECT ${PUSH_COLUMNS} FROM push WHERE id = ? AND user_id = ?`,
					pushId,
					userId,
				)
				if (!row) return yield* new NotFound({ message: 'No push of yours has that id' })
				return { push: pushInfo(row), index: indexAt(sql, userId, row.browser_id, row.seq) }
			})

		return Service.of({ missing, storeEntries, readEntries, commit, browsers, history, read })
	})

export const layer = (options?: { readonly now?: () => number }) =>
	Layer.effect(Service, make(options))
