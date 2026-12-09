<script setup lang="ts">
/**
 * The sessions library: every session in one list. Switch into any of them; the open one
 * saves itself, so the one you leave is kept as you left it.
 *
 * It also shows another browser's sessions as that browser pushed them (useLibraryView),
 * read-only: in the extension when you pick that browser, and on papaya-sync's dashboard.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { differenceInCalendarDays, format } from 'date-fns'
import { Menu, MenuButton } from '@headlessui/vue'
import {
	ArchiveBoxArrowDownIcon,
	ArrowDownTrayIcon,
	ArrowTopRightOnSquareIcon,
	ArrowUpTrayIcon,
	ArrowUturnLeftIcon,
	ArrowsRightLeftIcon,
	BookmarkIcon,
	DocumentDuplicateIcon,
	EllipsisHorizontalIcon,
	HomeIcon,
	MagnifyingGlassIcon,
	TrashIcon,
} from '@heroicons/vue/16/solid'
import { toast } from 'vue-sonner'
import { useLibraryView } from './view'
import { useGlobalConfirm } from '@papaya/ui/useGlobalConfirm'
import { getDisplayUrl, pluralize, recencyBucket, timeAgo } from '../format'
import Highlighted from './Highlighted.vue'
import { hasWords, querySearch, searchOf, searchWords, tabMatches, withSearch } from './search'
import { readSessionFile, type SessionFile } from './library/sessionFile'
import { parsePreview, type SavedTab, type SessionContent } from './library/model'
import type { SessionSummary } from './library/store'
import { button } from '@papaya/ui/button'
import AppButton from '@papaya/ui/AppButton.vue'
import AppMenuItem from '@papaya/ui/menu/AppMenuItem.vue'
import AppMenuItems from '@papaya/ui/menu/AppMenuItems.vue'
import BrowserSwitcher from './BrowserSwitcher.vue'
import EmptyState from '@papaya/ui/EmptyState.vue'
import PageHeader from '@papaya/ui/PageHeader.vue'
import PushedNotice from './PushedNotice.vue'
import SearchInput from '@papaya/ui/forms/SearchInput.vue'
import TabFavicon from '../TabFavicon.vue'

const view = useLibraryView()
const {
	ready,
	sessions,
	openSession,
	archived,
	lastUsed,
	library,
	getData,
	local,
	pushed,
	browsers,
	openError,
} = view
const { triggerConfirm } = useGlobalConfirm()

/**
 * Whose sessions these are, for another browser's: its name is known (from the switcher)
 * before its sessions open, so the page reads the same from the first frame
 */
const viewingName = computed(
	() => pushed.value?.name ?? browsers.value.find((choice) => choice.current)?.name ?? '',
)
/** Opening for longer than a moment: show where the sessions will be, rather than nothing */
const slow = ref(false)
let slowTimer: ReturnType<typeof setTimeout> | undefined
onMounted(() => (slowTimer = setTimeout(() => (slow.value = true), 200)))
onBeforeUnmount(() => clearTimeout(slowTimer))

// The search is kept in the page's address, so coming back to the list finds it again
const route = useRoute()
const router = useRouter()
const search = ref(searchOf(route.query))
watch(search, (q) => void router.replace({ query: querySearch(route.query, q) }))
const words = computed(() => searchWords(search.value))
const showArchived = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

// ---------- Searching inside sessions ----------
// Tabs live in each session's content, loaded the first time you search

/** Searching the tabs too, not only names: from two letters */
const searchingTabs = computed(() => words.value.join('').length >= 2)
/** Matching tabs listed under a session; the rest are a click away, on its page */
const LISTED = 3
const tabsOf = ref(new Map<string, SavedTab[]>())
const contentsKey = computed(() => sessions.value.map((s) => s.contentId).join())
let loadedFor = ''
watch(
	[searchingTabs, contentsKey],
	async ([on, key]) => {
		if (!on || key === loadedFor) return
		loadedFor = key
		const library_ = await library()
		const heads = sessions.value.filter((s) => s.contentId)
		const data = await library_.blobs.getMany(heads.map((s) => s.contentId))
		if (loadedFor !== key) return
		tabsOf.value = new Map(heads.map((s) => [s.id, data.get(s.contentId)?.tabs ?? []]))
	},
	{ immediate: true },
)

