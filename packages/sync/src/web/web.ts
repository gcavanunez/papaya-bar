import { PAGE, type WebAssets } from './assets'

/**
 * The dashboard, at the service's own address: the app (the extension's Sessions pages,
 * built for the web), for every address outside /api. The app holds nothing until you sign
 * in, so it loads for anyone and shows its sign-in screen; everything it shows comes
 * through the API, signed in by the dashboard's cookie.
 */

/** The app's own scripts and styles, favicons from anywhere, and the API */
const APP_HEADERS = {
	'content-type': 'text/html; charset=utf-8',
	'cache-control': 'no-store',
	'content-security-policy':
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
	'referrer-policy': 'no-referrer',
	'x-content-type-options': 'nosniff',
}

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>Papaya sync</title>
<body style="font:15px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#17191c">
<h1 style="font-size:1.25rem">The dashboard isn't built</h1>
<p>papaya-sync is running, and its API answers at <code>/api</code>. To see your browsers here, build the dashboard in the checkout:</p>
<pre style="background:#f3f4f6;padding:.75rem;border-radius:.5rem">pnpm --filter extension build:web</pre>
<p>No restart needed.</p>`

const text = (body: string, status: number, type = 'text/plain; charset=utf-8') =>
	new Response(body, {
		status,
		headers: {
			'content-type': type,
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
		},
	})

export function makeWeb(options: { readonly assets?: WebAssets | undefined } = {}) {
	const assets = options.assets
	return async (request: Request): Promise<Response> => {
		if (request.method !== 'GET' && request.method !== 'HEAD') return text('Not allowed', 405)
		const path = new URL(request.url).pathname
		const built = path.startsWith('/assets/')
		// A file of the build: its scripts and styles (named by their content), a favicon
		if (built || /^\/[^/]+\.[a-z0-9]+$/i.test(path)) {
			const file = await assets?.file(path)
			if (file)
				return new Response(file.body, {
					headers: {
						'content-type': file.type,
						'x-content-type-options': 'nosniff',
						'cache-control': built
							? 'public, max-age=31536000, immutable'
							: 'public, max-age=3600',
					},
				})
			if (built || !path.endsWith(`/${PAGE}`)) return text('Not found', 404)
		}
		// Any other address is one of the app's: it routes in the page
		const page = await assets?.page()
		return page
			? new Response(page, { headers: APP_HEADERS })
			: text(NOT_BUILT, 503, 'text/html; charset=utf-8')
	}
}
