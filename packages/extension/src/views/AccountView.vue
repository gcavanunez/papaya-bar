<script setup lang="ts">
/**
 * Account: sign this browser in to papaya-sync with an emailed code, see how its pushes are
 * going, and your other browsers. Each browser pushes its own library; nothing is merged.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowPathIcon, ArrowUpTrayIcon, ComputerDesktopIcon } from '@heroicons/vue/16/solid'
import { toast } from 'vue-sonner'
import { useGlobalConfirm } from '@papaya/ui/useGlobalConfirm'
import { useSync, type PendingSignIn } from '@/hooks/useSync'
import { pluralize, timeAgo } from '@papaya/features/format'
import { DEFAULT_SERVER } from '@/lib/sync/state'
import { SyncApiError } from '@papaya/protocol/promise'
import AppButton from '@papaya/ui/AppButton.vue'
import AppInput from '@papaya/ui/forms/AppInput.vue'
import BrowserNameField from '@/components/BrowserNameField.vue'
import PageHeader from '@papaya/ui/PageHeader.vue'

const sync = useSync()
const {
	connection,
	state,
	status,
	signedIn,
	summary,
	problem,
	browsers,
	browsersError,
	loadBrowsers,
} = sync
const { triggerConfirm } = useGlobalConfirm()

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

// ==================== Signing in ====================

const server = ref(DEFAULT_SERVER)
const email = ref('')
const code = ref('')
const pending = ref<PendingSignIn | null>(null)
const formError = ref('')
const busy = ref(false)
const codeInput = ref<HTMLInputElement | null>(null)

// Signing in again goes back to the address and email used last
sync.ready().then(() => {
	if (connection.value.server) server.value = connection.value.server
	if (connection.value.email) email.value = connection.value.email
})

async function askForCode() {
	formError.value = ''
	busy.value = true
	try {
		pending.value = await sync.requestCode(server.value, email.value)
		code.value = ''
		await nextTick()
		codeInput.value?.focus()
	} catch (e) {
		formError.value = errorText(e)
	} finally {
		busy.value = false
	}
}

async function signIn() {
	if (!pending.value) return
	formError.value = ''
	busy.value = true
	try {
		const result = await sync.verify(pending.value, code.value)
		pending.value = null
		if (result.kind === 'failed')
			toast.error(`Signed in, but the first push failed: ${result.problem.message}`)
		else toast('Signed in. This browser pushes its sessions from now on.')
		void loadBrowsers()
	} catch (e) {
		formError.value = errorText(e)
		// An expired or burnt code can't be retyped; a new one is needed
		if (e instanceof SyncApiError && e.body.final === true) pending.value = null
	} finally {
		busy.value = false
	}
}

function startOver() {
	pending.value = null
	formError.value = ''
}

// ==================== Signed in ====================

const pushing = computed(() => state.value.pushing)

async function pushNow() {
	try {
		const result = await sync.pushNow()
		if (result.kind === 'failed') toast.error(result.problem.message)
		else if (result.kind === 'pushed') {
			toast(
				result.uploaded
					? `Pushed, with ${pluralize(result.uploaded, 'set of saved tabs', 'sets of saved tabs')} new to the server`
					: 'Pushed',
			)
			void loadBrowsers()
		} else if (result.kind === 'unchanged') toast('Nothing changed since the last push')
	} catch (e) {
		toast.error(errorText(e))
	}
}

function signOut() {
	triggerConfirm(
		async () => {
			await sync.signOut()
			browsers.value = null
			toast('Signed out. Your pushes stay on the server for your other browsers.')
		},
		{
			title: 'Sign this browser out?',
			message:
				'It stops pushing. What it pushed stays, and your other browsers can still look at it.',
			confirmLabel: 'Sign out',
			destructive: false,
		},
	)
}

function revoke(id: string, name: string) {
	triggerConfirm(
		async () => {
			try {
				await sync.revoke(id)
				toast(`Signed out ${name}`)
			} catch (e) {
				toast.error(errorText(e))
			}
		},
		{
			title: `Sign out ${name}?`,
			message:
				'It stops pushing at once, until someone signs in on it again. What it pushed stays.',
			confirmLabel: 'Sign it out',
		},
	)
}

async function startAsNewBrowser() {
	await sync.newIdentity()
	toast('This browser has a new id. Sign in again to push as a new browser.')
}

/** After a stale push: the push in between was this browser's own, whose answer was lost */
function continueHere() {
	const name = state.value.pushedName || 'this browser'
	triggerConfirm(
		async () => {
			try {
				const result = await sync.continueHere()
				if (result.kind === 'failed') toast.error(result.problem.message)
				else {
					toast(`Pushing as ${name} again`)
					void loadBrowsers()
				}
			} catch (e) {
				toast.error(errorText(e))
			}
		},
		{
			title: `Continue as ${name}?`,
			message: `Do this if no other copy of this Chrome profile pushes as ${name}: then the push in between was this browser's own, sent just before it lost its connection, and it carries on from there. If another copy does push, each would keep replacing the other's latest push; start this one as a new browser instead.`,
			confirmLabel: 'Continue',
			destructive: false,
		},
	)
}