interface Row {
	session: SessionSummary
	/** Its tabs that match the search */
	found: SavedTab[]
	icons: { favIconUrl: string; url: string }[]
}

const rows = computed<Row[]>(() =>
	sessions.value
		.filter((s) => (showArchived.value ? s.status === 'archived' : s.status !== 'archived'))
		.map((session) => {
			const nameMatch = hasWords(`${session.name} ${session.description}`, words.value)
			const found = searchingTabs.value
				? (tabsOf.value.get(session.id) ?? []).filter((tab) => tabMatches(tab, words.value))
				: []
			return { session, found, icons: parsePreview(session.preview), nameMatch }
		})
		.filter((row) => row.nameMatch || row.found.length > 0),
)

/** "Open now" first, then by when each session was last used */
const sections = computed(() => {
	const now = new Date()
	const groups = new Map<string, { label: string; rows: Row[] }>()
	for (const row of rows.value) {
		const used = new Date(lastUsed(row.session))
		let key: string
		let label: string
		if (row.session.status === 'open') {
			;[key, label] = ['open', 'Open now']
		} else if (differenceInCalendarDays(now, used) >= 30) {
			;[key, label] = [`y${used.getFullYear()}`, String(used.getFullYear())]
		} else {
			;({ key, label } = recencyBucket(used, now))
		}
		const group = groups.get(key) ?? { label, rows: [] }
		group.rows.push(row)
		groups.set(key, group)
	}
	const open = groups.get('open')
	groups.delete('open')
	return open ? [open, ...groups.values()] : [...groups.values()]
})

const relative = (ts: number) => timeAgo(ts)
const exact = (ts: number) => (ts ? format(ts, 'EEE, MMM d yyyy · h:mm a') : '')

// ---------- Actions ----------

const confirmDelete = (session: SessionSummary) => {
	triggerConfirm(() => void local?.remove(session.id), {
		title: 'Delete this session?',
		message: `“${session.name}”, its ${pluralize(session.tabCount, 'tab')} and its History will be removed.`,
		confirmLabel: 'Delete',
	})
}

async function download(session: SessionSummary) {
	const data = await getData(session.id)
	const json = JSON.stringify({ title: session.name, description: session.description, ...data })
	const a = document.createElement('a')
	a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
	a.download = `papaya-session-${session.name.replace(/[^\w]+/g, '-').toLowerCase()}.json`
	a.click()
	a.remove()
}

async function onFileChange(event: Event) {
	const input = event.target as HTMLInputElement
	const file = input.files?.[0]
	input.value = ''
	if (!file) return
	try {
		const parsed = JSON.parse(await file.text()) as SessionFile
		const data: SessionContent = readSessionFile(parsed)
		const name = parsed.title?.trim() || file.name.replace(/\.json$/, '')
		await local?.createSession({ name, description: parsed.description ?? '' }, data)
		toast(`Imported ${name}`)
	} catch (e) {
		toast.error(e instanceof Error ? e.message : 'Import failed')
	}
}
</script>

