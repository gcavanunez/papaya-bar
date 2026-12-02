/**
 * The dashboard's pages: signing in, your browsers, what one pushed, a session's tabs and
 * its history, and a browser's pushes. They read pushes as the library stores sessions
 * (sessions and checkpoints tables, saved tabs by id), and change nothing in them.
 */
import type { Index, Row } from '../delta'
import type { BrowserInfo, PushInfo } from '../pushes'
import { ago, dateTime, dot, html, linkable, plural, showableIcon, time, type Html } from './html'

const HOME_ID = 'home'

const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export interface SessionView {
	id: string
	name: string
	description: string
	color: string
	home: boolean
	archived: boolean
	tabCount: number
	updatedAt: number
	lastOpenedAt: number
	contentId: string
}

export function sessionsOf(index: Index): SessionView[] {
	return Object.entries(index.tables.sessions ?? {}).map(([id, row]: [string, Row]) => ({
		id,
		name: str(row.name) || (id === HOME_ID ? 'Home' : 'Untitled'),
		description: str(row.description),
		color: str(row.color) || 'grey',
		home: str(row.kind) === 'home' || id === HOME_ID,
		archived: num(row.archivedAt) > 0,
		tabCount: num(row.tabCount),
		updatedAt: num(row.updatedAt),
		lastOpenedAt: num(row.lastOpenedAt),
		contentId: str(row.contentId),
	}))
}

export interface CheckpointView {
	id: string
	createdAt: number
	reason: string
	tabCount: number
}

export function checkpointsOf(index: Index, sessionId: string): CheckpointView[] {
	return Object.entries(index.tables.checkpoints ?? {})
		.filter(([, row]) => str(row.sessionId) === sessionId)
		.map(([id, row]) => ({
			id,
			createdAt: num(row.createdAt),
			reason: str(row.reason),
			tabCount: num(row.tabCount),
		}))
		.sort((a, b) => b.createdAt - a.createdAt)
}

const REASONS: Record<string, string> = {
	autosave: 'Saved as it changed',
	manual: 'Saved by hand',
	switch: 'Before a switch',
	close: 'When it was closed',
	restore: 'Before going back to an earlier one',
	edit: 'Before an edit',
	park: 'Parked',
	migrated: 'Moved in from the old sessions',
	moved: 'Before tabs moved out',
	'keep-open': 'Before keeping what was open',
	upgrade: 'Before an upgrade',
	import: 'Before an import',
}

/** The session a push had open: '' is Home */
export const openSessionOf = (push: PushInfo) => push.openSessionId || HOME_ID

const pushLine = (push: PushInfo) =>
	html`Pushed ${time(Date.parse(push.at))} · ${plural(push.sessions, 'session')},
	${plural(push.tabs, 'tab')}`

const hostOf = (url: string) => {
	try {
		return new URL(url).hostname.replace(/^www\./, '')
	} catch {
		return url.split(':')[0] ?? ''
	}
}

const pushQuery = (push: PushInfo, latest: boolean) =>
	latest ? '' : `?push=${encodeURIComponent(push.id)}`

// ==================== Signing in ====================

export function signInPage(options: { error?: string; host: string }) {
	return html`<div class="narrow">
		<h1>Sign in</h1>
		<p class="muted">
			See what each of your browsers pushed: their sessions, their tabs, and how they were
			before.
		</p>
		${options.error ? html`<div class="notice error" role="alert">${options.error}</div>` : ''}
		<div class="card" style="margin-top:20px">
			<form class="stack" method="post" action="/sign-in">
				<label for="email">Email</label>
				<input
					id="email"
					name="email"
					type="email"
					autocomplete="email"
					required
					autofocus
				/>
				<button class="primary" type="submit">Email me a code</button>
			</form>
		</div>
		<p class="muted small" style="margin-top:14px">
			To push from a browser, sign in on Papaya's Account page with this address,
			${options.host}.
		</p>
	</div>`
}

