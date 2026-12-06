import { describe, expect, test } from 'bun:test'
import { apply, diff, type Cell, type Index } from '../src/delta'

const index = (sessions: Record<string, Record<string, Cell>>, values = {}): Index => ({
	tables: { sessions },
	values,
})

describe('a change from one index to the next', () => {
	test('holds only the rows that changed, and rebuilds the next index exactly', () => {
		const before = index(
			{
				a: { name: 'Trip', tabCount: 2 },
				b: { name: 'Taxes', tabCount: 1 },
				c: { name: 'Gone' },
			},
			{ schemaVersion: 4, migratedAt: 90 },
		)
		const after: Index = {
			tables: {
				sessions: { a: { tabCount: 3, name: 'Trip' }, b: { name: 'Taxes', tabCount: 1 } },
				checkpoints: { k: { sessionId: 'a', createdAt: 5 } },
			},
			values: { schemaVersion: 4 },
		}
		const change = diff(before, after)
		expect(change).toEqual({
			tables: {
				sessions: { a: { tabCount: 3, name: 'Trip' }, c: null },
				checkpoints: { k: { sessionId: 'a', createdAt: 5 } },
			},
			values: { migratedAt: null },
		})
		expect(apply(before, change)).toEqual(after)
		// The index it started from is left as it was
		expect(before.tables.sessions!.c).toEqual({ name: 'Gone' })
	})

	test('rows equal but for key order are the same row', () => {
		const before = index({ a: { name: 'Trip', tabCount: 2 } })
		expect(diff(before, index({ a: { tabCount: 2, name: 'Trip' } }))).toEqual({})
	})

	test('a table emptied goes away', () => {
		const before: Index = {
			tables: { sessions: { a: { name: 'x' } }, checkpoints: { k: {} } },
			values: {},
		}
		const after: Index = { tables: { sessions: { a: { name: 'x' } } }, values: {} }
		expect(apply(before, diff(before, after))).toEqual(after)
	})

	test('many changes in a row rebuild every step', () => {
		let current = index({})
		const steps: Index[] = []
		for (let i = 0; i < 60; i++) {
			const sessions = { ...current.tables.sessions }
			sessions[`s${i}`] = { name: `Session ${i}`, tabCount: i }
			if (i % 3 === 0) delete sessions[`s${i - 2}`]
			if (i % 5 === 0 && sessions.s1) sessions.s1 = { ...sessions.s1, tabCount: i * 10 }
			const next = index(sessions, { revision: i })
			steps.push(next)
			expect(apply(current, diff(current, next))).toEqual(next)
			current = next
		}
		expect(Object.keys(current.tables.sessions!).length).toBeGreaterThan(30)
	})
})
