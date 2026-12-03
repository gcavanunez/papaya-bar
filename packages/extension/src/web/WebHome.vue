<script setup lang="ts">
/** The dashboard's start: the browser that pushed last, or how to get one pushing */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ComputerDesktopIcon } from '@heroicons/vue/16/solid'
import EmptyState from '@/components/EmptyState.vue'
import { errorText, loadBrowsers } from './api'

const router = useRouter()
const host = location.host
const state = ref<'loading' | 'none' | 'error'>('loading')
const error = ref('')

onMounted(async () => {
	try {
		const [latest] = await loadBrowsers()
		if (latest) return void router.replace({ name: 'sessions', params: { browser: latest.id } })
		state.value = 'none'
	} catch (e) {
		error.value = errorText(e)
		state.value = 'error'
	}
})
</script>

<template>
	<div class="page-container py-8">
		<div v-if="state === 'none'" class="card">
			<EmptyState
				:icon="ComputerDesktopIcon"
				title="No browser has pushed yet"
				:description="`In Papaya, open Account and sign in with this address, ${host}. That browser pushes its sessions from then on, and they show here.`"
			/>
		</div>
		<p
			v-else-if="state === 'error'"
			class="max-w-xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
		>
			{{ error }}
		</p>
	</div>
</template>