export function codePage(options: { email?: string; error?: string }) {
	return html`<div class="narrow">
		<h1>Check your email</h1>
		<p class="muted">
			${options.email
				? html`If <strong>${options.email}</strong> can sign in here, a code is on its way.`
				: 'A code is on its way, if your address can sign in here.'}
			It works for 15 minutes.
		</p>
		${options.error ? html`<div class="notice error" role="alert">${options.error}</div>` : ''}
		<div class="card" style="margin-top:20px">
			<form class="stack" method="post" action="/verify">
				<label for="code">Code</label>
				<input
					id="code"
					class="code"
					name="code"
					type="text"
					autocomplete="one-time-code"
					maxlength="9"
					spellcheck="false"
					required
					autofocus
				/>
				<button class="primary" type="submit">Sign in</button>
			</form>
		</div>
		<p style="margin-top:14px" class="small">
			<a class="muted" href="/?again">Use another email, or send a new code</a>
		</p>
	</div>`
}

// ==================== Your browsers ====================

export function browsersPage(
	browsers: ReadonlyArray<BrowserInfo & { openName?: string }>,
	host: string,
) {
	if (!browsers.length)
		return html`<h1>Your browsers</h1>
			<div class="notice">
				No browser has pushed yet. In Papaya, open Account and sign in with this address,
				${host}; the browser pushes from then on.
			</div>`
	return html`<h1>Your browsers</h1>
		<p class="muted">Each pushes its own sessions. Pick one to see what it has.</p>
		<h2>${plural(browsers.length, 'browser')}</h2>
		<div class="card rows">
			${browsers.map(
				(browser) =>
					html`<a class="row" href="/browsers/${encodeURIComponent(browser.id)}">
						<div class="main">
							<div class="title">
								${browser.name}${browser.signedOut
									? html`<span class="badge">Signed out</span>`
									: ''}
							</div>
							<div class="sub">
								${browser.head
									? pushLine(browser.head)
									: 'Never pushed'}${browser.openName
									? html` · Open: ${browser.openName}`
									: ''}
							</div>
						</div>
						<span class="muted">›</span>
					</a>`,
			)}
		</div>`
}

// ==================== One browser ====================

function sessionRow(browserId: string, session: SessionView, query: string) {
	const when = session.lastOpenedAt || session.updatedAt
	return html`<a
		class="row"
		href="/browsers/${encodeURIComponent(browserId)}/sessions/${encodeURIComponent(
			session.id,
		)}${query}"
	>
		${dot(session.color)}
		<div class="main">
			<div class="title">${session.name}</div>
			<div class="sub">
				${plural(session.tabCount, 'tab')}${when
					? html` · ${session.lastOpenedAt ? 'opened' : 'saved'} ${time(when)}`
					: ''}${session.description ? html` · ${session.description}` : ''}
			</div>
		</div>
	</a>`
}

export function browserPage(options: {
	browser: BrowserInfo
	push: PushInfo
	latest: boolean
	index: Index
}) {
	const { browser, push, latest, index } = options
	const query = pushQuery(push, latest)
	const sessions = sessionsOf(index)
	const openId = openSessionOf(push)
	const open = sessions.find((s) => s.id === openId)
	const recent = (s: SessionView) => s.lastOpenedAt || s.updatedAt
	const rest = sessions
		.filter((s) => s.id !== openId && !s.archived)
		.sort((a, b) => recent(b) - recent(a))
	const archived = sessions
		.filter((s) => s.id !== openId && s.archived)
		.sort((a, b) => recent(b) - recent(a))
	const id = encodeURIComponent(browser.id)
	return html`<div class="crumbs"><a href="/">Your browsers</a> / ${browser.name}</div>
		<div class="head">
			<div class="main">
				<h1>
					${browser.name}${browser.signedOut
						? html`<span class="badge">Signed out</span>`
						: ''}
				</h1>
				<p class="muted">
					${pushLine(push)} ·
					<a href="/browsers/${id}/pushes"
						>push #${push.seq}${latest ? '' : ` of ${browser.head?.seq ?? push.seq}`}</a
					>
				</p>
			</div>
			${browser.signedOut
				? ''
				: html`<form method="post" action="/browsers/${id}/sign-out">
						<button class="danger" type="submit">Sign it out</button>
					</form>`}
		</div>
		${latest
			? ''
			: html`<div class="notice">
					As it was at ${dateTime(Date.parse(push.at))}.
					<a href="/browsers/${id}"><strong>See it now</strong></a>
				</div>`}
		${open
			? html`<h2>Open ${latest ? 'now' : 'then'}</h2>
					<div class="card rows">${sessionRow(browser.id, open, query)}</div>`
			: ''}
		<h2>${plural(rest.length, 'session')}</h2>
		${rest.length
			? html`<div class="card rows">
					${rest.map((s) => sessionRow(browser.id, s, query))}
				</div>`
			: html`<p class="muted">None.</p>`}
		${archived.length
			? html`<details>
					<summary><h2>${plural(archived.length, 'archived session')} ›</h2></summary>
					<div class="card rows">
						${archived.map((s) => sessionRow(browser.id, s, query))}
					</div>
				</details>`
			: ''}`
}

