/**
 * The dashboard's cookies, and the one rule they need: a browser sends a site's cookies
 * along with requests other sites make, so anything but a read must come from this site.
 */
export type CookieKind = 'session' | 'pending'

/** `__Host-` and Secure behind HTTPS (said by a trusted proxy); plain over the tailnet address */
export const cookieName = (kind: CookieKind, secure: boolean) =>
	secure ? `__Host-papaya_${kind}` : `papaya_${kind}`

export function readCookies(header: string | null): Record<string, string> {
	const cookies: Record<string, string> = {}
	for (const part of (header ?? '').split(';')) {
		const at = part.indexOf('=')
		if (at > 0)
			cookies[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim())
	}
	return cookies
}

/** A cookie of either name, as a browser sends it */
export const readCookie = (request: Request, kind: CookieKind) => {
	const cookies = readCookies(request.headers.get('cookie'))
	return cookies[cookieName(kind, true)] ?? cookies[cookieName(kind, false)]
}

/** The origin a browser used, as far as this service can tell */
export const originOf = (request: Request, secure: boolean) =>
	`${secure ? 'https' : 'http'}://${request.headers.get('host') ?? new URL(request.url).host}`

/** Anything but a read that the browser says came from another site (or, without that, origin) */
export function crossSite(request: Request, origin: string) {
	if (request.method === 'GET' || request.method === 'HEAD') return false
	const site = request.headers.get('sec-fetch-site')
	if (site) return site !== 'same-origin' && site !== 'none'
	const from = request.headers.get('origin')
	return from !== null && from !== origin
}
