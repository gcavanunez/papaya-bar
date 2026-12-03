/**
 * The dashboard app's files: packages/web's build (`pnpm run build:web`), the extension's
 * Sessions pages for the web. At home they're a folder; on Cloudflare they'd be the
 * Worker's static assets. Without them the dashboard says it isn't built, and how to build it.
 */
export interface WebFile {
	readonly body: Uint8Array | string
	readonly type: string
}

export interface WebAssets {
	/** The app's page, for every one of its addresses; undefined when there's no build */
	page(): Promise<string | undefined>
	/** A file of the build by its path (`/assets/web-1a2b.js`); undefined when there's none */
	file(path: string): Promise<WebFile | undefined>
}

const TYPES: Record<string, string> = {
	js: 'text/javascript; charset=utf-8',
	css: 'text/css; charset=utf-8',
	html: 'text/html; charset=utf-8',
	json: 'application/json',
	png: 'image/png',
	svg: 'image/svg+xml',
	ico: 'image/x-icon',
	webp: 'image/webp',
	woff2: 'font/woff2',
	woff: 'font/woff',
}

export const typeOf = (path: string) =>
	TYPES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

/** The app's page in the build */
export const PAGE = 'index.html'