// ==================== A session ====================

export interface SavedTab {
	url?: string
	title?: string
	favIconUrl?: string
	windowId?: number
	groupId?: number
}
export interface SavedGroup {
	id?: number
	title?: string
	color?: string
	collapsed?: boolean
}
export interface SessionContent {
	tabs?: SavedTab[]
	groups?: SavedGroup[]
	windows?: { id?: number }[]
}

function tabRow(tab: SavedTab) {
	const url = str(tab.url)
	const title = str(tab.title) || url || 'New tab'
	const icon = str(tab.favIconUrl)
	const image = showableIcon(icon)
		? html`<img src="${icon}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
		: html`<span class="noicon"></span>`
	const label = linkable(url)
		? html`<a
				class="title"
				href="${url}"
				rel="noreferrer noopener"
				target="_blank"
				title="${url}"
				>${title}</a
			>`
		: html`<span class="title" title="${url}">${title}</span>`
	return html`<div class="tab">${image}${label}<span class="host">${hostOf(url)}</span></div>`
}

/** Tabs by window, then by group, in their order */
function tabsOf(content: SessionContent) {
	const tabs = content.tabs ?? []
	const groups = new Map((content.groups ?? []).map((g) => [num(g.id), g]))
	const windowIds = [...new Set(tabs.map((t) => num(t.windowId)))]
	return windowIds.map((windowId, w) => {
		const inWindow = tabs.filter((t) => num(t.windowId) === windowId)
		const parts: Html[] = []
		let i = 0
		while (i < inWindow.length) {
			const groupId = num(inWindow[i]!.groupId)
			const group = groupId >= 0 ? groups.get(groupId) : undefined
			if (!group) {
				parts.push(tabRow(inWindow[i]!))
				i++
				continue
			}
			const run: SavedTab[] = []
			while (i < inWindow.length && num(inWindow[i]!.groupId) === groupId)
				run.push(inWindow[i++]!)
			parts.push(
				html`<div class="group">
						${dot(str(group.color) || 'grey')}${str(group.title) || 'Untitled group'}
						<span class="muted" style="font-weight:400"
							>${plural(run.length, 'tab')}</span
						>
					</div>
					${run.map(tabRow)}`,
			)
		}
		return html`${windowIds.length > 1
			? html`<div class="window">Window ${w + 1}</div>`
			: ''}${parts}`
	})
}

export function sessionPage(options: {
	browser: BrowserInfo
	push: PushInfo
	latest: boolean
	session: SessionView
	checkpoints: CheckpointView[]
	/** Showing an earlier version: this checkpoint */
	checkpoint?: CheckpointView | undefined
	content: SessionContent | undefined
}) {
	const { browser, push, latest, session, checkpoints, checkpoint, content } = options
	const id = encodeURIComponent(browser.id)
	const base = `/browsers/${id}/sessions/${encodeURIComponent(session.id)}`
	const query = pushQuery(push, latest)
	const join = (q: string, more: string) => (q ? `${q}&${more}` : `?${more}`)
	const tabs = content?.tabs ?? []
	const windows = new Set(tabs.map((t) => num(t.windowId))).size
	return html`<div class="crumbs">
			<a href="/">Your browsers</a> / <a href="/browsers/${id}${query}">${browser.name}</a> /
			${session.name}
		</div>
		<h1 class="with-dot">${dot(session.color)}${session.name}</h1>
		<p class="muted">
			${plural(tabs.length, 'tab')}${windows > 1
				? ` in ${windows} windows`
				: ''}${session.updatedAt && !checkpoint
				? html` · saved ${time(session.updatedAt)}`
				: ''}${latest ? '' : html` · as pushed ${ago(Date.parse(push.at))}`}
		</p>
		${session.description ? html`<p style="margin-top:8px">${session.description}</p>` : ''}
		${checkpoint
			? html`<div class="notice">
					An earlier version: ${REASONS[checkpoint.reason] ?? checkpoint.reason},
					${dateTime(checkpoint.createdAt)}.
					<a href="${base}${query}"><strong>See it now</strong></a>
				</div>`
			: ''}
		<h2>Tabs</h2>
		${content
			? tabs.length
				? html`<div class="card" style="padding:4px 0">${tabsOf(content)}</div>`
				: html`<p class="muted">No tabs.</p>`
			: html`<div class="notice">These tabs weren't pushed.</div>`}
		${checkpoints.length
			? html`<h2>Earlier versions</h2>
					<div class="card rows">
						${checkpoints.map(
							(c) =>
								html`<a
									class="row"
									href="${base}${join(
										query,
										`checkpoint=${encodeURIComponent(c.id)}`,
									)}"
								>
									<div class="main">
										<div class="title">
											${REASONS[c.reason] ?? c.reason}${c.id ===
											checkpoint?.id
												? html`<span class="badge ok">Showing</span>`
												: ''}
										</div>
										<div class="sub">
											${time(c.createdAt)} · ${plural(c.tabCount, 'tab')}
										</div>
									</div>
								</a>`,
						)}
					</div>`
			: ''}`
}

// ==================== A browser's pushes ====================

export function pushesPage(options: { browser: BrowserInfo; pushes: ReadonlyArray<PushInfo> }) {
	const { browser, pushes } = options
	const id = encodeURIComponent(browser.id)
	const latest = browser.head?.id
	const last = pushes.at(-1)
	return html`<div class="crumbs">
			<a href="/">Your browsers</a> / <a href="/browsers/${id}">${browser.name}</a> / Pushes
		</div>
		<h1>Pushes</h1>
		<p class="muted">Every push is kept. Pick one to see the sessions as they were.</p>
		<div class="card rows" style="margin-top:20px">
			${pushes.map(
				(push) =>
					html`<a
						class="row"
						href="/browsers/${id}${push.id === latest
							? ''
							: `?push=${encodeURIComponent(push.id)}`}"
					>
						<div class="main">
							<div class="title">
								#${push.seq} ·
								${dateTime(Date.parse(push.at))}${push.id === latest
									? html`<span class="badge ok">Latest</span>`
									: ''}
							</div>
							<div class="sub">
								${plural(push.sessions, 'session')},
								${plural(push.tabs, 'tab')}${push.name !== browser.name
									? ` · as ${push.name}`
									: ''}
							</div>
						</div>
						<span class="muted">›</span>
					</a>`,
			)}
		</div>
		${last && last.seq > 1
			? html`<div class="pager">
					<a href="/browsers/${id}/pushes?before=${last.seq}">Earlier pushes ›</a>
				</div>`
			: ''}`
}

export function notFoundPage(what = "There's nothing here") {
	return html`<div class="narrow">
		<h1>Not found</h1>
		<p class="muted">
			${what}. <a href="/"><strong>Your browsers</strong></a>
		</p>
	</div>`
}
