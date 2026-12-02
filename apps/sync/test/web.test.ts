/**
 * The dashboard, over HTTP as a browser uses it: sign in with a code from the test outbox,
 * look at what a browser pushed, and sign out. A browser pushes first through the API, with a
 * session whose name and tabs try to break the page.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import * as Server from '../src/server'
import { tabs } from './support'

const dir = mkdtempSync(path.join(os.tmpdir(), 'papaya-web-test-'))
const outbox = path.join(dir, 'outbox.jsonl')
let url = ''
let fiber: Fiber.Fiber<unknown, unknown>
let token = ''
const pushes: string[] = []

async function codeFromOutbox(seen: number): Promise<string> {
	for (let i = 0; i < 100; i++) {
		const lines = (() => {
			try {
				return readFileSync(outbox, 'utf8').trim().split('\n')
			} catch {
				return []
			}
		})()
		if (lines.length > seen)
			return /^(\S+) is your/.exec(JSON.parse(lines.at(-1)!).subject)![1]!
		await Bun.sleep(10)
	}
	throw new Error('No code in the outbox')
}
const sent = () => {
	try {
		return readFileSync(outbox, 'utf8').trim().split('\n').length
	} catch {
		return 0
	}
}

async function api(method: string, route: string, body?: unknown) {
	const response = await fetch(`${url}${route}`, {
		method,
		headers: {
			'content-type': 'application/json',
			...(token ? { authorization: `Bearer ${token}` } : {}),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	})
	return { status: response.status, body: (await response.json()) as any }
}

const sessions = {
	home: {
		name: 'Home',
		kind: 'home',
		contentId: 'c-home',
		tabCount: 2,
		updatedAt: 1,
		color: 'grey',
	},
	trip: {
		name: '<script>alert(1)</script> Trip',
		description: 'Lisbon & Porto',
		contentId: 'c-trip-2',
		tabCount: 3,
		color: 'blue',
		updatedAt: 2,
		lastOpenedAt: 3,
	},
	old: { name: 'Old stuff', contentId: 'c-old', tabCount: 1, archivedAt: 5, updatedAt: 5 },
}

async function push(parent: string | null, index: object, entries: string[]) {
	const { body } = await api('POST', '/api/pushes', {
		parent,
		name: 'Chrome on macOS',
		epoch: 'e1',
		revision: pushes.length + 1,
		schemaVersion: 4,
		openSessionId: 'trip',
		entries,
		index,
	})
	pushes.push(body.id)
	return body.id as string
}

beforeAll(async () => {
	const ready = Promise.withResolvers<string>()
	const database = path.join(dir, 'papaya-sync.db')
	fiber = Effect.runFork(
		Server.run({
			database,
			hostname: '127.0.0.1',
			port: 0,
			remote: 'none',
			trustedProxies: ['127.0.0.1'],
			email: { outbox },
			version: 'test',
			onReady: ready.resolve,
		}).pipe(Effect.scoped),
	)
	url = await ready.promise
	// Someone on the list, signed in from a browser that pushes twice
	const add = Bun.spawn(
		[path.join(import.meta.dir, '..', 'bin', 'papaya-sync'), 'users', 'add', 'me@example.com'],
		{
			env: {
				...process.env,
				PAPAYA_SYNC_DATA_DIR: dir,
				PAPAYA_SYNC_CONFIG_DIR: dir,
				PAPAYA_SYNC_STATE_DIR: dir,
			},
		},
	)
	await add.exited
	const seen = sent()
	const { body } = await api('POST', '/api/auth/code', {
		email: 'me@example.com',
		browser: { name: 'Chrome on macOS' },
	})
	const code = await codeFromOutbox(seen)
	token = (
		await api('POST', '/api/auth/verify', {
			pending: body.pending,
			code,
			browser: { id: 'b-mac', name: 'Chrome on macOS' },
		})
	).body.token
	await api('POST', '/api/entries', {
		entries: {
			'c-home': tabs('https://news.example', 'https://mail.example'),
			'c-trip-1': tabs('https://flights.example'),
			'c-trip-2': {
				tabs: [
					{
						url: 'https://flights.example',
						title: 'Flights',
						favIconUrl: 'https://flights.example/f.ico',
						windowId: 1,
						groupId: 7,
						active: true,
					},
					{
						url: 'https://hotel.example',
						title: 'Hotel',
						favIconUrl: 'http://insecure.example/i.ico',
						windowId: 1,
						groupId: 7,
						active: false,
					},
					{
						url: 'javascript:alert(2)',
						title: 'Sneaky',
						favIconUrl: '',
						windowId: 2,
						groupId: -1,
						active: false,
					},
				],
				groups: [
					{ id: 7, title: 'Booking', color: 'green', collapsed: false, windowId: 1 },
				],
				windows: [{ id: 1 }, { id: 2 }],
			},
			'c-old': tabs('https://old.example'),
		},
	})
	const first = await push(
		null,
		{ tables: { sessions: { home: sessions.home } }, values: { schemaVersion: 4 } },
		['c-home'],
	)
	await push(
		first,
		{
			tables: {
				sessions,
				checkpoints: {
					'c-trip-1': {
						sessionId: 'trip',
						createdAt: 1_790_000_000_000,
						reason: 'manual',
						tabCount: 1,
					},
				},
			},
			values: { schemaVersion: 4 },
		},
		['c-home', 'c-trip-2', 'c-old', 'c-trip-1'],
	)
})

afterAll(async () => {
	await Effect.runPromise(Fiber.interrupt(fiber))
	rmSync(dir, { recursive: true, force: true })
})

/** A browser on the dashboard: keeps its cookies, posts forms from this site */
function visitor(headers: Record<string, string> = {}) {
	const jar = new Map<string, string>()
	return {
		jar,
		async go(
			method: string,
			route: string,
			form?: Record<string, string>,
			extra: Record<string, string> = {},
		) {
			const response = await fetch(`${url}${route}`, {
				method,
				redirect: 'manual',
				headers: {
					...headers,
					cookie: [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '),
					...(form
						? {
								'content-type': 'application/x-www-form-urlencoded',
								'sec-fetch-site': 'same-origin',
							}
						: {}),
					...extra,
				},
				...(form ? { body: new URLSearchParams(form).toString() } : {}),
			})
			for (const cookie of response.headers.getSetCookie()) {
				const [pair] = cookie.split(';')
				const [name, value] = [
					pair!.slice(0, pair!.indexOf('=')),
					decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1)),
				]
				if (/Max-Age=0/.test(cookie)) jar.delete(name)
				else jar.set(name, value)
			}
			const body = await response.text()
			return {
				status: response.status,
				headers: response.headers,
				/** The page with each run of whitespace made one space, as a browser shows it */
				text: body.replace(/\s+/g, ' '),
				raw: body,
				cookies: response.headers.getSetCookie(),
			}
		},
	}
}

