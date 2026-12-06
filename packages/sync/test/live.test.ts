/**
 * Live libraries, end to end over real WebSockets: TinyBase's own sync client, on Bun's
 * WebSocket, against papaya-sync's TinyBase server on Bun's. A browser writes its own library;
 * another browser and the dashboard follow it, and what they write is refused; the library is
 * kept in SQLite once everyone has gone.
 */
import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Cause, Effect, Exit, Fiber } from 'effect'
import { createMergeableStore, type MergeableStore } from 'tinybase'
import { createWsSynchronizer } from 'tinybase/synchronizers/synchronizer-ws-client'
import { tableOf } from '../src/live'
import * as Server from '../src/server'
import './support'

const dir = mkdtempSync(path.join(os.tmpdir(), 'papaya-live-test-'))
const outbox = path.join(dir, 'outbox.jsonl')
const database = path.join(dir, 'papaya-sync.db')
let url = ''
let fiber: Fiber.Fiber<unknown, unknown>
const tokens: Record<string, string> = {}
let cookie = ''

const lines = () => {
	try {
		return readFileSync(outbox, 'utf8').trim().split('\n')
	} catch {
		return []
	}
}
async function code(seen: number) {
	for (let i = 0; i < 100 && lines().length <= seen; i++) await Bun.sleep(10)
	return /^(\S+) is your/.exec(JSON.parse(lines().at(-1)!).subject)![1]!
}
const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
	fetch(`${url}${route}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify(body),
	})

async function signIn(id: string) {
	const seen = lines().length
	const { pending } = (await (
		await post('/api/auth/code', { email: 'me@example.com', browser: { name: id } })
	).json()) as { pending: string }
	const answer = await post('/api/auth/verify', {
		pending,
		code: await code(seen),
		browser: { id, name: id },
	})
	tokens[id] = ((await answer.json()) as { token: string }).token
}

/** Ask for a ticket to `browser`'s library, as a browser (by its token) or the dashboard */
async function ticket(browser: string, as: { token?: string; cookie?: string }) {
	const response = await post(
		'/api/live/ticket',
		{ browser },
		as.token
			? { authorization: `Bearer ${as.token}` }
			: { cookie: as.cookie!, 'sec-fetch-site': 'same-origin' },
	)
	return { status: response.status, body: (await response.json()) as any }
}

/** A library followed (or written) over a ticket, as Papaya will */
async function open(path: string) {
	const store = createMergeableStore()
	const synchronizer = await createWsSynchronizer(
		store,
		new WebSocket(`${url.replace(/^http/, 'ws')}${path}`),
	)
	await synchronizer.startSync()
	return { store, synchronizer }
}

async function until(check: () => boolean, ms = 3000) {
	for (const start = Date.now(); !check(); await Bun.sleep(20))
		if (Date.now() - start > ms) throw new Error('Timed out waiting')
}

const nameIn = (store: MergeableStore) => store.getCell('sessions', 'trip', 'name')

beforeAll(async () => {
	const ready = Promise.withResolvers<string>()
	fiber = Effect.runFork(
		Server.run({
			database,
			hostname: '127.0.0.1',
			port: 0,
			remote: 'none',
			trustedProxies: [],
			email: { outbox },
			version: 'test',
			onReady: ready.resolve,
		}).pipe(Effect.scoped),
	)
	url = await ready.promise
	const env = {
		...process.env,
		PAPAYA_SYNC_DATA_DIR: dir,
		PAPAYA_SYNC_CONFIG_DIR: dir,
		PAPAYA_SYNC_STATE_DIR: dir,
	}
	await Bun.spawn(
		[path.join(import.meta.dir, '..', 'bin', 'papaya-sync'), 'users', 'add', 'me@example.com'],
		{
			env,
		},
	).exited
	await signIn('b-mac')
	await signIn('b-pc')
	const seen = lines().length
	const asked = await post(
		'/api/web/code',
		{ email: 'me@example.com' },
		{ 'sec-fetch-site': 'same-origin' },
	)
	const pending = asked.headers.getSetCookie()[0]!.split(';')[0]!
	const verified = await post(
		'/api/web/verify',
		{ code: await code(seen) },
		{ cookie: pending, 'sec-fetch-site': 'same-origin' },
	)
	cookie = verified.headers
		.getSetCookie()
		.find((c) => c.startsWith('papaya_session='))!
		.split(';')[0]!
})

afterAll(() => {
	rmSync(dir, { recursive: true, force: true })
})

describe('tickets', () => {
	test('let a browser write its own library, and anyone else of yours follow it', async () => {
		expect((await ticket('b-mac', { token: tokens['b-mac'] })).body).toMatchObject({
			writer: true,
			path: expect.stringMatching(/^\/api\/live\/socket\?ticket=/),
		})
		expect((await ticket('b-mac', { token: tokens['b-pc'] })).body.writer).toBe(false)
		expect((await ticket('b-mac', { cookie })).body.writer).toBe(false)
	})

	test("are only for your own browsers, and refused to another site's request", async () => {
		const stranger = await ticket('b-nope', { token: tokens['b-mac'] })
		expect(stranger).toMatchObject({ status: 404, body: { _tag: 'NotFound' } })
		const forged = await post(
			'/api/live/ticket',
			{ browser: 'b-mac' },
			{ cookie, 'sec-fetch-site': 'cross-site' },
		)
		expect(forged.status).toBe(403)
		const signedOut = await post('/api/live/ticket', { browser: 'b-mac' })
		expect(signedOut.status).toBe(401)
	})

	test('open one WebSocket, once; the socket refuses anything else', async () => {
		const { path } = (await ticket('b-mac', { token: tokens['b-pc'] })).body
		const first = await open(path)
		await first.synchronizer.destroy()
		const again = new WebSocket(`${url.replace(/^http/, 'ws')}${path}`)
		const outcome = await new Promise<string>((resolve) => {
			again.addEventListener('open', () => resolve('opened'))
			again.addEventListener('error', () => resolve('refused'))
			again.addEventListener('close', () => resolve('refused'))
		})
		expect(outcome).toBe('refused')
		expect((await fetch(`${url}/api/live/socket`)).status).toBe(426)
	})
})

describe('a live library', () => {
	test('reaches its followers as its browser changes it; theirs are refused', async () => {
		const owner = await open((await ticket('b-mac', { token: tokens['b-mac'] })).body.path)
		const follower = await open((await ticket('b-mac', { token: tokens['b-pc'] })).body.path)
		const dashboard = await open((await ticket('b-mac', { cookie })).body.path)

		owner.store.setRow('sessions', 'trip', { name: 'Trip', tabCount: 3 })
		await until(() => nameIn(follower.store) === 'Trip' && nameIn(dashboard.store) === 'Trip')
		owner.store.setCell('sessions', 'trip', 'name', 'Trip to Lisbon')
		await until(() => nameIn(follower.store) === 'Trip to Lisbon')

		// A follower's write goes nowhere, and the server puts it back
		follower.store.setCell('sessions', 'trip', 'name', 'Hijacked')
		follower.store.setRow('sessions', 'extra', { name: 'Extra' })
		await until(() => nameIn(follower.store) === 'Trip to Lisbon')
		await Bun.sleep(200)
		expect(nameIn(owner.store)).toBe('Trip to Lisbon')
		expect(nameIn(dashboard.store)).toBe('Trip to Lisbon')
		expect(owner.store.hasRow('sessions', 'extra')).toBe(false)

		for (const { synchronizer } of [owner, follower, dashboard]) await synchronizer.destroy()
	})

	test('is kept in SQLite, a table of its own, once everyone has gone', async () => {
		await Bun.sleep(300)
		const db = new Database(database, { readonly: true })
		const tables = db
			.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'live_%'")
			.all() as { name: string }[]
		const userId = (db.query('SELECT id FROM user').get() as { id: string }).id
		expect(tables.map((t) => t.name)).toContain(tableOf(`${userId}/b-mac`))
		const [row] = db.query(`SELECT * FROM ${tableOf(`${userId}/b-mac`)}`).all() as Record<
			string,
			string
		>[]
		expect(JSON.stringify(row)).toContain('Trip to Lisbon')
		db.close()

		const later = await open((await ticket('b-mac', { cookie })).body.path)
		await until(() => nameIn(later.store) === 'Trip to Lisbon')
		await later.synchronizer.destroy()
	})
})

describe('the service', () => {
	test('stops cleanly, live libraries and all (systemd counts anything else as a failure)', async () => {
		const exit = await Effect.runPromise(
			Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber))),
		)
		expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
	})
})
