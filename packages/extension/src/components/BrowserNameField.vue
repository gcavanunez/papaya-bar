<script setup lang="ts">
/** This browser's name, as your other browsers see it: a row of a card, in Settings and Account */
import { ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { useLibrary } from '@/hooks/useLibrary'

withDefaults(defineProps<{ description?: string }>(), {
	description:
		'How your other browsers know this one when you sync. Leave it empty to go back to the name Papaya picked.',
})

const { browserName, renameBrowser } = useLibrary()

/** The name being typed; follows the stored one until you edit it */
const draft = ref(browserName.value)
watch(browserName, (name) => (draft.value = name))

let renaming = false
async function save() {
	if (renaming || draft.value.trim() === browserName.value) return
	renaming = true
	try {
		await renameBrowser(draft.value)
		toast(`This browser is now ${browserName.value}`)
	} catch (e) {
		console.error(e)
		toast.error("Couldn't rename this browser")
	} finally {
		renaming = false
		draft.value = browserName.value
	}
}
</script>

<template>
	<form
		class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4"
		@submit.prevent="save"
	>
		<div class="min-w-60 flex-1">
			<label for="browser-name" class="text-sm font-medium text-slate-900 dark:text-white">
				This browser's name
			</label>
			<p class="dark:text-vercel-accents-5 mt-0.5 text-sm text-slate-500">
				{{ description }}
			</p>
		</div>
		<input
			id="browser-name"
			v-model="draft"
			type="text"
			maxlength="60"
			autocomplete="off"
			:placeholder="browserName"
			class="field h-8 w-56"
			@blur="save"
			@keydown.esc="draft = browserName"
		/>
	</form>
</template>
