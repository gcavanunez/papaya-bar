import { describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import * as Accounts from '../src/accounts'
import type { Index } from '../src/delta'
import * as Pushes from '../src/pushes'
import { lastCode, tabs, testServices } from './support'

type T = ReturnType<typeof testServices>

async function signedIn(t: T, browserId = 'b-mac', browserName = 'Chrome on macOS') {
	await t.run(Effect.flatMap(Accounts.Service, (a) => a.addUser('me@example.com')))
	const { pending } = await t.run(
		Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
	)
	const code = await lastCode(t.sent)
	const { caller } = await t.run(
		Effect.flatMap(Accounts.Service, (a) =>
			a.verifyCode({ pending, code, browserId, browserName }),
		),
	)
	return caller
}

/** A library index with these sessions, each pointing at its content entry */
const library = (
	sessions: Record<string, { name: string; tabCount: number }>,
	revision = 1,
): Index => ({
	tables: {
		sessions: Object.fromEntries(
			Object.entries(sessions).map(([id, s]) => [
				id,
				{ ...s, contentId: `c-${id}`, status: 'closed' },
			]),
		),
	},
	values: { schemaVersion: 4, revision },
})

const push = (
	parent: string | null,
	index: Index,
	extra: Partial<Pushes.PushInput> = {},
): Pushes.PushInput => ({
	parent,
	name: 'Chrome on macOS',
	epoch: 'e1',
	revision: Number(index.values.revision),
	schemaVersion: 4,
	openSessionId: 'home',
	entries: Object.values(index.tables.sessions ?? {}).map((s) => String(s.contentId)),
	index,
	...extra,
})

/** A library's worth of sessions (30), so a push's change is small beside its whole index */
const many = () =>
	Object.fromEntries(
		Array.from({ length: 30 }, (_, i) => [
			`old${i}`,
			{ name: `Older session ${i}`, tabCount: i },
		]),
	)
const manyEntries = () =>
	Object.fromEntries(
		Array.from({ length: 30 }, (_, i) => [`c-old${i}`, tabs(`https://old${i}.com`)]),
	)

const pushes = <A, E>(f: (p: Pushes.Interface) => Effect.Effect<A, E>) =>
	Effect.flatMap(Pushes.Service, f)

describe('a push', () => {
	test("needs its saved tabs uploaded first, then becomes the browser's latest", async () => {
		const t = testServices()
		const me = await signedIn(t)
		const index = library({
			trip: { name: 'Trip', tabCount: 2 },
			home: { name: 'Home', tabCount: 1 },
		})
		expect(await t.run(pushes((p) => p.missing(me.userId, ['c-trip', 'c-home'])))).toEqual([
			'c-trip',
			'c-home',
		])
		const refused = await t.fail(pushes((p) => p.commit(me, push(null, index))))
		expect(refused).toMatchObject({ _tag: 'MissingEntries', missing: ['c-trip', 'c-home'] })

		const stored = await t.run(
			pushes((p) =>
				p.storeEntries(me.userId, {
					'c-trip': tabs('https://a.com', 'https://b.com'),
					'c-home': tabs('https://h.com'),
				}),
			),
		)
		expect(stored).toEqual({ stored: 2, kept: 0 })
		const first = await t.run(pushes((p) => p.commit(me, push(null, index))))
		expect(first).toMatchObject({
			seq: 1,
			parent: null,
			sessions: 2,
			tabs: 3,
			name: 'Chrome on macOS',
		})

		const [browser] = await t.run(pushes((p) => p.browsers(me.userId, me.browserId)))
		expect(browser).toMatchObject({
			id: 'b-mac',
			current: true,
			signedOut: null,
			head: { id: first.id },
		})
		expect(await t.run(pushes((p) => p.read(me.userId, first.id)))).toEqual({
			push: first,
			index,
		})
	})

	test('the second uploads only what is new', async () => {
		const t = testServices()
		const me = await signedIn(t)
		const one = library({ ...many(), trip: { name: 'Trip', tabCount: 2 } })
		await t.run(
			pushes((p) =>
				p.storeEntries(me.userId, { ...manyEntries(), 'c-trip': tabs('https://a.com') }),
			),
		)
		const first = await t.run(pushes((p) => p.commit(me, push(null, one))))
		const two = library(
			{
				...many(),
				trip: { name: 'Trip', tabCount: 2 },
				taxes: { name: 'Taxes', tabCount: 1 },
			},
			2,
		)
		expect(await t.run(pushes((p) => p.missing(me.userId, ['c-trip', 'c-taxes'])))).toEqual([
			'c-taxes',
		])
		await t.run(
			pushes((p) => p.storeEntries(me.userId, { 'c-taxes': tabs('https://irs.gov') })),
		)
		const second = await t.run(pushes((p) => p.commit(me, push(first.id, two))))
		expect(second).toMatchObject({ seq: 2, parent: first.id, revision: 2 })
		// Stored as the change from the first: just the new row
		const row = t.sql.get<{ base: number }>('SELECT base FROM push WHERE id = ?', second.id)
		expect(row?.base).toBe(0)
	})

	test('is refused when the browser pushed from somewhere else since', async () => {
		const t = testServices()
		const me = await signedIn(t)
		await t.run(pushes((p) => p.storeEntries(me.userId, { 'c-trip': tabs('https://a.com') })))
		const one = library({ trip: { name: 'Trip', tabCount: 1 } })
		const first = await t.run(pushes((p) => p.commit(me, push(null, one))))
		await t.run(
			pushes((p) =>
				p.commit(me, push(first.id, library({ trip: { name: 'Trip!', tabCount: 1 } }, 2))),
			),
		)
		// A copy of the profile still thinks the first push is the latest
		const stale = await t.fail(pushes((p) => p.commit(me, push(first.id, one))))
		expect(stale).toMatchObject({ _tag: 'StalePush', head: expect.stringMatching(/^psh_/) })
		expect(await t.fail(pushes((p) => p.commit(me, push(null, one))))).toMatchObject({
			_tag: 'StalePush',
		})
	})

	test('every push reads back exactly, with a whole copy every 32', async () => {
		const t = testServices()
		const me = await signedIn(t)
		const sessions: Record<string, { name: string; tabCount: number }> = many()
		const entries: Record<string, unknown> = {}
		await t.run(pushes((p) => p.storeEntries(me.userId, manyEntries())))
		const made: { id: string; index: Index }[] = []
		let parent: string | null = null
		for (let i = 1; i <= 70; i++) {
			sessions[`s${i}`] = { name: `Session ${i}`, tabCount: i }
			if (i % 4 === 0) delete sessions[`s${i - 3}`]
			if (sessions.s2) sessions.s2 = { name: 'Session 2', tabCount: i }
			entries[`c-s${i}`] = tabs(`https://${i}.com`)
			await t.run(
				pushes((p) => p.storeEntries(me.userId, { [`c-s${i}`]: entries[`c-s${i}`] })),
			)
			const index = library(structuredClone(sessions), i)
			const info: Pushes.PushInfo = await t.run(
				pushes((p) => p.commit(me, push(parent, index))),
			)
			made.push({ id: info.id, index })
			parent = info.id
			t.advance(60_000)
		}
		const bases = t.sql
			.all<{ seq: number }>('SELECT seq FROM push WHERE base = 1 ORDER BY seq')
			.map((r) => r.seq)
		expect(bases).toEqual([1, 33, 65])
		for (const { id, index } of made)
			expect((await t.run(pushes((p) => p.read(me.userId, id)))).index).toEqual(index)

		const page = await t.run(pushes((p) => p.history(me.userId, me.browserId, { limit: 50 })))
		expect(page.map((push) => push.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 70 - i))
		const rest = await t.run(
			pushes((p) => p.history(me.userId, me.browserId, { before: page.at(-1)!.seq })),
		)
		expect(rest.map((push) => push.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i))
	})
})

describe('saved tabs', () => {
	test('are stored once and read back as they were', async () => {
		const t = testServices()
		const me = await signedIn(t)
		const trip = tabs('https://a.com', 'https://b.com')
		await t.run(pushes((p) => p.storeEntries(me.userId, { 'c-trip': trip })))
		// They never change: a second upload under the same id is ignored
		expect(
			await t.run(
				pushes((p) => p.storeEntries(me.userId, { 'c-trip': tabs('https://x.com') })),
			),
		).toEqual({
			stored: 0,
			kept: 1,
		})
		expect(await t.run(pushes((p) => p.readEntries(me.userId, ['c-trip', 'c-none'])))).toEqual({
			entries: { 'c-trip': trip },
			missing: ['c-none'],
		})
	})

	test('refuse ids and contents Papaya never makes', async () => {
		const t = testServices()
		const me = await signedIn(t)
		expect(
			await t.fail(pushes((p) => p.storeEntries(me.userId, { 'a b': tabs() }))),
		).toMatchObject({
			_tag: 'InvalidInput',
		})
		expect(
			await t.fail(pushes((p) => p.storeEntries(me.userId, { ok: [1, 2] }))),
		).toMatchObject({
			_tag: 'InvalidInput',
		})
		expect(await t.fail(pushes((p) => p.missing(me.userId, [42])))).toMatchObject({
			_tag: 'InvalidInput',
		})
	})
})

describe("an account's browsers", () => {
	test('each sees the others and their latest push, and only its own account', async () => {
		const t = testServices()
		const mac = await signedIn(t)
		const linux = await signedIn(t, 'b-linux', 'Chromium on Linux')
		await t.run(pushes((p) => p.storeEntries(mac.userId, { 'c-trip': tabs('https://a.com') })))
		const pushed = await t.run(
			pushes((p) =>
				p.commit(mac, push(null, library({ trip: { name: 'Trip', tabCount: 1 } }))),
			),
		)
		const seen = await t.run(pushes((p) => p.browsers(linux.userId, linux.browserId)))
		expect(seen.map((b) => [b.id, b.current, b.head?.id ?? null])).toEqual([
			['b-linux', true, null],
			['b-mac', false, pushed.id],
		])
		expect((await t.run(pushes((p) => p.read(linux.userId, pushed.id)))).push.id).toBe(
			pushed.id,
		)

		// Someone else can't read it
		await t.run(Effect.flatMap(Accounts.Service, (a) => a.addUser('other@example.com')))
		const other = t.sql.get<{ id: string }>(
			"SELECT id FROM user WHERE email = 'other@example.com'",
		)!
		expect(await t.fail(pushes((p) => p.read(other.id, pushed.id)))).toMatchObject({
			_tag: 'NotFound',
		})
		expect(await t.run(pushes((p) => p.readEntries(other.id, ['c-trip'])))).toEqual({
			entries: {},
			missing: ['c-trip'],
		})
	})
})