const dot: Record<string, string> = {
	pushed: 'bg-green-500',
	behind: 'bg-amber-400',
	problem: 'bg-red-500',
	off: 'bg-slate-400',
}

/** "Pushed 2 hours ago · 175 sessions, 18,465 tabs" */
function pushLine(browser: NonNullable<typeof browsers.value>[number]) {
	if (!browser.head) return 'Never pushed'
	const { at, sessions, tabs } = browser.head
	return `Pushed ${timeAgo(Date.parse(at))} · ${pluralize(sessions, 'session')}, ${pluralize(tabs, 'tab')}`
}

watch(
	signedIn,
	(on) => {
		if (on) void loadBrowsers()
	},
	{ immediate: true },
)
onMounted(() => void sync.ready())
</script>

<template>
	<!-- Signed out: sign in with an emailed code -->
	<div v-if="!signedIn" class="page-container py-12">
		<div class="mx-auto max-w-sm">
			<div class="mb-6 text-center">
				<img class="mx-auto size-10 rounded-lg" src="/assets/papaya-icon-next.png" alt="" />
				<h1
					class="mt-4 text-xl font-semibold tracking-tight text-slate-900 dark:text-white"
				>
					Sync this browser
				</h1>
				<p class="dark:text-vercel-accents-5 mt-1 text-sm text-slate-500">
					It pushes its sessions to your papaya-sync, and you can look at your other
					browsers' from here. Nothing is merged.
				</p>
			</div>

			<div
				v-if="state.problem?.kind === 'signed-out'"
				class="mb-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
			>
				{{ state.problem.message }}. Sign in again to keep pushing.
			</div>

			<div class="card p-6">
				<div
					v-if="formError"
					class="mb-5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400"
					role="alert"
				>
					{{ formError }}
				</div>

				<form v-if="!pending" class="space-y-4" @submit.prevent="askForCode">
					<AppInput
						id="sync-server"
						v-model="server"
						label="Your papaya-sync"
						placeholder="sync.example.com"
						autocomplete="url"
						spellcheck="false"
						required
					/>
					<AppInput
						id="sync-email"
						v-model="email"
						type="email"
						label="Email"
						autocomplete="email"
						required
					/>
					<AppButton
						intent="primary"
						size="lg"
						type="submit"
						class="w-full"
						:disabled="busy"
					>
						{{ busy ? 'Sending…' : 'Email me a code' }}
					</AppButton>
				</form>

				<form v-else class="space-y-4" @submit.prevent="signIn">
					<p class="text-sm text-slate-700 dark:text-slate-200">
						If <span class="font-medium">{{ pending.email }}</span> can sign in to
						{{ pending.server.replace(/^https?:\/\//, '') }}, a code is on its way. It
						works for 15 minutes.
					</p>
					<div>
						<label
							for="sync-code"
							class="dark:text-vercel-accents-7 mb-1.5 block text-sm font-medium text-slate-700"
						>
							Code
						</label>
						<input
							id="sync-code"
							ref="codeInput"
							v-model="code"
							class="field h-11 text-center font-mono text-lg uppercase tracking-[0.3em]"
							autocomplete="one-time-code"
							spellcheck="false"
							maxlength="9"
							required
						/>
					</div>
					<AppButton
						intent="primary"
						size="lg"
						type="submit"
						class="w-full"
						:disabled="busy || code.trim().length < 6"
					>
						{{ busy ? 'Signing in…' : 'Sign in' }}
					</AppButton>
					<button
						type="button"
						class="dark:text-vercel-accents-5 w-full text-center text-sm text-slate-500 hover:underline"
						@click="startOver"
					>
						Use another email, or send a new code
					</button>
				</form>
			</div>
		</div>
	</div>

	<!-- Signed in -->
	<div v-else class="page-container py-8">
		<PageHeader title="Account" :description="connection.email">
			<template #actions>
				<AppButton @click="signOut">Sign out</AppButton>
			</template>
		</PageHeader>

		<div class="mt-8 max-w-3xl space-y-10">
			<section>
				<h2 class="text-sm font-semibold text-slate-900 dark:text-white">This browser</h2>
				<div class="card dark:divide-vercel-accents-2 mt-3 divide-y divide-slate-100">
					<div
						class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4"
					>
						<div class="min-w-60 flex-1">
							<p
								class="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white"
							>
								<span
									:class="['size-2 rounded-full', dot[status]]"
									aria-hidden="true"
								/>
								{{ summary }}
							</p>
							<p
								v-if="problem"
								class="mt-0.5 text-sm text-amber-700 dark:text-amber-300"
							>
								{{ problem }}
							</p>
							<p
								v-else
								class="dark:text-vercel-accents-5 mt-0.5 text-sm text-slate-500"
							>
								Pushes a minute after a change, at most every 10 minutes, and when
								Chrome starts.
							</p>
						</div>
						<div
							v-if="state.problem?.kind === 'stale'"
							class="flex shrink-0 flex-wrap justify-end gap-2"
						>
							<AppButton @click="continueHere">Continue as this browser</AppButton>
							<AppButton intent="primary" @click="startAsNewBrowser">
								Start as a new browser
							</AppButton>
						</div>
						<AppButton v-else :disabled="pushing" @click="pushNow">
							<ArrowUpTrayIcon class="size-4" aria-hidden="true" />
							{{ pushing ? 'Pushing…' : 'Push now' }}
						</AppButton>
					</div>
					<BrowserNameField
						description="How your other browsers know this one. Its next push takes the new name."
					/>
					<div class="px-5 py-4">
						<p class="text-sm font-medium text-slate-900 dark:text-white">Server</p>
						<p class="dark:text-vercel-accents-5 mt-0.5 text-sm text-slate-500">
							{{ connection.server }}
						</p>
					</div>
				</div>
			</section>

			<section>
				<div class="flex items-center justify-between">
					<h2 class="text-sm font-semibold text-slate-900 dark:text-white">
						Your browsers
					</h2>
					<AppButton intent="ghost" size="sm" @click="loadBrowsers">
						<ArrowPathIcon class="size-3.5" aria-hidden="true" />
						Refresh
					</AppButton>
				</div>
				<div class="card mt-3">
					<p
						v-if="browsersError"
						class="px-5 py-6 text-center text-sm text-amber-700 dark:text-amber-300"
					>
						{{ browsersError }}
					</p>
					<p
						v-else-if="!browsers"
						class="dark:text-vercel-accents-5 px-5 py-6 text-center text-sm text-slate-500"
					>
						Loading your browsers…
					</p>
					<ul
						v-else
						role="list"
						class="dark:divide-vercel-accents-2 divide-y divide-slate-100"
					>
						<li
							v-for="browser in browsers"
							:key="browser.id"
							class="flex items-center gap-4 px-5 py-3"
						>
							<ComputerDesktopIcon
								class="dark:text-vercel-accents-5 size-4 shrink-0 text-slate-400"
								aria-hidden="true"
							/>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-2">
									<p
										class="truncate text-sm font-medium text-slate-900 dark:text-white"
									>
										{{ browser.name }}
									</p>
									<span
										v-if="browser.current"
										class="shrink-0 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-700 dark:bg-green-500/10 dark:text-green-400"
									>
										This browser
									</span>
									<span
										v-else-if="browser.signedOut"
										class="dark:bg-vercel-accents-2 dark:text-vercel-accents-6 shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
									>
										Signed out
									</span>
								</div>
								<p class="dark:text-vercel-accents-5 mt-0.5 text-xs text-slate-500">
									{{ pushLine(browser) }}
								</p>
							</div>
							<AppButton
								v-if="!browser.current && !browser.signedOut"
								intent="danger-ghost"
								size="sm"
								@click="revoke(browser.id, browser.name)"
							>
								Sign out
							</AppButton>
						</li>
					</ul>
				</div>
				<p class="dark:text-vercel-accents-5 mt-3 text-xs text-slate-500">
					Each browser signs in on its own, with its own code. Looking at another
					browser's sessions comes next.
				</p>
			</section>
		</div>
	</div>
</template>
