<script setup lang="ts">
/** The dashboard's frame: the extension's header, with who's signed in and Sign out */
import { onMounted, ref } from 'vue'
import AppToasts from '@/components/AppToasts.vue'
import { api } from './api'

const email = ref('')
onMounted(async () => {
	email.value = (await api.me().catch(() => null))?.user.email ?? ''
})
</script>

<template>
	<AppToasts />
	<div class="flex min-h-full flex-1 flex-col">
		<header
			class="dark:border-vercel-accents-2 h-(--app-header-height) sticky top-0 z-50 border-b border-slate-200 bg-white/90 backdrop-blur dark:bg-black/90"
		>
			<div class="page-container flex h-full items-center gap-6">
				<router-link
					to="/"
					class="flex shrink-0 items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
				>
					<img class="size-7 rounded-md" src="/assets/papaya-icon-next.png" alt="" />
					<span class="text-sm font-semibold text-slate-900 dark:text-white">Papaya</span>
					<span class="dark:text-vercel-accents-5 text-sm text-slate-500">sync</span>
				</router-link>
				<span class="flex-1" />
				<span
					v-if="email"
					class="dark:text-vercel-accents-5 hidden text-sm text-slate-500 sm:block"
				>
					{{ email }}
				</span>
				<!-- papaya-sync ends the session; a form post from this page, so it's allowed -->
				<form method="post" action="/sign-out">
					<button
						type="submit"
						class="dark:text-vercel-accents-5 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white"
					>
						Sign out
					</button>
				</form>
			</div>
		</header>
		<main class="flex flex-1 flex-col">
			<router-view />
		</main>
	</div>
</template>
