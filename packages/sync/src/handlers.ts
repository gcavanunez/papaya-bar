import { Api } from '@papaya/protocol/api'
import { Effect } from 'effect'
import { HttpApiBuilder } from 'effect/http-api'
import { currentCaller } from './access'
import * as Accounts from './accounts'
import * as Pushes from './pushes'

export const serverHandlers = (version: string) =>
	HttpApiBuilder.group(Api, 'server', (handlers) =>
		handlers.handle('server.info', () => Effect.succeed({ service: 'papaya-sync', version })),
	)

export const browsersHandlers = HttpApiBuilder.group(Api, 'browsers', (handlers) =>
	Effect.gen(function* () {
		const accounts = yield* Accounts.Service
		const pushes = yield* Pushes.Service
		return handlers
			.handle('browsers.list', () =>
				Effect.flatMap(currentCaller, (caller) =>
					pushes.browsers(caller.userId, caller.browserId),
				),
			)
			.handle('browsers.revoke', ({ params }) =>
				Effect.gen(function* () {
					const caller = yield* currentCaller
					return { revoked: yield* accounts.revokeBrowser(caller.userId, params.id) }
				}),
			)
			.handle('browsers.pushes', ({ params, query }) =>
				Effect.flatMap(currentCaller, (caller) =>
					pushes.history(caller.userId, params.id, {
						...(query.before ? { before: query.before } : {}),
						...(query.limit ? { limit: query.limit } : {}),
					}),
				),
			)
	}),
)

export const pushesHandlers = HttpApiBuilder.group(Api, 'pushes', (handlers) =>
	Effect.gen(function* () {
		const pushes = yield* Pushes.Service
		return handlers
			.handle('pushes.read', ({ params }) =>
				Effect.flatMap(currentCaller, (caller) => pushes.read(caller.userId, params.id)),
			)
			.handle('pushes.commit', ({ payload }) =>
				Effect.flatMap(currentCaller, (caller) => pushes.commit(caller, payload)),
			)
	}),
)

export const entriesHandlers = HttpApiBuilder.group(Api, 'entries', (handlers) =>
	Effect.gen(function* () {
		const pushes = yield* Pushes.Service
		return handlers
			.handle('entries.missing', ({ payload }) =>
				Effect.gen(function* () {
					const caller = yield* currentCaller
					return { missing: yield* pushes.missing(caller.userId, payload.ids) }
				}),
			)
			.handle('entries.upload', ({ payload }) =>
				Effect.flatMap(currentCaller, (caller) =>
					pushes.storeEntries(caller.userId, payload.entries),
				),
			)
			.handle('entries.read', ({ payload }) =>
				Effect.flatMap(currentCaller, (caller) =>
					pushes.readEntries(caller.userId, payload.ids),
				),
			)
	}),
)
