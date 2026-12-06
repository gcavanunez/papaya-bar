<script setup lang="ts">
/**
 * The dashboard's frame: the extension's header, with who's signed in and Sign out; the
 * sign-in screen until someone is, at whatever address they came to.
 */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import AppToasts from '@papaya/ui/AppToasts.vue'
import { checkSignedIn, errorText, signOut, user } from './api'
import WebSignIn from './WebSignIn.vue'

const router = useRouter()
const problem = ref('')

onMounted(() =>
	checkSignedIn().catch((error) => {
		problem.value = errorText(error)
	}),
)

async function leave() {
	try {
		await signOut()
		await router.push('/')
	} catch (error) {
		problem.value = errorText(error)
	}
}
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
				<template v-if="user">
					<span class="dark:text-vercel-accents-5 hidden text-sm text-slate-500 sm:block">
						{{ user.email }}
					</span>
					<button
						type="button"
						class="dark:text-vercel-accents-5 text-sm text-slate-500 hover:text-slate-900 dark:hover:text-white"
						@click="leave"
					>
						Sign out
					</button>
				</template>
			</div>
		</header>
		<main class="flex flex-1 flex-col">
			<div v-if="problem" class="page-container mt-6">
				<p
					class="max-w-xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
				>
					{{ problem }}
				</p>
			</div>
			<WebSignIn v-if="user === null" />
			<!-- Each browser's pages are its own: picking another remounts them with its library -->
			<router-view v-else-if="user" v-slot="{ Component, route }">
				<component :is="Component" :key="route.params.browser" />
			</router-view>
		</main>
	</div>
</template>
