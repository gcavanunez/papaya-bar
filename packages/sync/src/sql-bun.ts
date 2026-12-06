import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { Effect, Layer } from 'effect'
import { Db, migrate, type Sql, type SqlValue } from './sql'

/** The storage seam on bun:sqlite, for the service at home and for tests (":memory:") */
export function openSql(file: string): Sql & { close(): void } {
	if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
	const db = new Database(file, { create: true, strict: true })
	db.run('PRAGMA journal_mode = WAL')
	db.run('PRAGMA busy_timeout = 5000')
	db.run('PRAGMA synchronous = NORMAL')
	const sql: Sql & { close(): void } = {
		all: <T>(query: string, ...params: SqlValue[]) => db.query(query).all(...params) as T[],
		get: <T>(query: string, ...params: SqlValue[]) =>
			(db.query(query).get(...params) as T | null) ?? undefined,
		run: (query: string, ...params: SqlValue[]) => ({ changes: db.run(query, params).changes }),
		transaction: <T>(work: () => T) => db.transaction(work)(),
		close: () => db.close(),
	}
	migrate(sql)
	return sql
}

/** The database as a layer, closed when the layer's scope ends */
export const layer = (file: string) =>
	Layer.effect(
		Db,
		Effect.acquireRelease(
			Effect.sync(() => openSql(file)),
			(sql) => Effect.sync(() => sql.close()),
		),
	)
