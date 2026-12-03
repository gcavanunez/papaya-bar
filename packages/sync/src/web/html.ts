/**
 * HTML for the dashboard, written on the server, every value escaped unless it is HTML made
 * here (`html`…`` values are kept as they are). The one script, LOCAL_TIME, only shows times
 * in your own time zone; the page's CSP allows it by its hash and nothing else.
 */
import { createHash } from 'node:crypto'

const RAW = Symbol('html')

export interface Html {
	readonly [RAW]: string
}

const raw = (text: string): Html => ({ [RAW]: text })

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
}

function render(value: unknown): string {
	if (value === null || value === undefined || value === false) return ''
	if (Array.isArray(value)) return value.map(render).join('')
	if (typeof value === 'object' && RAW in value) return (value as Html)[RAW]
	return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]!)
}

/** A piece of HTML; what's interpolated is escaped, unless it's a piece made here too */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
	let out = strings[0]!
	values.forEach((value, i) => (out += render(value) + strings[i + 1]))
	return raw(out)
}

export const toString = (piece: Html) => piece[RAW]

/** A link only for web addresses: a saved tab could hold javascript: or chrome: */
export const linkable = (url: string) => /^https?:\/\//i.test(url)

/** A favicon only from https or a data image, so nothing else loads from the page */
export const showableIcon = (url: string) => /^(https:\/\/|data:image\/)/i.test(url)

const MINUTE = 60_000

