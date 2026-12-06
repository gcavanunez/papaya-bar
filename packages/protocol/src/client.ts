import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { Api } from './api'

/** How a client reaches papaya-sync. Runs wherever `fetch` does: an extension, a page. */
export interface Connection {
	readonly url: string
	/** A browser's token; the dashboard sends none, its cookie signs it in */
	readonly token?: string | undefined
}

/** A typed client for every endpoint in the contract */
export const make = (connection: Connection) =>
	HttpApiClient.make(Api, {
		baseUrl: connection.url,
		transformClient: HttpClient.mapRequest(
			HttpClientRequest.setHeaders(
				connection.token ? { authorization: `Bearer ${connection.token}` } : {},
			),
		),
	}).pipe(Effect.provide(FetchHttpClient.layer))

export type Client = Effect.Success<ReturnType<typeof make>>
