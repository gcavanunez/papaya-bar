/** A page asking the background worker to push, or to change how it pushes */
import { SYNC_MESSAGE, type SyncCommands } from './worker'

type Args<N extends keyof SyncCommands> = Parameters<SyncCommands[N]>[0]
type Result<N extends keyof SyncCommands> = Awaited<ReturnType<SyncCommands[N]>>

export async function sendSync<N extends keyof SyncCommands>(
	name: N,
	...args: Args<N> extends undefined ? [] : [Args<N>]
): Promise<Result<N>> {
	const reply = (await chrome.runtime.sendMessage({
		type: SYNC_MESSAGE,
		name,
		args: args[0],
	})) as { ok: true; result?: unknown } | { ok: false; error: string } | undefined
	if (!reply) throw new Error("Papaya's background worker did not answer")
	if (!reply.ok) throw new Error(reply.error)
	return reply.result as Result<N>
}
