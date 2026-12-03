/**
 * The dashboard with its app built: signed in, papaya-sync serves the app (the extension's
 * Sessions pages) and its files, and the API answers the app's cookie for what it reads.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import * as Server from '../src/server'
import { folderAssets } from '../src/web/assets-fs'
import { tabs } from './support'

const dir = mkdtempSync(path.join(os.tmpdir(), 'papaya-app-test-'))
const outbox = path.join(dir, 'outbox.jsonl')
const build = path.join(dir, 'dist-web')
let url = ''
let fiber: Fiber.Fiber<unknown, unknown>
let token = ''
let cookie = ''

const sent = () => {
	try {
		return readFileSync(outbox, 'utf8').trim().split('\n').length
	} catch {
		return 0
	}
}
async function code(seen: number) {
	for (let i = 0; i < 100 && sent() <= seen; i++) await Bun.sleep(10)
	return /^(\S+) is your/.exec(
		JSON.parse(readFileSync(outbox, 'utf8').trim().split('\n').at(-1)!).subject,
	)![1]!
}

const get = (route: string, headers: Record<string, string> = {}) =>
	fetch(`${url}${route}`, { redirect: 'manual', headers: { cookie, ...headers } })

beforeAll(async () => {
	mkdirSync(path.join(build, 'assets'), { recursive: true })
	writeFileSync(
		path.join(build, 'web.html'),
		'<!doctype html><div id="app"></div><script type="module" src="/assets/web-abc.js"></script>',
	)
	writeFileSync(path.join(build, 'assets', 'web-abc.js'), 'console.log("the app")')
	writeFileSync(path.join(dir, 'secret.txt'), 'not for the web')
	const ready = Promise.withResolvers<string>()
	fiber = Effect.runFork(
		Server.run({
			database: path.join(dir, 'papaya-sync.db'),
			hostname: '127.0.0.1',
			port: 0,
			remote: 'none',
			trustedProxies: [],
			email: { outbox },
			version: 'test',
			assets: folderAssets(build),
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
		{ env },
	).exited

	// A browser signs in and pushes
	let seen = sent()
	const asked: any = await (
		await fetch(`${url}/api/auth/code`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ email: 'me@example.com' }),
		})
	).json()
	const verified: any = await (
		await fetch(`${url}/api/auth/verify`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				pending: asked.pending,
				code: await code(seen),
				browser: { id: 'b-mac', name: 'Mac' },
			}),
		})
	).json()
	token = verified.token
	const api = (method: string, route: string, body: unknown) =>
		fetch(`${url}${route}`, {
			method,
			headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		})
	await api('POST', '/api/entries', { entries: { 'c-trip': tabs('https://a.example') } })
	await api('POST', '/api/pushes', {
		parent: null,
		name: 'Mac',
		epoch: 'e',
		revision: 1,
		schemaVersion: 4,
		openSessionId: '',
		entries: ['c-trip'],
		index: {
			tables: { sessions: { trip: { name: 'Trip', contentId: 'c-trip', tabCount: 1 } } },
			values: {},
		},
	})

	// You sign in on the dashboard
	seen = sent()
	const signIn = await fetch(`${url}/sign-in`, {
		method: 'POST',
		redirect: 'manual',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: 'email=me%40example.com',
	})
	const pending = signIn.headers.getSetCookie()[0]!.split(';')[0]!
	const verify = await fetch(`${url}/verify`, {
		method: 'POST',
		redirect: 'manual',
		headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: pending },
		body: `code=${await code(seen)}`,
	})
	cookie = verify.headers
		.getSetCookie()
		.find((c) => c.startsWith('papaya_session='))!
		.split(';')[0]!
})

afterAll(async () => {
	await Effect.runPromise(Fiber.interrupt(fiber))
	rmSync(dir, { recursive: true, force: true })
})

describe('the dashboard app', () => {
	test('is served to you signed in, for every address of it, with its own CSP', async () => {
		for (const route of ['/', '/browsers/b-mac', '/browsers/b-mac/sessions/trip']) {
			const page = await get(route)
			expect(page.status).toBe(200)
			expect(await page.text()).toContain('<div id="app">')
			expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
			expect(page.headers.get('cache-control')).toBe('no-store')
		}
	})

	test('signed out, you get the sign-in page instead', async () => {
		const page = await fetch(`${url}/`)
		expect(await page.text()).toContain('Email me a code')
		const deep = await fetch(`${url}/browsers/b-mac`, { redirect: 'manual' })
		expect(deep.status).toBe(303)
	})

	test('its files, kept for good since their names change with them; nothing outside the build', async () => {
		const js = await fetch(`${url}/assets/web-abc.js`)
		expect(js.headers.get('content-type')).toContain('text/javascript')
		expect(js.headers.get('cache-control')).toContain('immutable')
		expect(await js.text()).toContain('the app')
		expect((await fetch(`${url}/assets/web-nope.js`)).status).toBe(404)
		for (const sneaky of [
			'/assets/..%2F..%2Fsecret.txt',
			'/assets/%2e%2e/%2e%2e/secret.txt',
			'/..%2Fsecret.txt',
		])
			expect(await (await fetch(`${url}${sneaky}`)).text()).not.toContain('not for the web')
	})
})

describe('the API, from the app', () => {
	test('answers its cookie for what it reads', async () => {
		const me = await (await get('/api/auth')).json()
		expect(me).toEqual({ user: { email: 'me@example.com' }, browser: null })
		const browsers = (await (await get('/api/browsers')).json()) as any[]
		expect(browsers.map((b: { id: string; current: boolean }) => [b.id, b.current])).toEqual([
			['b-mac', false],
		])
		const read = await fetch(`${url}/api/entries/read`, {
			method: 'POST',
			headers: {
				cookie,
				'content-type': 'application/json',
				'sec-fetch-site': 'same-origin',
			},
			body: JSON.stringify({ ids: ['c-trip'] }),
		})
		expect(((await read.json()) as any).entries['c-trip']).toEqual(tabs('https://a.example'))
	})

	test('never lets the cookie push, and refuses what other sites send with it', async () => {
		const push = await fetch(`${url}/api/entries`, {
			method: 'POST',
			headers: {
				cookie,
				'content-type': 'application/json',
				'sec-fetch-site': 'same-origin',
			},
			body: JSON.stringify({ entries: {} }),
		})
		expect(push.status).toBe(401)
		const forged = await fetch(`${url}/api/browsers/b-mac`, {
			method: 'DELETE',
			headers: { cookie, 'sec-fetch-site': 'cross-site' },
		})
		expect(forged.status).toBe(403)
		const own = await fetch(`${url}/api/browsers/b-mac`, {
			method: 'DELETE',
			headers: { cookie, 'sec-fetch-site': 'same-origin' },
		})
		expect(await own.json()).toEqual({ revoked: true })
		const after = await fetch(`${url}/api/auth`, {
			headers: { authorization: `Bearer ${token}` },
		})
		expect(after.status).toBe(401)
	})
})
