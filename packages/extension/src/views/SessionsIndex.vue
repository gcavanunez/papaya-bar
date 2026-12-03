<script setup lang="ts">
/**
 * The sessions library: every session in one list. Switch into any of them; the open one
 * saves itself, so the one you leave is kept as you left it.
 *
 * It also shows another browser's sessions as that browser pushed them (useLibraryView),
 * read-only: in the extension when you pick that browser, and on papaya-sync's dashboard.
 */
import { computed, ref, watch } from 'vue'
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
import { useLibraryView } from '@/hooks/useLibraryView'
import { useGlobalConfirm } from '@/hooks/useGlobalConfirm'
import { pluralize, recencyBucket, timeAgo } from '@/lib/format'
import { savedSessionToData, type OldSavedSession } from '@/lib/library/migrate'
import { parsePreview, type SessionContent } from '@/lib/library/model'
import type { SessionSummary } from '@/lib/library/store'
import { button } from '@/lib/ui'
import AppButton from '@/components/AppButton.vue'
import AppMenuItem from '@/components/menu/AppMenuItem.vue'
import AppMenuItems from '@/components/menu/AppMenuItems.vue'
import BrowserSwitcher from '@/components/BrowserSwitcher.vue'
import EmptyState from '@/components/EmptyState.vue'
import LibraryError from '@/components/LibraryError.vue'
import LibraryMoveCard from '@/components/LibraryMoveCard.vue'
import PageHeader from '@/components/PageHeader.vue'
import PushedNotice from '@/components/PushedNotice.vue'
import SearchInput from '@/components/forms/SearchInput.vue'
import TabFavicon from '@/components/TabFavicon.vue'
import UnlinkedBanner from '@/components/UnlinkedBanner.vue'

const view = useLibraryView()
const {
	ready,
	migrated,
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

const search = ref('')
const showArchived = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const query = computed(() => search.value.trim().toLowerCase())

// ---------- Searching inside sessions ----------
// Tab text lives in each session's content, loaded the first time you search

const tabText = ref(new Map<string, string[]>())
let loadedFor = ''
watch(query, async (q) => {
	if (q.length < 2) return
	const key = sessions.value.map((s) => s.contentId).join()
	if (key === loadedFor) return
	loadedFor = key
	const library_ = await library()
	const heads = sessions.value.filter((s) => s.contentId)
	const data = await library_.blobs.getMany(heads.map((s) => s.contentId))
	tabText.value = new Map(
		heads.map((s) => [
			s.id,
			(data.get(s.contentId)?.tabs ?? []).map((t) => `${t.title} ${t.url}`.toLowerCase()),
		]),
	)
})

interface Row {
	session: SessionSummary
	matches: number
	icons: { favIconUrl: string; url: string }[]
}

const rows = computed<Row[]>(() =>
	sessions.value
		.filter((s) => (showArchived.value ? s.status === 'archived' : s.status !== 'archived'))
		.map((session) => {
			const nameMatch =
				!query.value ||
				`${session.name} ${session.description}`.toLowerCase().includes(query.value)
			const matches =
				query.value.length >= 2
					? (tabText.value.get(session.id) ?? []).filter((t) => t.includes(query.value))
							.length
					: 0
			return { session, matches, icons: parsePreview(session.preview), nameMatch }
		})
		.filter((row) => row.nameMatch || row.matches > 0),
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
		const parsed = JSON.parse(await file.text()) as OldSavedSession
		const data: SessionContent = savedSessionToData(parsed)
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
			:title="pushed ? pushed.name : 'Sessions'"
			:description="
				pushed
					? `Its sessions, as it pushed them. Pick one to see its tabs.`
					: `Everything you've worked on. Switch into any session; the one you leave is saved as you left it.`
			"
		>
			<template v-if="local" #actions>
				<AppButton @click="fileInput?.click()">
					<ArrowUpTrayIcon class="size-4" aria-hidden="true" />
					Import
				</AppButton>
				<AppButton
					intent="primary"
					:disabled="!migrated"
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
				<LibraryError />
				<LibraryMoveCard />
				<UnlinkedBanner />
			</template>
			<PushedNotice v-else-if="pushed" :pushed="pushed" />
			<p
				v-else-if="openError"
				class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
			>
				{{ openError }}
			</p>
		</div>

		<template v-if="migrated">
			<div class="mt-6 flex flex-wrap items-center gap-3">
				<div class="w-full max-w-sm">
					<SearchInput
						v-model="search"
						placeholder="Search sessions and the tabs in them…"
					/>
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
							v-for="{ session, matches, icons } in section.rows"
							:key="session.id"
							class="dark:hover:bg-vercel-accents-1 group relative flex items-center gap-4 px-4 py-3 transition-colors hover:bg-slate-50"
						>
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
									:to="view.sessionRoute(session.id)"
									class="block truncate text-sm font-medium text-slate-900 after:absolute after:inset-0 focus-visible:outline-none dark:text-white"
								>
									{{ session.name }}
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
								v-if="matches"
								class="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-300"
							>
								{{ pluralize(matches, 'match', 'matches') }}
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
						pushed
							? `${pushed.name} hasn't pushed any sessions.`
							: 'Save your open tabs as a session to come back to them later.'
					"
				/>
			</div>
		</template>
	</div>
</template>
