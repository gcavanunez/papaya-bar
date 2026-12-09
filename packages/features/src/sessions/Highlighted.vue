<script setup lang="ts">
/** Text with the words searched marked in it */
import { computed } from 'vue'
import { highlight } from './search'

const props = defineProps<{ text: string; words: readonly string[] }>()
const pieces = computed(() => highlight(props.text, props.words))
</script>

<template>
	<template v-for="(piece, i) in pieces" :key="i">
		<mark
			v-if="piece.hit"
			class="rounded-sm bg-amber-200/70 text-inherit dark:bg-amber-400/25"
			>{{ piece.text }}</mark
		><template v-else>{{ piece.text }}</template>
	</template>
</template>
