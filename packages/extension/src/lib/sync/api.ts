/**
 * papaya-sync's API (packages/sync), as Papaya calls it: from a page to sign in and list your
 * browsers, and from the background worker to push. Requests carry the browser's own token
 * (pb_…) once it has one.
 */

/** Where papaya-sync runs at home, for your tailnet */
export const DEFAULT_SERVER = 'https://papaya.nucliuz.com'

export interface PushInfo {
	id: string
	browserId: string
	seq: number
	parent: string | null
	/** When the server took it */
	at: string
	/** The browser's name when it pushed */
	name: string
	epoch: string
	revision: number
	schemaVersion: number
	openSessionId: string
	sessions: number
	tabs: number
	bytes: number
}

export interface BrowserInfo {
	id: string
	name: string
	/** The browser asking */
	current: boolean
	signedIn: string
	lastSeen: string
	/** When it was signed out; it pushes no more until it signs in again */
	signedOut: string | null
	head: PushInfo | null
}

export interface PushRequest {
	parent: string | null
	name: string
	epoch: string
	revision: number
	schemaVersion: number
	openSessionId: string
	entries: string[]
	index: { tables: Record<string, unknown>; values: Record<string, unknown> }
}

/**
 * What papaya-sync answered instead, or `Offline` when it couldn't be reached. `tag` is the
 * server's error (StalePush, MissingEntries, Unauthorized, CodeRejected…); the message is
 * written for the person.
 */
export class SyncApiError extends Error {
	constructor(
		readonly status: number,
		readonly tag: string,
		message: string,
		readonly body: Record<string, unknown> = {},
	) {
		super(message)
		this.name = 'SyncApiError'
	}
}

/**
 * The server's address as typed, made whole: `papaya.nucliuz.com` is https, a bare
 * localhost or 127.0.0.1 is http; anything after the host is dropped.
 */
export function normalizeServer(input: string): string {
	const text = input.trim()
	if (!text) throw new Error('Enter the address of your papaya-sync')
	const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)
	const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`
	let url: URL
	try {
		url = new URL(withScheme)
	} catch {
		throw new Error(`“${text}” isn't a web address`)
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:')
		throw new Error(`“${text}” isn't a web address`)
	return url.origin
}

export type Fetch = typeof fetch

export function syncApi(server: string, token = '', fetchImpl: Fetch = fetch) {
	const host = (() => {
		try {
			return new URL(server).host
		} catch {
			return server
		}
	})()

	async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
		let response: Response
		try {
			response = await fetchImpl(`${server}${path}`, {
				method,
				headers: {
					...(body === undefined ? {} : { 'content-type': 'application/json' }),
					...(token ? { authorization: `Bearer ${token}` } : {}),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(60_000),
			})
		} catch (error) {
			const reason = error instanceof Error && error.name === 'TimeoutError' ? ' in time' : ''
			throw new SyncApiError(0, 'Offline', `Couldn't reach ${host}${reason}`)
		}
		const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
		if (!response.ok) {
			const tag = typeof data?.error === 'string' ? data.error : `Http${response.status}`
			const message =
				typeof data?.message === 'string'
					? data.message
					: response.status === 403
						? `${host} only answers devices on your tailnet`
						: `${host} answered ${response.status}`
			throw new SyncApiError(response.status, tag, message, data ?? {})
		}
		return data as T
	}

	return {
		server,
		info: () => call<{ service: string; version: string }>('GET', '/api/info'),
		requestCode: (email: string, browserName: string) =>
			call<{ pending: string; expires: string }>('POST', '/api/auth/code', {
				email,
				browser: { name: browserName },
			}),
		verify: (pending: string, code: string, browser: { id: string; name: string }) =>
			call<{
				token: string
				user: { email: string }
				browser: { id: string; name: string }
			}>('POST', '/api/auth/verify', { pending, code, browser }),
		me: () =>
			call<{ user: { email: string }; browser: { id: string; name: string } | null }>(
				'GET',
				'/api/auth',
			),
		signOut: () => call<{ signedOut: boolean }>('DELETE', '/api/auth'),
		browsers: () => call<BrowserInfo[]>('GET', '/api/browsers'),
		revoke: (browserId: string) =>
			call<{ revoked: boolean }>('DELETE', `/api/browsers/${encodeURIComponent(browserId)}`),
		history: (browserId: string) =>
			call<PushInfo[]>('GET', `/api/browsers/${encodeURIComponent(browserId)}/pushes`),
		read: (pushId: string) =>
			call<{ push: PushInfo; index: PushRequest['index'] }>(
				'GET',
				`/api/pushes/${encodeURIComponent(pushId)}`,
			),
		missing: (ids: string[]) =>
			call<{ missing: string[] }>('POST', '/api/entries/missing', { ids }),
		upload: (entries: Record<string, unknown>) =>
			call<{ stored: number; kept: number }>('POST', '/api/entries', { entries }),
		readEntries: (ids: string[]) =>
			call<{ entries: Record<string, unknown>; missing: string[] }>(
				'POST',
				'/api/entries/read',
				{ ids },
			),
		commit: (push: PushRequest) => call<PushInfo>('POST', '/api/pushes', push),
	}
}

export type SyncApi = ReturnType<typeof syncApi>
