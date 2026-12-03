/**
 * The dashboard over HTTP, as a browser uses it: the app (a stand-in build) loads at any of
 * its addresses, signs in through the API with a code from the test outbox, and reads what a
 * browser pushed, signed in by its cookie. The cookie reads, signs browsers and itself out,
 * and nothing else; nothing riding on it may come from another site.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import * as Server from '../src/server'
import { folderAssets } from '../src/web/assets-fs'
import { makeWeb } from '../src/web/web'
import { tabs } from './support'

const dir = mkdtempSync(path.join(os.tmpdir(), 'papaya-web-test-'))
const outbox = path.join(dir, 'outbox.jsonl')
const build = path.join(dir, 'dist-web')
let url = ''
let fiber: Fiber.Fiber<unknown, unknown>
let token = ''
const pushes: string[] = []

const lines = (): string[] => {
	try {
		return readFileSync(outbox, 'utf8').trim().split('\n')
	} catch {
		return []
	}
}
/** The next email after the `seen` first ones */
async function email(seen: number): Promise<{ code: string; text: string }> {
	for (let i = 0; i < 100 && lines().length <= seen; i++) await Bun.sleep(10)
	const message = JSON.parse(lines().at(-1)!) as { subject: string; text: string }
	return { code: /^(\S+) is your/.exec(message.subject)![1]!, text: message.text }
}

async function api(method: string, route: string, body?: unknown) {
	const response = await fetch(`${url}${route}`, {
		method,
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	})
	return { status: response.status, body: (await response.json()) as any }
}

/** A browser on the dashboard: keeps its cookies, and calls the API from the app's own pages */
function visitor(headers: Record<string, string> = {}) {
	const jar = new Map<string, string>()
	return {
		jar,
		async call(
			method: string,
			route: string,
			body?: unknown,
			extra: Record<string, string> = {},
		) {
			const response = await fetch(`${url}${route}`, {
				method,
				headers: {
					'sec-fetch-site': 'same-origin',
					...headers,
					cookie: [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '),
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...extra,
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			})
			for (const cookie of response.headers.getSetCookie()) {
				const pair = cookie.split(';')[0]!
				const name = pair.slice(0, pair.indexOf('='))
				if (/Max-Age=0/.test(cookie)) jar.delete(name)
				else jar.set(name, decodeURIComponent(pair.slice(pair.indexOf('=') + 1)))
			}
			return {
				status: response.status,
				body: (await response.json().catch(() => null)) as any,
				cookies: response.headers.getSetCookie(),
			}
		},
	}
}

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
			// Standing in for Caddy, so a test can say the browser used HTTPS
			trustedProxies: ['127.0.0.1'],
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
	const bin = path.join(import.meta.dir, '..', 'bin', 'papaya-sync')
	await Bun.spawn([bin, 'users', 'add', 'me@example.com'], { env }).exited

	// A browser signs in and pushes twice
	const seen = lines().length
	const asked = await api('POST', '/api/auth/code', {
		email: 'me@example.com',
		browser: { name: 'Chrome on macOS' },
	})
	token = (
		await api('POST', '/api/auth/verify', {
			pending: asked.body.pending,
			code: (await email(seen)).code,
			browser: { id: 'b-mac', name: 'Chrome on macOS' },
		})
	).body.token
	await api('POST', '/api/entries', {
		entries: {
			'c-home': tabs('https://news.example'),
			'c-trip': tabs('https://flights.example'),
		},
	})
	for (const sessions of [
		{ home: { name: 'Home', contentId: 'c-home', tabCount: 1 } },
		{
			home: { name: 'Home', contentId: 'c-home', tabCount: 1 },
			trip: { name: 'Trip', contentId: 'c-trip', tabCount: 1 },
		},
	]) {
		const { body } = await api('POST', '/api/pushes', {
			parent: pushes.at(-1) ?? null,
			name: 'Chrome on macOS',
			epoch: 'e1',
			revision: pushes.length + 1,
			schemaVersion: 4,
			openSessionId: 'trip',
			entries: Object.values(sessions).map((s) => s.contentId),
			index: { tables: { sessions }, values: { schemaVersion: 4 } },
		})
		pushes.push(body.id)
	}
})

afterAll(async () => {
	await Effect.runPromise(Fiber.interrupt(fiber))
	rmSync(dir, { recursive: true, force: true })
})

