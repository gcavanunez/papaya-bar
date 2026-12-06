/**
 * Phase B's "done when", end to end over HTTP: a scripted client signs in with a code from
 * the test outbox, pushes twice (the second uploads only what's new) and reads it all back;
 * a revoked token, a wrong code and an address off the tailnet are each refused. The person
 * and the revoke go through the real CLI, on the same database the running service uses.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import * as Paths from '../src/paths'
import * as Server from '../src/server'
import { tabs } from './support'

const dir = mkdtempSync(path.join(os.tmpdir(), 'papaya-sync-test-'))
const env = {
	...process.env,
	PAPAYA_SYNC_CONFIG_DIR: path.join(dir, 'config'),
	PAPAYA_SYNC_DATA_DIR: path.join(dir, 'data'),
	PAPAYA_SYNC_STATE_DIR: path.join(dir, 'state'),
}
const files = Paths.files(Paths.roots(env))
const outbox = path.join(dir, 'outbox.jsonl')
const BIN = path.join(import.meta.dir, '..', 'bin', 'papaya-sync')

/** Run the CLI without blocking, so the service in this same process can answer it */
async function cli(...args: string[]) {
	const child = Bun.spawn([BIN, ...args], { env, stdout: 'pipe', stderr: 'pipe' })
	const [out, err, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	if (code !== 0) throw new Error(`papaya-sync ${args.join(' ')} failed: ${out}${err}`)
	return out + err
}

let url = ''
let fiber: Fiber.Fiber<unknown, unknown>

beforeAll(async () => {
	await cli('users', 'add', 'me@example.com')
	const ready = Promise.withResolvers<string>()
	fiber = Effect.runFork(
		Server.run({
			database: files.database,
			hostname: '127.0.0.1',
			port: 0,
			remote: 'tailnet',
			// Standing in for Caddy, so the test can name a client in X-Forwarded-For
			trustedProxies: ['127.0.0.1'],
			email: { outbox },
			version: 'test',
			registration: files.registration,
			onReady: ready.resolve,
		}).pipe(Effect.scoped),
	)
	url = await ready.promise
})

afterAll(async () => {
	await Effect.runPromise(Fiber.interrupt(fiber))
	rmSync(dir, { recursive: true, force: true })
})

let token = ''

async function call(
	method: string,
	route: string,
	body?: unknown,
	headers: Record<string, string> = {},
) {
	const response = await fetch(`${url}${route}`, {
		method,
		headers: {
			...(body === undefined ? {} : { 'content-type': 'application/json' }),
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	})
	return {
		status: response.status,
		body: (await response.json().catch(() => null)) as any,
		headers: response.headers,
	}
}

async function codeFromOutbox(): Promise<string> {
	for (let i = 0; i < 100; i++) {
		const lines = (() => {
			try {
				return readFileSync(outbox, 'utf8').trim().split('\n')
			} catch {
				return []
			}
		})()
		const last = lines.at(-1)
		if (last) {
			const { subject } = JSON.parse(last) as { subject: string }
			return /^(\S+) is your/.exec(subject)![1]!
		}
		await Bun.sleep(10)
	}
	throw new Error('No code in the outbox')
}

const index = (sessions: Record<string, string>, revision: number) => ({
	tables: {
		sessions: Object.fromEntries(
			Object.entries(sessions).map(([id, name]) => [
				id,
				{ name, contentId: `c-${id}`, tabCount: 1, status: 'closed' },
			]),
		),
	},
	values: { schemaVersion: 4 },
	revision,
})

/** Push as Papaya will: ask what's missing, upload it, then commit */
async function pushLibrary(
	parent: string | null,
	sessions: Record<string, string>,
	revision: number,
) {
	const { values, tables } = index(sessions, revision)
	const ids = Object.keys(sessions).map((id) => `c-${id}`)
	const { body: asked } = await call('POST', '/api/entries/missing', { ids })
	if (asked.missing.length) {
		const entries = Object.fromEntries(
			asked.missing.map((id: string) => [id, tabs(`https://${id}.com`)]),
		)
		expect((await call('POST', '/api/entries', { entries })).status).toBe(200)
	}
	const committed = await call('POST', '/api/pushes', {
		parent,
		name: 'Chrome on macOS',
		epoch: 'e1',
		revision,
		schemaVersion: 4,
		openSessionId: 'home',
		entries: ids,
		index: { tables, values },
	})
	return { uploaded: asked.missing as string[], committed }
}

describe('papaya-sync, as the extension will use it', () => {
	let first = ''
	let second = ''

	test('signs in with an emailed code; a wrong code is refused', async () => {
		const asked = await call('POST', '/api/auth/code', {
			email: 'me@example.com',
			browser: { name: 'Chrome on macOS' },
		})
		expect(asked.status).toBe(200)
		expect(asked.headers.get('access-control-allow-origin')).toBe('*')
		const code = await codeFromOutbox()
		const wrong = await call('POST', '/api/auth/verify', {
			pending: asked.body.pending,
			code: code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ',
			browser: { id: 'b-mac', name: 'Chrome on macOS' },
		})
		expect(wrong.status).toBe(400)
		expect(wrong.body).toMatchObject({ _tag: 'CodeRejected', final: false })

		const right = await call('POST', '/api/auth/verify', {
			pending: asked.body.pending,
			code,
			browser: { id: 'b-mac', name: 'Chrome on macOS' },
		})
		expect(right.status).toBe(200)
		expect(right.body).toMatchObject({
			user: { email: 'me@example.com' },
			browser: { id: 'b-mac' },
		})
		token = right.body.token
		expect((await call('GET', '/api/auth')).body.user.email).toBe('me@example.com')
	})

	test('pushes twice; the second uploads only what is new', async () => {
		const one = await pushLibrary(null, { trip: 'Trip', home: 'Home' }, 1)
		expect(one.uploaded.sort()).toEqual(['c-home', 'c-trip'])
		expect(one.committed.status).toBe(201)
		first = one.committed.body.id

		const two = await pushLibrary(first, { trip: 'Trip', home: 'Home', taxes: 'Taxes' }, 2)
		expect(two.uploaded).toEqual(['c-taxes'])
		expect(two.committed.status).toBe(201)
		expect(two.committed.body).toMatchObject({ seq: 2, parent: first, sessions: 3 })
		second = two.committed.body.id

		// Pushing from the first again, as a copied profile would, is refused
		const stale = await pushLibrary(first, { trip: 'Trip' }, 3)
		expect(stale.committed.status).toBe(409)
		expect(stale.committed.body).toMatchObject({ _tag: 'StalePush', head: second })
	})

	test('reads it all back', async () => {
		const { body: browsers } = await call('GET', '/api/browsers')
		expect(browsers).toHaveLength(1)
		expect(browsers[0]).toMatchObject({
			id: 'b-mac',
			current: true,
			head: { id: second, seq: 2 },
		})
		const { body: history } = await call('GET', '/api/browsers/b-mac/pushes')
		expect(history.map((p: { id: string }) => p.id)).toEqual([second, first])
		for (const [id, sessions] of [
			[first, { trip: 'Trip', home: 'Home' }],
			[second, { trip: 'Trip', home: 'Home', taxes: 'Taxes' }],
		] as const) {
			const { body } = await call('GET', `/api/pushes/${id}`)
			const { tables, values } = index(sessions, 0)
			expect(body.index).toEqual({ tables, values })
		}
		const { body: read } = await call('POST', '/api/entries/read', {
			ids: ['c-trip', 'c-taxes', 'c-nope'],
		})
		expect(read.entries['c-taxes']).toEqual(tabs('https://c-taxes.com'))
		expect(read.missing).toEqual(['c-nope'])
	})

	test('only from this machine and the tailnet', async () => {
		expect(
			(await call('GET', '/api/info', undefined, { 'x-forwarded-for': '100.101.102.103' }))
				.status,
		).toBe(200)
		const outside = await call('GET', '/api/info', undefined, { 'x-forwarded-for': '8.8.8.8' })
		expect(outside.status).toBe(403)
		// Refused before sign-in is looked at: even a good token gets nothing
		expect(
			(await call('GET', '/api/browsers', undefined, { 'x-forwarded-for': '8.8.8.8' }))
				.status,
		).toBe(403)
	})

	test('refuses big bodies, unknown routes and missing tokens', async () => {
		const huge = await fetch(`${url}/api/entries`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: 'x'.repeat(9 * 1024 * 1024),
		})
		expect(huge.status).toBe(413)
		expect((await call('GET', '/api/nothing')).status).toBe(404)
		expect((await call('PUT', '/api/pushes')).status).toBe(405)
		const garbled = await call('POST', '/api/pushes', { parent: 7 })
		expect(garbled.status).toBe(400)
		expect(garbled.body).toMatchObject({ _tag: 'InvalidInput' })
		expect(garbled.body.message).toMatch(/^Invalid payload: /)
		const saved = token
		token = ''
		expect((await call('GET', '/api/browsers')).body).toMatchObject({
			_tag: 'Unauthorized',
			message: 'Sign in first',
		})
		token = saved
		const preflight = await fetch(`${url}/api/pushes`, { method: 'OPTIONS' })
		expect(preflight.status).toBe(204)
		expect(preflight.headers.get('access-control-allow-headers')).toContain('authorization')
	})

	test('the CLI shows it running, and a revoked browser stops at once', async () => {
		expect(await cli('service', 'status')).toContain(`running at ${url}`)
		expect(await cli('browsers', 'list')).toMatch(/Chrome on macOS[\s\S]*#2: 3 sessions/)
		await cli('browsers', 'revoke', 'b-mac')
		const after = await call('GET', '/api/auth')
		expect(after.status).toBe(401)
		expect(after.body.message).toMatch(/signed out/)
	})
})