<template>
	<div class="page-container py-8">
		<PageHeader
			:title="local ? 'Sessions' : viewingName"
			:description="
				local
					? `Everything you've worked on. Switch into any session; the one you leave is saved as you left it.`
					: `Its sessions. Pick one to see its tabs.`
			"
		>
			<template v-if="local" #actions>
				<AppButton @click="fileInput?.click()">
					<ArrowUpTrayIcon class="size-4" aria-hidden="true" />
					Import
				</AppButton>
				<AppButton
					intent="primary"
					title="Save your open tabs as a new session; they stay open"
					@click="local.saveCopy()"
				>
					<BookmarkIcon class="size-4" aria-hidden="true" />
					Save open tabs
				</AppButton>
				<input
					ref="fileInput"
					type="file"
					accept="application/json,.json"
					class="hidden"
					@change="onFileChange"
				/>
			</template>
		</PageHeader>

		<BrowserSwitcher class="mt-5" :choices="browsers" />

		<div class="mt-6 max-w-xl space-y-4 empty:hidden">
			<template v-if="local">
				<component :is="local.parts.LibraryError" />
				<component :is="local.parts.UnlinkedBanner" />
			</template>
			<p
				v-else-if="openError"
				class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
			>
				{{ openError }}
			</p>
			<PushedNotice v-else :pushed="pushed" :name="viewingName" />
		</div>

		<div class="mt-6 flex flex-wrap items-center gap-3">
			<div class="w-full max-w-sm">
				<SearchInput v-model="search" placeholder="Search sessions and the tabs in them…" />
			</div>
			<button
				v-if="archived.length || showArchived"
				type="button"
				class="dark:text-vercel-accents-5 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
				:aria-pressed="showArchived"
				@click="showArchived = !showArchived"
			>
				{{ showArchived ? '← All sessions' : `Archived (${archived.length})` }}
			</button>
		</div>

		<div v-if="sections.length" class="mt-6 space-y-8">
			<section v-for="section in sections" :key="section.label">
				<h2 class="section-label mb-2">{{ section.label }}</h2>
				<ul
					role="list"
					class="card dark:divide-vercel-accents-2/60 divide-y divide-slate-100 overflow-clip"
				>
					<li
						v-for="{ session, found, icons } in section.rows"
						:key="session.id"
						class="dark:hover:bg-vercel-accents-1 group relative px-4 py-3 transition-colors hover:bg-slate-50"
					>
						<div class="flex items-center gap-4">
							<div class="flex w-[4.5rem] shrink-0 -space-x-1.5">
								<span
									v-if="session.kind === 'home'"
									class="dark:border-vercel-accents-2 flex size-7 items-center justify-center rounded-full border border-slate-200 bg-white dark:bg-black"
								>
									<HomeIcon class="size-3.5 text-slate-400" aria-hidden="true" />
								</span>
								<span
									v-for="(icon, index) in icons"
									:key="index"
									class="dark:border-vercel-accents-2 flex size-7 items-center justify-center rounded-full border border-slate-200 bg-white dark:bg-black"
								>
									<TabFavicon :src="icon.favIconUrl" :url="icon.url" />
								</span>
							</div>

							<div class="min-w-0 flex-1">
								<router-link
									:to="withSearch(view.sessionRoute(session.id), search)"
									class="block truncate text-sm font-medium text-slate-900 after:absolute after:inset-0 focus-visible:outline-none dark:text-white"
								>
									<Highlighted :text="session.name" :words="words" />
								</router-link>
								<p
									class="dark:text-vercel-accents-5 mt-0.5 flex items-center gap-1.5 truncate text-xs text-slate-500"
								>
									<span>{{ pluralize(session.tabCount, 'tab') }}</span>
									<span aria-hidden="true">·</span>
									<time :title="exact(lastUsed(session))">
										{{
											session.status === 'open'
												? pushed
													? 'open there'
													: 'open now'
												: relative(lastUsed(session))
										}}
									</time>
									<template v-if="session.description">
										<span aria-hidden="true">·</span>
										<span class="truncate">{{ session.description }}</span>
									</template>
								</p>
							</div>

							<span
								v-if="found.length"
								class="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-300"
							>
								{{ pluralize(found.length, 'match', 'matches') }}
							</span>

							<div class="relative z-10 flex shrink-0 items-center gap-1">
								<span
									v-if="session.status === 'open'"
									class="bg-papaya-900/10 text-papaya-900 rounded-full px-2 py-0.5 text-[11px] font-medium"
								>
									Open
								</span>
								<AppButton
									v-else-if="local && session.status !== 'archived'"
									size="sm"
									:title="`Switch to ${session.name}: ${openSession?.name ?? 'the open session'} is saved and closed`"
									@click="local.switchTo(session.id)"
								>
									<ArrowsRightLeftIcon class="size-3.5" aria-hidden="true" />
									Switch to
								</AppButton>
								<Menu as="div" class="relative">
									<MenuButton
										:class="
											button({ intent: 'ghost', size: 'sm', square: true })
										"
										title="More"
									>
										<span class="sr-only">More actions</span>
										<EllipsisHorizontalIcon class="size-4" aria-hidden="true" />
									</MenuButton>
									<AppMenuItems width="w-52">
										<AppMenuItem
											v-if="
												view.openCopy &&
												(pushed || session.status !== 'open')
											"
											:icon="ArrowTopRightOnSquareIcon"
											@click="view.openCopy(session.id)"
										>
											Open a copy
										</AppMenuItem>
										<AppMenuItem
											v-if="view.copyHere"
											:icon="DocumentDuplicateIcon"
											@click="view.copyHere(session.id)"
										>
											Copy to this browser
										</AppMenuItem>
										<AppMenuItem
											:icon="ArrowDownTrayIcon"
											@click="download(session)"
										>
											Download
										</AppMenuItem>
										<template
											v-if="
												local &&
												session.status !== 'open' &&
												session.kind !== 'home'
											"
										>
											<AppMenuItem
												v-if="session.status === 'archived'"
												:icon="ArrowUturnLeftIcon"
												@click="local.unarchive(session.id)"
											>
												Unarchive
											</AppMenuItem>
											<AppMenuItem
												v-else
												:icon="ArchiveBoxArrowDownIcon"
												@click="local.archive(session.id)"
											>
												Archive
											</AppMenuItem>
											<div class="menu-separator" />
											<AppMenuItem
												:icon="TrashIcon"
												danger
												@click="confirmDelete(session)"
											>
												Delete…
											</AppMenuItem>
										</template>
									</AppMenuItems>
								</Menu>
							</div>
						</div>

						<!-- The tabs that match, to open from here; the rest on the session's page -->
						<ul
							v-if="found.length"
							role="list"
							class="mt-2 space-y-px pl-[5.125rem]"
							:aria-label="`Tabs in ${session.name} that match`"
						>
							<li v-for="(tab, index) in found.slice(0, LISTED)" :key="index">
								<a
									:href="tab.url"
									target="_blank"
									rel="noreferrer"
									:title="tab.url"
									class="dark:hover:bg-vercel-accents-2 relative z-10 flex items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-slate-100"
								>
									<TabFavicon :src="tab.favIconUrl" :url="tab.url" />
									<span
										class="dark:text-vercel-accents-7 min-w-0 truncate text-slate-700"
									>
										<Highlighted
											:text="tab.title || getDisplayUrl(tab.url)"
											:words="words"
										/>
									</span>
									<span
										class="dark:text-vercel-accents-5 ml-auto hidden max-w-[16rem] shrink-0 truncate text-slate-400 sm:block"
									>
										<Highlighted
											:text="getDisplayUrl(tab.url)"
											:words="words"
										/>
									</span>
								</a>
							</li>
							<li v-if="found.length > LISTED">
								<router-link
									:to="withSearch(view.sessionRoute(session.id), search)"
									class="relative z-10 inline-block rounded-md px-1.5 py-1 text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
								>
									{{ found.length - LISTED }} more in {{ session.name }} →
								</router-link>
							</li>
						</ul>
					</li>
				</ul>
			</section>
		</div>

		<div v-else-if="ready" class="card mt-6">
			<EmptyState
				v-if="search"
				:icon="MagnifyingGlassIcon"
				title="No matching sessions"
				:description="`No session or saved tab matches “${search}”.`"
			>
				<template #actions>
					<AppButton size="sm" @click="search = ''">Clear search</AppButton>
				</template>
			</EmptyState>
			<EmptyState
				v-else
				:icon="BookmarkIcon"
				:title="showArchived ? 'Nothing archived' : 'No sessions yet'"
				:description="
					local
						? 'Save your open tabs as a session to come back to them later.'
						: `${viewingName} hasn't pushed any sessions.`
				"
			/>
		</div>

		<!-- Still opening: rows where the sessions will be -->
		<div v-else-if="slow && !openError" class="mt-6" aria-hidden="true">
			<div class="mb-2 h-4 w-24 animate-pulse rounded bg-slate-100 dark:bg-white/5" />
			<div class="card dark:divide-vercel-accents-2/60 divide-y divide-slate-100">
				<div v-for="row in 3" :key="row" class="flex items-center gap-4 px-4 py-3">
					<div
						class="h-7 w-[4.5rem] shrink-0 animate-pulse rounded-full bg-slate-100 dark:bg-white/5"
					/>
					<div class="flex-1 space-y-1.5">
						<div
							class="h-3.5 w-48 animate-pulse rounded bg-slate-100 dark:bg-white/5"
						/>
						<div class="h-3 w-28 animate-pulse rounded bg-slate-100 dark:bg-white/5" />
					</div>
				</div>
			</div>
		</div>
	</div>
</template>