describe('the app', () => {
	test('loads for anyone, at every address of it, with a CSP of its own', async () => {
		for (const route of ['/', '/browsers/b-mac', '/browsers/b-mac/sessions/trip']) {
			const page = await fetch(`${url}${route}`)
			expect(page.status).toBe(200)
			expect(await page.text()).toContain('<div id="app">')
			expect(page.headers.get('content-security-policy')).toContain("script-src 'self'")
			expect(page.headers.get('cache-control')).toBe('no-store')
		}
	})

	test('its files, kept for good since their names change with them; nothing outside the build', async () => {
		const js = await fetch(`${url}/assets/web-abc.js`)
		expect(js.headers.get('content-type')).toContain('text/javascript')
		expect(js.headers.get('cache-control')).toContain('immutable')
		expect(await js.text()).toContain('the app')
		expect((await fetch(`${url}/assets/web-nope.js`)).status).toBe(404)
		expect((await fetch(`${url}/favicon.ico`)).status).toBe(404)
		for (const sneaky of [
			'/assets/..%2F..%2Fsecret.txt',
			'/assets/%2e%2e/%2e%2e/secret.txt',
			'/..%2Fsecret.txt',
		])
			expect(await (await fetch(`${url}${sneaky}`)).text()).not.toContain('not for the web')
	})

	test("without a build, the dashboard says it isn't built", async () => {
		const page = await makeWeb({})(new Request('http://papaya.test/browsers/b-mac'))
		expect(page.status).toBe(503)
		expect(await page.text()).toContain('pnpm --filter extension build:web')
	})
})

describe('the dashboard, through the API', () => {
	const you = visitor()

	test('signs in with an emailed code: a wrong one is refused, the right one sets the session', async () => {
		expect((await you.call('GET', '/api/auth')).status).toBe(401)
		const seen = lines().length
		const asked = await you.call('POST', '/api/web/code', { email: 'me@example.com' })
		expect(asked.status).toBe(200)
		expect(asked.cookies[0]).toMatch(/^papaya_pending=.+; Path=\/; HttpOnly; SameSite=Lax/)
		const { code, text } = await email(seen)
		expect(text).toContain(`Type it on ${new URL(url).host}`)

		const wrong = await you.call('POST', '/api/web/verify', {
			code: code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ',
		})
		expect(wrong.status).toBe(400)
		expect(wrong.body).toMatchObject({ _tag: 'CodeRejected', final: false })

		const right = await you.call('POST', '/api/web/verify', { code })
		expect(right.body).toEqual({ user: { email: 'me@example.com' } })
		expect([...you.jar.keys()]).toEqual(['papaya_session'])
		expect((await you.call('GET', '/api/auth')).body).toEqual({
			user: { email: 'me@example.com' },
			browser: null,
		})
	})

	test('reads what your browsers pushed', async () => {
		const browsers = (await you.call('GET', '/api/browsers')).body
		expect(browsers.map((b: any) => [b.id, b.current, b.head.id])).toEqual([
			['b-mac', false, pushes[1]],
		])
		const history = (await you.call('GET', '/api/browsers/b-mac/pushes?limit=1')).body
		expect(history.map((p: any) => p.id)).toEqual([pushes[1]])
		const first = (await you.call('GET', `/api/pushes/${pushes[0]}`)).body
		expect(Object.keys(first.index.tables.sessions)).toEqual(['home'])
		const read = await you.call('POST', '/api/entries/read', { ids: ['c-trip', 'c-nope'] })
		expect(read.body).toEqual({
			entries: { 'c-trip': tabs('https://flights.example') },
			missing: ['c-nope'],
		})
	})

	test("can't push, or sign a browser out as that browser", async () => {
		for (const [method, route, body] of [
			['POST', '/api/entries', { entries: {} }],
			['POST', '/api/entries/missing', { ids: [] }],
			['POST', '/api/pushes', {}],
			['DELETE', '/api/auth', undefined],
		] as const) {
			const refused = await you.call(method, route, body)
			expect(refused.status).toBe(403)
			expect(refused.body.message).toContain('the dashboard only looks')
		}
	})

	test('refuses anything riding on its cookie that another site sends', async () => {
		const forged = { 'sec-fetch-site': 'cross-site' }
		expect((await you.call('DELETE', '/api/browsers/b-mac', undefined, forged)).status).toBe(
			403,
		)
		expect((await you.call('POST', '/api/web/sign-out', undefined, forged)).status).toBe(403)
		const asked = await visitor().call(
			'POST',
			'/api/web/code',
			{ email: 'me@example.com' },
			forged,
		)
		expect(asked).toMatchObject({ status: 403, body: { _tag: 'Forbidden' } })
		// Reads are fine: a browser sends no cookie-bearing request another site can read back
		expect((await you.call('GET', '/api/browsers', undefined, forged)).status).toBe(200)
	})

	test('behind HTTPS (said by the trusted proxy), cookies are __Host- and Secure', async () => {
		const asked = await visitor({ 'x-forwarded-proto': 'https' }).call(
			'POST',
			'/api/web/code',
			{
				email: 'me@example.com',
			},
		)
		expect(asked.cookies[0]).toMatch(/^__Host-papaya_pending=.+; Secure$/)
	})

	test('signs one of your browsers out, then itself', async () => {
		expect((await you.call('DELETE', '/api/browsers/b-mac')).body).toEqual({ revoked: true })
		expect((await api('GET', '/api/auth')).status).toBe(401)

		const session = you.jar.get('papaya_session')!
		const out = await you.call('POST', '/api/web/sign-out')
		expect(out.status).toBe(200)
		expect(out.cookies[0]).toMatch(/^papaya_session=; .*Max-Age=0/)
		you.jar.set('papaya_session', session)
		expect((await you.call('GET', '/api/auth')).status).toBe(401)
	})
})
