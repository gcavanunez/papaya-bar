/**
 * A pushed library index, and the change from one push's index to the next. A push is
 * stored as its change from the push before (usually a few rows: what autosave touched),
 * with the whole index every so often, so reading an old push stays quick.
 *
 * The server doesn't read the rows: an index is tables of rows of cells, and a change
 * replaces whole rows. That keeps it working whatever the library's schema becomes.
 */
import type { Schema } from 'effect'

export type Cell = Schema.Json
export type Row = Record<string, Cell>
export interface Index {
	tables: Record<string, Record<string, Row>>
	values: Record<string, Cell>
}

/** Rows (and values) set to their new contents; `null` for each one that's gone */
export interface Change {
	tables?: Record<string, Record<string, Row | null>>
	values?: Record<string, Cell | null>
}

/** JSON with object keys sorted, so two equal rows always compare equal */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
	if (value && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
	}
	return JSON.stringify(value) ?? 'null'
}

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)

export function diff(previous: Index, next: Index): Change {
	const tables: NonNullable<Change['tables']> = {}
	for (const name of new Set([...Object.keys(previous.tables), ...Object.keys(next.tables)])) {
		const before = previous.tables[name] ?? {}
		const after = next.tables[name] ?? {}
		const rows: Record<string, Row | null> = {}
		for (const id of Object.keys(after)) if (!same(before[id], after[id])) rows[id] = after[id]!
		for (const id of Object.keys(before)) if (!(id in after)) rows[id] = null
		if (Object.keys(rows).length) tables[name] = rows
	}
	const values: Record<string, Cell | null> = {}
	for (const id of Object.keys(next.values))
		if (!same(previous.values[id], next.values[id])) values[id] = next.values[id] ?? null
	for (const id of Object.keys(previous.values)) if (!(id in next.values)) values[id] = null
	return {
		...(Object.keys(tables).length ? { tables } : {}),
		...(Object.keys(values).length ? { values } : {}),
	}
}

/** The index after a change; `previous` is left as it was */
export function apply(previous: Index, change: Change): Index {
	const tables: Index['tables'] = {}
	for (const [name, rows] of Object.entries(previous.tables)) tables[name] = { ...rows }
	for (const [name, rows] of Object.entries(change.tables ?? {})) {
		const table = (tables[name] ??= {})
		for (const [id, row] of Object.entries(rows)) {
			if (row === null) delete table[id]
			else table[id] = row
		}
		if (!Object.keys(table).length) delete tables[name]
	}
	const values = { ...previous.values }
	for (const [id, value] of Object.entries(change.values ?? {})) {
		if (value === null) delete values[id]
		else values[id] = value
	}
	return { tables, values }
}