describe('the dashboard', () => {
	const me = visitor()

	test('signed out, it asks for an email, and sends a code', async () => {
		const home = await me.go('GET', '/')
		expect(home.status).toBe(200)
		expect(home.headers.get('content-type')).toContain('text/html')
		const csp = home.headers.get('content-security-policy')!
		expect(csp).toContain("default-src 'none'")
		expect(home.text).toContain('Email me a code')
		// One script, the one that shows times in your time zone, allowed by its hash alone
		const scripts = [...home.raw.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
		expect(scripts).toHaveLength(1)
		const hash = new Bun.CryptoHasher('sha256').update(scripts[0]!).digest('base64')
		expect(csp).toContain(`script-src 'sha256-${hash}';`)

		const seen = sent()
		const asked = await me.go('POST', '/sign-in', { email: 'me@example.com' })
		expect(asked.text).toContain('Check your email')
		expect(asked.cookies[0]).toMatch(
			/^papaya_pending=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=900$/,
		)
		await codeFromOutbox(seen)
		const mail = JSON.parse(readFileSync(outbox, 'utf8').trim().split('\n').at(-1)!)
		expect(mail.text).toContain(`Type it on ${new URL(url).host} within 15 minutes`)
		// Reloading still asks for the code
		expect((await me.go('GET', '/')).text).toContain('name="code"')
	})

	test('a wrong code is refused; the right one signs in', async () => {
		const wrong = await me.go('POST', '/verify', { code: 'ZZZZZZ' })
		expect(wrong.status).toBe(400)
		expect(wrong.text).toContain('isn&#39;t right')
		const seen = sent()
		await me.go('POST', '/sign-in', { email: 'me@example.com' })
		const code = await codeFromOutbox(seen)
		const right = await me.go('POST', '/verify', { code: code.toLowerCase() })
		expect(right.status).toBe(303)
		expect(right.headers.get('location')).toBe('/')
		expect(me.jar.has('papaya_session')).toBe(true)
		expect(me.jar.has('papaya_pending')).toBe(false)
	})

	test('lists your browsers with their latest push and what each has open', async () => {
		const home = await me.go('GET', '/')
		expect(home.text).toContain('Chrome on macOS')
		expect(home.text).toContain('3 sessions, 6 tabs')
		expect(home.text).toContain('Open: &lt;script&gt;alert(1)&lt;/script&gt; Trip')
		expect(home.text).toContain('me@example.com')
		expect(home.text).not.toContain('<script>alert')
	})

	test("a browser's sessions: the open one, the rest, the archived", async () => {
		const page = await me.go('GET', '/browsers/b-mac')
		expect(page.status).toBe(200)
		const open = page.text.indexOf('Open now')
		const trip = page.text.indexOf('&lt;script&gt;alert(1)&lt;/script&gt; Trip')
		const home = page.text.indexOf('>Home<')
		expect(open).toBeGreaterThan(0)
		expect(trip).toBeGreaterThan(open)
		expect(home).toBeGreaterThan(trip)
		expect(page.text).toContain('1 archived session')
		expect(page.text).toContain('push #2')
	})

	test("a session's tabs, by window and group, and its earlier versions", async () => {
		const page = await me.go('GET', '/browsers/b-mac/sessions/trip')
		expect(page.text).toContain('Booking')
		expect(page.text).toContain('href="https://flights.example"')
		expect(page.text).toContain('src="https://flights.example/f.ico"')
		// Not an https favicon, and not a web address to link
		expect(page.text).not.toContain('insecure.example/i.ico')
		expect(page.text).not.toContain('href="javascript:')
		expect(page.text).toContain('Sneaky')
		expect(page.text).toContain('Window 2')
		expect(page.text).toContain('Lisbon &amp; Porto')
		expect(page.text).toContain('Saved by hand')

		const earlier = await me.go('GET', '/browsers/b-mac/sessions/trip?checkpoint=c-trip-1')
		expect(earlier.text).toContain('An earlier version')
		expect(earlier.text).toContain('1 tab')
		expect(earlier.text).not.toContain('Booking')
	})

	test('every push, and any one as it was', async () => {
		const list = await me.go('GET', '/browsers/b-mac/pushes')
		expect(list.text).toContain('#2')
		expect(list.text).toContain('#1')
		const then = await me.go('GET', `/browsers/b-mac?push=${pushes[0]}`)
		expect(then.text).toContain('As it was at')
		expect(then.text).toContain('Home')
		expect(then.text).not.toContain('Old stuff')
		expect((await me.go('GET', '/browsers/b-mac?push=psh_nope')).status).toBe(404)
	})

	test('refuses form posts from another site', async () => {
		const forged = await me.go(
			'POST',
			'/browsers/b-mac/sign-out',
			{},
			{ 'sec-fetch-site': 'cross-site' },
		)
		expect(forged.status).toBe(403)
		const otherOrigin = await me.go('POST', '/sign-out', undefined, {
			origin: 'https://evil.example',
		})
		expect(otherOrigin.status).toBe(403)
		expect((await api('GET', '/api/auth')).status).toBe(200)
	})

	test('behind HTTPS (said by the trusted proxy), cookies are __Host- and Secure', async () => {
		const proxied = visitor({ 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' })
		const asked = await proxied.go('POST', '/sign-in', { email: 'me@example.com' })
		expect(asked.cookies[0]).toMatch(/^__Host-papaya_pending=.+; Secure$/)
	})

	test('signs a browser out, and signs you out', async () => {
		const signedOut = await me.go('POST', '/browsers/b-mac/sign-out', {})
		expect(signedOut.status).toBe(303)
		expect((await api('GET', '/api/auth')).status).toBe(401)
		expect((await me.go('GET', '/')).text).toContain('Signed out')

		const out = await me.go('POST', '/sign-out', {})
		expect(out.status).toBe(303)
		expect(me.jar.has('papaya_session')).toBe(false)
		const after = await me.go('GET', '/browsers/b-mac')
		expect(after.status).toBe(303)
		expect((await me.go('GET', '/')).text).toContain('Email me a code')
	})

	test('anything else is a page saying so', async () => {
		const missing = await me.go('GET', '/nothing/here')
		expect(missing.status).toBe(404)
		expect(missing.text).toContain('Not found')
	})
})
