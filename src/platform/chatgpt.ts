/**
 * ChatGPT plan usage on the device: the platform half of Sign in with
 * ChatGPT. OpenAI only accepts an http://127.0.0.1:<port>/auth/callback
 * redirect, so the app runs a one-shot loopback HTTP listener (raw TCP via
 * react-native-tcp-socket) while the system auth browser is open. The
 * listener answers the callback with a redirect to learnharness://auth,
 * which closes the auth session and returns to the app.
 */
import * as Crypto from "expo-crypto";
import { fetch as expoFetch } from "expo/fetch";
import * as WebBrowser from "expo-web-browser";
import TcpSocket from "react-native-tcp-socket";
import {
	base64UrlFromBase64,
	base64UrlFromBytes,
	buildAuthorizeUrl,
	callbackHttpResponse,
	codeExchangeBody,
	MODELS_URL,
	needsRefresh,
	notFoundHttpResponse,
	parseCallback,
	parseModelCatalog,
	planEnabled,
	redirectUriFor,
	refreshBody,
	TOKEN_URL,
	tokenSet,
	verifyIdTokenClaims,
	type CatalogModel,
	type ChatGPTAccount,
} from "../llm/chatgpt-auth";
import { getChatGPTAccount, getHostId, setChatGPTAccount } from "./storage";

export const APP_RETURN_URL = "learnharness://auth";
const PREFERRED_PORT = 1455;
const SIGN_IN_TIMEOUT_MS = 180_000;

const randomToken = () => base64UrlFromBytes(Crypto.getRandomBytes(32));

async function postForm(url: string, body: string): Promise<Record<string, unknown>> {
	const res = await expoFetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
		body,
	});
	const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		const err = json.error as string | { code?: string } | undefined;
		const code = typeof err === "string" ? err : err?.code;
		throw new Error(code === "invalid_grant" || res.status === 401 || res.status === 403 ? "expired" : `token endpoint ${res.status} ${code ?? ""}`);
	}
	return json;
}

type Listener = { port: number; result: Promise<{ code: string; clientId: string } | { error: string }>; close: () => void };

function startLoopback(expectedState: string, returningClientId?: string): Promise<Listener> {
	return new Promise((resolveListener, rejectListener) => {
		let settle!: (v: { code: string; clientId: string } | { error: string }) => void;
		const result = new Promise<{ code: string; clientId: string } | { error: string }>((r) => (settle = r));
		let consumed = false;
		const server = TcpSocket.createServer((socket) => {
			let buffer = "";
			socket.on("data", (chunk) => {
				buffer += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as Uint8Array);
				if (!buffer.includes("\r\n\r\n")) return;
				const [method = "", target = ""] = buffer.split("\r\n", 1)[0]!.split(" ");
				const parsed = consumed ? { kind: "ignore" as const } : parseCallback(method, target, expectedState, returningClientId);
				if (parsed.kind === "ignore") {
					socket.end(notFoundHttpResponse());
					return;
				}
				consumed = true;
				socket.end(callbackHttpResponse(APP_RETURN_URL, parsed.kind === "code"));
				settle(parsed.kind === "code" ? { code: parsed.code, clientId: parsed.clientId } : { error: parsed.reason });
			});
			socket.on("error", () => socket.destroy());
		});
		const close = () => {
			try {
				server.close();
			} catch {
				// already closed
			}
		};
		const listenOn = (port: number, fallback: boolean) => {
			server.once("error", (err: unknown) => {
				if (fallback) listenOn(0, false);
				else rejectListener(err instanceof Error ? err : new Error("could not open the sign-in listener"));
			});
			server.listen({ port, host: "127.0.0.1", reuseAddress: true }, () => {
				const address = server.address();
				resolveListener({ port: address?.port ?? port, result, close });
			});
		};
		listenOn(PREFERRED_PORT, true);
	});
}