/** "just now", "5 min ago", "3 h ago", "4 days ago", then the date */
export function ago(at: number, now = Date.now()): string {
	const minutes = Math.round((now - at) / MINUTE)
	if (minutes < 1) return 'just now'
	if (minutes < 60) return `${minutes} min ago`
	if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`
	if (minutes < 30 * 24 * 60) return `${Math.round(minutes / 1440)} days ago`
	return when(at)
}

const formatter = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
})

/** "Dec 2, 2026, 9:14 AM", in the service's time zone */
export const when = (at: number) => formatter.format(at)

/** A time as "2 h ago", with the date and time on hover */
export const time = (at: number) =>
	html`<time datetime="${new Date(at).toISOString()}" title="${when(at)}">${ago(at)}</time>`

/** A date and time, shown as such ("Dec 2, 2026, 9:14 AM") */
export const dateTime = (at: number) =>
	html`<time class="abs" datetime="${new Date(at).toISOString()}">${when(at)}</time>`

/**
 * Times are written in the service's time zone; this shows them in yours. Without it (or
 * with scripts off) the service's stay, and "2 h ago" is right either way.
 */
const LOCAL_TIME = `const f=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});for(const t of document.querySelectorAll('time[datetime]')){const s=f.format(new Date(t.dateTime));if(t.classList.contains('abs'))t.textContent=s;else t.title=s}`

/** For the page's Content-Security-Policy: the one script it may run */
export const SCRIPT_HASH = `'sha256-${createHash('sha256').update(LOCAL_TIME).digest('base64')}'`

export const plural = (n: number, one: string, many = `${one}s`) =>
	`${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** Chrome's tab group colors */
export const GROUP_COLORS: Record<string, string> = {
	grey: '#94a3b8',
	blue: '#3b82f6',
	red: '#ef4444',
	yellow: '#eab308',
	green: '#22c55e',
	pink: '#ec4899',
	purple: '#a855f7',
	cyan: '#06b6d4',
	orange: '#f97316',
}

export const dot = (color: string) =>
	html`<span class="dot" style="background:${GROUP_COLORS[color] ?? GROUP_COLORS.grey}"></span>`

const STYLE = `
:root { color-scheme: light dark; --bg: #fafafa; --fg: #0f172a; --muted: #64748b; --card: #fff;
  --line: #e2e8f0; --soft: #f1f5f9; --accent: #0f172a; --accent-fg: #fff; --warn: #b45309; --ok: #15803d; }
@media (prefers-color-scheme: dark) { :root { --bg: #000; --fg: #ededed; --muted: #a1a1a1; --card: #0a0a0a;
  --line: #262626; --soft: #171717; --accent: #ededed; --accent-fg: #0a0a0a; --warn: #fbbf24; --ok: #4ade80; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 -apple-system, "Segoe UI", Inter, Helvetica, Arial, sans-serif; }
a { color: inherit; text-decoration: none; }
a:hover { text-decoration: underline; }
header.top { border-bottom: 1px solid var(--line); background: var(--card); }
header.top .bar, main { max-width: 760px; margin: 0 auto; padding: 0 20px; }
header.top .bar { height: 56px; display: flex; align-items: center; gap: 12px; }
.brand { font-weight: 600; display: flex; align-items: center; gap: 8px; }
.brand .mark { width: 22px; height: 22px; border-radius: 6px; background: linear-gradient(135deg, #fb923c, #f43f5e); }
.brand small { color: var(--muted); font-weight: 400; }
.spacer { flex: 1; }
.who { color: var(--muted); font-size: 13px; }
main { padding-top: 28px; padding-bottom: 64px; }
h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: -0.01em; }
h2 { font-size: 13px; font-weight: 600; margin: 28px 0 8px; }
p { margin: 0; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.crumbs { font-size: 13px; color: var(--muted); margin-bottom: 10px; }
.crumbs a { color: var(--muted); }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.rows > * + * { border-top: 1px solid var(--line); }
.row { display: flex; align-items: center; gap: 12px; padding: 12px 16px; }
a.row:hover { background: var(--soft); text-decoration: none; }
.row .main { flex: 1; min-width: 0; }
.row .title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .sub { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.badge { display: inline-block; font-size: 11px; font-weight: 500; padding: 1px 8px; border-radius: 999px; background: var(--soft); color: var(--muted); margin-left: 6px; vertical-align: 1px; }
.badge.ok { color: var(--ok); }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
.notice { border: 1px solid var(--line); background: var(--soft); border-radius: 8px; padding: 10px 14px; margin: 16px 0; font-size: 13px; }
.notice.error { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
@media (prefers-color-scheme: dark) { .notice.error { color: #f87171; border-color: #7f1d1d; background: #1f0a0a; } }
form.stack { display: grid; gap: 12px; padding: 20px; }
label { font-size: 13px; font-weight: 500; }
input[type=email], input[type=text] { width: 100%; height: 38px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); font: inherit; }
input.code { height: 46px; text-align: center; font: 600 20px ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.3em; text-transform: uppercase; }
button { height: 34px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--fg); font: inherit; font-weight: 500; cursor: pointer; }
button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); height: 40px; }
button.link { border: 0; background: none; height: auto; padding: 0; color: var(--muted); font-weight: 400; font-size: 13px; }
h1.with-dot { display: flex; align-items: center; gap: 10px; }
button.danger { color: #dc2626; }
.narrow { max-width: 380px; margin: 40px auto 0; }
.head { display: flex; align-items: flex-start; gap: 16px; }
.head .main { flex: 1; min-width: 0; }
.tab { display: flex; align-items: center; gap: 10px; padding: 7px 16px; }
.tab img, .tab .noicon { width: 16px; height: 16px; flex: none; border-radius: 3px; }
.tab .noicon { background: var(--soft); }
.tab .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab .host { color: var(--muted); font-size: 12px; flex: none; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.group { padding: 8px 16px 2px; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.window { padding: 10px 16px 4px; font-size: 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
details > summary { cursor: pointer; list-style: none; }
details > summary::-webkit-details-marker { display: none; }
.pager { margin-top: 12px; display: flex; justify-content: flex-end; font-size: 13px; }
footer { margin-top: 40px; color: var(--muted); font-size: 12px; text-align: center; }
`

export interface Page {
	title: string
	body: Html
	/** The person signed in, for the top bar */
	email?: string | undefined
	version: string
}

export function layout(page: Page): string {
	return toString(
		html`<!doctype html>
			<html lang="en">
				<head>
					<meta charset="utf-8" />
					<meta name="viewport" content="width=device-width, initial-scale=1" />
					<meta name="robots" content="noindex" />
					<title>${page.title} · Papaya sync</title>
					<style>
						${raw(STYLE)}
					</style>
				</head>
				<body>
					<header class="top">
						<div class="bar">
							<a class="brand" href="/"
								><span class="mark"></span>Papaya <small>sync</small></a
							>
							<span class="spacer"></span>
							${page.email
								? html`<span class="who">${page.email}</span>
										<form method="post" action="/sign-out">
											<button class="link" type="submit">Sign out</button>
										</form>`
								: ''}
						</div>
					</header>
					<main>
						${page.body}
						<footer>papaya-sync ${page.version}</footer>
					</main>
					${
						// One string, so formatting the template can't change the script its hash allows
						raw(`<script>${LOCAL_TIME}</script>`)
					}
				</body>
			</html>`,
	)
}
