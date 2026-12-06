<script setup lang="ts">
/**
 * Signing in to the dashboard: the same emailed code as in Papaya's Account page, and the
 * same form. papaya-sync keeps the session in a cookie; the address you came to stays.
 */
import { nextTick, ref } from 'vue'
import AppButton from '@papaya/ui/AppButton.vue'
import AppInput from '@papaya/ui/forms/AppInput.vue'
import { SyncApiError } from '@papaya/protocol/promise'
import { api, errorText, signIn } from './api'

const host = location.host
const email = ref('')
const code = ref('')
/** Who a code went to, once one has */
const sentTo = ref('')
const formError = ref('')
const busy = ref(false)
const codeInput = ref<HTMLInputElement | null>(null)

async function askForCode() {
	formError.value = ''
	busy.value = true
	try {
		await api.webCode(email.value)
		sentTo.value = email.value.trim()
		code.value = ''
		await nextTick()
		codeInput.value?.focus()
	} catch (e) {
		formError.value = errorText(e)
	} finally {
		busy.value = false
	}
}

async function verify() {
	formError.value = ''
	busy.value = true
	try {
		await signIn(code.value)
	} catch (e) {
		formError.value = errorText(e)
		// An expired or burnt code can't be retyped; a new one is needed
		if (e instanceof SyncApiError && e.body.final === true) sentTo.value = ''
	} finally {
		busy.value = false
	}
}

function startOver() {
	sentTo.value = ''
	formError.value = ''
}
</script>

<template>
	<div class="page-container py-12">
		<div class="mx-auto max-w-sm">
			<div class="mb-6 text-center">
				<img class="mx-auto size-10 rounded-lg" src="/assets/papaya-icon-next.png" alt="" />
				<h1
					class="mt-4 text-xl font-semibold tracking-tight text-slate-900 dark:text-white"
				>
					Your browsers' sessions
				</h1>
				<p class="dark:text-vercel-accents-5 mt-1 text-sm text-slate-500">
					What each of your browsers pushed to {{ host }}, as it pushed it. Sign in with
					the email you use in Papaya.
				</p>
			</div>

			<div class="card p-6">
				<div
					v-if="formError"
					class="mb-5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400"
					role="alert"
				>
					{{ formError }}
				</div>

				<form v-if="!sentTo" class="space-y-4" @submit.prevent="askForCode">
					<AppInput
						id="web-email"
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

				<form v-else class="space-y-4" @submit.prevent="verify">
					<p class="text-sm text-slate-700 dark:text-slate-200">
						If <span class="font-medium">{{ sentTo }}</span> can sign in here, a code is
						on its way. It works for 15 minutes.
					</p>
					<div>
						<label
							for="web-code"
							class="dark:text-vercel-accents-7 mb-1.5 block text-sm font-medium text-slate-700"
						>
							Code
						</label>
						<input
							id="web-code"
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
</template>