/** Full interactive sign-in. Resolves with the saved account. */
export async function signInWithChatGPT(): Promise<ChatGPTAccount> {
	const previous = await getChatGPTAccount();
	const hostId = await getHostId(() => Crypto.randomUUID());
	const verifier = randomToken();
	const state = randomToken();
	const nonce = randomToken();
	const challenge = base64UrlFromBase64(
		await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 }),
	);
	const listener = await startLoopback(state, previous?.clientId);
	const redirectUri = redirectUriFor(listener.port);
	try {
		const url = buildAuthorizeUrl({
			redirectUri,
			state,
			nonce,
			codeChallenge: challenge,
			hostId,
			...(previous ? { returning: { clientId: previous.clientId, idToken: previous.idToken, email: previous.email } } : {}),
		});
		const browser = WebBrowser.openAuthSessionAsync(url, APP_RETURN_URL, { preferEphemeralSession: false });
		const timeout = new Promise<{ error: string }>((r) => setTimeout(() => r({ error: "timeout" }), SIGN_IN_TIMEOUT_MS));
		const outcome = await Promise.race([
			listener.result,
			timeout,
			browser.then((b) => (b.type === "cancel" || b.type === "dismiss" ? { error: "cancelled" } : new Promise<never>(() => {}))),
		]);
		WebBrowser.dismissAuthSession();
		if ("error" in outcome) throw new Error(outcome.error === "cancelled" ? "ChatGPT sign-in cancelled." : `ChatGPT sign-in failed (${outcome.error}).`);
		const body = await postForm(TOKEN_URL, codeExchangeBody({ clientId: outcome.clientId, code: outcome.code, verifier, redirectUri }));
		if (typeof body.id_token !== "string") throw new Error("ChatGPT sign-in could not be verified.");
		const claims = verifyIdTokenClaims(body.id_token, {
			clientId: outcome.clientId,
			nonce,
			...(previous && previous.clientId === outcome.clientId ? { subject: previous.subject } : {}),
		});
		const tokens = tokenSet(body);
		const account: ChatGPTAccount = { clientId: outcome.clientId, subject: claims.sub, email: claims.email, hostId, ...tokens };
		await setChatGPTAccount(account);
		if (!planEnabled(account)) throw new Error("Signed in, but ChatGPT plan use was not authorized. Sign in again and allow plan use.");
		return account;
	} finally {
		listener.close();
	}
}

let refreshing: Promise<ChatGPTAccount> | null = null;

/** A valid access token, refreshing (serialized) near expiry. */
export async function chatGPTAccessToken(): Promise<string> {
	let account = await getChatGPTAccount();
	if (!account || !account.refreshToken) throw new Error("expired: not signed in to ChatGPT");
	if (needsRefresh(account)) {
		const current = account;
		refreshing ??= (async () => {
			const body = await postForm(TOKEN_URL, refreshBody({ clientId: current.clientId, refreshToken: current.refreshToken! }));
			const next: ChatGPTAccount = { ...current, ...tokenSet(body, current) };
			await setChatGPTAccount(next);
			return next;
		})().finally(() => {
			refreshing = null;
		});
		account = await refreshing;
	}
	if (!planEnabled(account)) throw new Error("scope: ChatGPT plan permission is missing");
	return account.accessToken!;
}

/** Sign out locally. Keeps the issued client id + host id for a later returning sign-in. */
export async function signOutChatGPT(): Promise<void> {
	const account = await getChatGPTAccount();
	if (!account) return;
	try {
		if (account.refreshToken) {
			const config = (await (await expoFetch("https://auth.openai.com/.well-known/openid-configuration")).json()) as { revocation_endpoint?: string };
			if (config.revocation_endpoint?.startsWith("https://auth.openai.com/")) {
				await expoFetch(config.revocation_endpoint, {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: `token=${encodeURIComponent(account.refreshToken)}&token_type_hint=refresh_token&client_id=${encodeURIComponent(account.clientId)}`,
				});
			}
		}
	} catch {
		// Local sign-out still proceeds; the user can disconnect in ChatGPT settings.
	}
	await setChatGPTAccount({ clientId: account.clientId, subject: account.subject, email: account.email, hostId: account.hostId, idToken: account.idToken, scopes: [], expiresAt: 0 });
}

export async function fetchModelCatalog(token: string): Promise<CatalogModel[]> {
	const res = await expoFetch(MODELS_URL, { headers: { Authorization: `Bearer ${token}` } });
	if (!res.ok) throw new Error(`model catalog ${res.status}`);
	return parseModelCatalog(await res.json());
}
