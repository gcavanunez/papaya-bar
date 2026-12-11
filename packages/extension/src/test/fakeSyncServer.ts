/**
 * papaya-sync in memory, answering the requests Papaya makes as the real one does (the
 * contract in packages/protocol): enough to test pushing without a server. The real server's
 * own tests cover it; this follows its answers, not its storage. Papaya's client checks every
 * answer against the contract, so these must match it.
 */
import type { BrowserInfo, PushInfo, PushRequest } from '@papaya/protocol/promise'

export const SERVER = 'https://sync.test'

interface Browser {
	id: string
	name: string
	head: string | null
	signedOut: boolean
}

export function fakeSyncServer() {
	const entries = new Map<string, unknown>()
	const pushes = new Map<string, PushInfo & { index: PushRequest['index'] }>()
	const browsers = new Map<string, Browser>()
	const tokens = new Map<string, string>()
	const requests: string[] = []
	let offline = false
	let seq = 0
	/** Ids to pretend weren't stored when a commit comes, once */
	let forget: string[] = []
	/** Take the next push, then drop the connection before its answer, once */
	let loseReply = false

	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' },
		})
	const error = (status: number, tag: string, message: string, extra = {}) =>
		json({ _tag: tag, message, ...extra }, status)

	const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
		if (offline) throw new TypeError('Failed to fetch')
		const request = new Request(input, init)
		const url = new URL(request.url)
		const method = request.method
		requests.push(`${method} ${url.pathname}`)
		const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
		const browserId = token ? tokens.get(token) : undefined
		const browser = browserId ? browsers.get(browserId) : undefined
		if (!browser || browser.signedOut) return error(401, 'Unauthorized', 'Sign in first')
		const text = await request.text()
		const body = text ? JSON.parse(text) : undefined

		if (method === 'GET' && url.pathname === '/api/browsers') {
			return json(
				[...browsers.values()].map(
					(b): BrowserInfo => ({
						id: b.id,
						name: b.name,
						current: b.id === browser.id,
						signedIn: '',
						lastSeen: '',
						signedOut: b.signedOut ? 'yes' : null,
						head: b.head ? pushes.get(b.head)! : null,
					}),
				),
			)
		}
		if (method === 'GET' && url.pathname === '/api/auth')
			return json({
				user: { email: 'me@example.com' },
				browser: { id: browser.id, name: browser.name },
			})
		if (method === 'DELETE' && url.pathname === '/api/auth') {
			browser.signedOut = true
			return json({ signedOut: true })
		}
		if (method === 'POST' && url.pathname === '/api/entries/missing')
			return json({ missing: (body.ids as string[]).filter((id) => !entries.has(id)) })
		if (method === 'POST' && url.pathname === '/api/entries') {
			for (const [id, content] of Object.entries(body.entries as Record<string, unknown>))
				if (!entries.has(id)) entries.set(id, content)
			return json({ stored: Object.keys(body.entries).length, kept: 0 })
		}
		if (method === 'POST' && url.pathname === '/api/pushes') {
			const push = body as PushRequest
			if ((push.parent ?? null) !== browser.head)
				return error(409, 'StalePush', 'pushed from somewhere else since', {
					head: browser.head,
				})
			for (const id of forget) entries.delete(id)
			forget = []
			const missing = push.entries.filter((id) => !entries.has(id))
			if (missing.length)
				return error(409, 'MissingEntries', `${missing.length} saved tabs missing`, {
					missing,
				})
			const sessions = Object.values(push.index.tables.sessions ?? {}) as {
				tabCount?: number
			}[]
			const info: PushInfo = {
				id: `psh_${++seq}`,
				browserId: browser.id,
				seq,
				parent: push.parent,
				at: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
				name: push.name,
				epoch: push.epoch,
				revision: push.revision,
				schemaVersion: push.schemaVersion,
				openSessionId: push.openSessionId,
				sessions: sessions.length,
				tabs: sessions.reduce((n, s) => n + (s.tabCount ?? 0), 0),
				bytes: JSON.stringify(push.index).length,
			}
			pushes.set(info.id, { ...info, index: structuredClone(push.index) })
			browser.head = info.id
			browser.name = push.name
			if (loseReply) {
				loseReply = false
				throw new TypeError('Failed to fetch')
			}
			return json(info, 201)
		}
		return error(404, 'NotFound', `Nothing at ${url.pathname}`)
	}) as typeof fetch

	return {
		fetchImpl,
		entries,
		pushes,
		browsers,
		requests,
		/** A browser signed in, with its token */
		signIn(browserId: string, name = 'Chrome on macOS') {
			const token = `pb_${browserId}`
			tokens.set(token, browserId)
			const existing = browsers.get(browserId)
			browsers.set(browserId, {
				id: browserId,
				name,
				head: existing?.head ?? null,
				signedOut: false,
			})
			return token
		},
		setOffline: (value: boolean) => void (offline = value),
		/** Lose these saved tabs just before the next commit, as if never uploaded */
		forgetBeforeCommit: (ids: string[]) => void (forget = ids),
		/** Take the next push, then lose its answer, as when the laptop sleeps mid-push */
		loseNextReply: () => void (loseReply = true),
		/** Another copy of a browser pushes as it: the same library, on top of its latest push */
		pushElsewhere(browserId: string) {
			const browser = browsers.get(browserId)!
			const last = pushes.get(browser.head!) ?? ({} as PushInfo)
			const id = `psh_${++seq}`
			pushes.set(id, {
				...last,
				id,
				parent: browser.head,
				revision: (last.revision ?? 0) + 1,
				index: { tables: {}, values: {} },
			} as never)
			browser.head = id
		},
		signOut: (browserId: string) => void (browsers.get(browserId)!.signedOut = true),
		latest: (browserId: string) => {
			const head = browsers.get(browserId)?.head
			return head ? pushes.get(head) : undefined
		},
	}
}

export type FakeSyncServer = ReturnType<typeof fakeSyncServer>
