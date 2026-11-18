/**
 * "Sign in with ChatGPT" plan usage for open-source apps — the protocol
 * half (pure, testable). The platform half (loopback listener, browser,
 * secure storage) lives in src/platform/chatgpt.ts.
 *
 * Contract (https://developers.openai.com/siwc/token-sharing-open-source/sign-in):
 *  - PKCE public client; first sign-in sends client_id=dynamic_agent_client
 *    with agent_name_hint, the callback returns the ISSUED client_id;
 *    returning sign-ins reuse the issued id (never save dynamic_agent_client)
 *  - redirect_uri = http://127.0.0.1:<port>/auth/callback (only the port varies)
 *  - stable ext_agent_host_id (urn:uuid:…) per installation
 *  - scopes: openid profile email offline_access resource.invoke chatgpt.tokens.use.direct
 *  - resource=https://api.openai.com/v1 on authorize, code exchange, refresh
 */

export const ISSUER = "https://auth.openai.com";
export const RESOURCE = "https://api.openai.com/v1";
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const MODELS_URL = `${RESOURCE}/models`;
export const DYNAMIC_CLIENT_ID = "dynamic_agent_client";
export const AGENT_NAME_HINT = "LearnHarness Mobile";
export const SCOPES = ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"];
export const CALLBACK_PATH = "/auth/callback";
export const USAGE_URL = "https://chatgpt.com/settings/usage";

export interface ChatGPTAccount {
	clientId: string;
	subject: string;
	email?: string;
	hostId: string;
	accessToken?: string;
	refreshToken?: string;
	idToken?: string;
	scopes: string[];
	expiresAt: number;
}

export const redirectUriFor = (port: number) => `http://127.0.0.1:${port}${CALLBACK_PATH}`;

export function base64UrlFromBytes(bytes: Uint8Array): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	let out = "";
	let i = 0;
	for (; i + 2 < bytes.length; i += 3) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
		out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]! + alphabet[n & 63]!;
	}
	const rest = bytes.length - i;
	if (rest === 1) {
		const n = bytes[i]! << 16;
		out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]!;
	} else if (rest === 2) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
		out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]! + alphabet[(n >> 6) & 63]!;
	}
	return out;
}

export const base64UrlFromBase64 = (b64: string) => b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function decodeBase64Url(segment: string): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	const clean = segment.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	const bytes: number[] = [];
	let buffer = 0;
	let bits = 0;
	for (const ch of clean) {
		const v = alphabet.indexOf(ch);
		if (v < 0) throw new Error("bad base64url");
		buffer = (buffer << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			bytes.push((buffer >> bits) & 0xff);
		}
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}

export interface AuthorizeParams {
	redirectUri: string;
	state: string;
	nonce: string;
	codeChallenge: string;
	hostId: string;
	/** Saved issued client for a returning sign-in; absent = register a new one. */
	returning?: Pick<ChatGPTAccount, "clientId" | "idToken" | "email">;
}

export function buildAuthorizeUrl(p: AuthorizeParams): string {
	const params: Record<string, string> = {
		client_id: p.returning?.clientId ?? DYNAMIC_CLIENT_ID,
		...(p.returning ? {} : { agent_name_hint: AGENT_NAME_HINT }),
		ext_agent_host_id: p.hostId,
		...(p.returning?.idToken ? { id_token_hint: p.returning.idToken } : {}),
		...(p.returning?.email ? { login_hint: p.returning.email } : {}),
		response_type: "code",
		redirect_uri: p.redirectUri,
		scope: SCOPES.join(" "),
		resource: RESOURCE,
		state: p.state,
		nonce: p.nonce,
		code_challenge_method: "S256",
		code_challenge: p.codeChallenge,
	};
	const query = Object.entries(params)
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");
	return `${AUTHORIZE_URL}?${query}`;
}

export type CallbackResult =
	| { kind: "ignore" }
	| { kind: "error"; reason: "cancelled" | "identity" }
	| { kind: "code"; code: string; clientId: string };

function parseQuery(query: string): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const part of query.split("&")) {
		if (!part) continue;
		const eq = part.indexOf("=");
		const key = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, " "));
		const value = eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
		map.set(key, [...(map.get(key) ?? []), value]);
	}
	return map;
}

/**
 * Validate the loopback callback request target (e.g. "/auth/callback?code=…").
 * Unsolicited or malformed requests are ignored without consuming the attempt.
 */
export function parseCallback(
	method: string,
	target: string,
	expectedState: string,
	returningClientId?: string,
): CallbackResult {
	const [path, query = ""] = target.split("?", 2) as [string, string?];
	if (method !== "GET" || path !== CALLBACK_PATH) return { kind: "ignore" };
	const params = parseQuery(query);
	if (["state", "code", "client_id", "error"].some((k) => (params.get(k)?.length ?? 0) > 1)) return { kind: "ignore" };
	if (params.get("state")?.[0] !== expectedState) return { kind: "ignore" };
	const error = params.get("error")?.[0];
	if (error) return { kind: "error", reason: error === "access_denied" ? "cancelled" : "identity" };
	const clientId = params.get("client_id")?.[0] ?? returningClientId;
	const code = params.get("code")?.[0];
	if (
		!clientId ||
		clientId === DYNAMIC_CLIENT_ID ||
		clientId.length > 512 ||
		/[\s\x00-\x1f]/.test(clientId) ||
		(returningClientId && clientId !== returningClientId) ||
		!code
	) {
		return { kind: "error", reason: "identity" };
	}
	return { kind: "code", code, clientId };
}

export function formBody(fields: Record<string, string>): string {
	return Object.entries(fields)
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");
}

export function codeExchangeBody(p: { clientId: string; code: string; verifier: string; redirectUri: string }): string {
	return formBody({
		grant_type: "authorization_code",
		client_id: p.clientId,
		code: p.code,
		code_verifier: p.verifier,
		redirect_uri: p.redirectUri,
		resource: RESOURCE,
	});
}

export function refreshBody(p: { clientId: string; refreshToken: string }): string {
	return formBody({ grant_type: "refresh_token", client_id: p.clientId, refresh_token: p.refreshToken, resource: RESOURCE });
}

export interface IdClaims {
	sub: string;
	email?: string;
}

/**
 * ID-token claim checks. The token arrives directly from the issuer's token
 * endpoint over TLS, so per OIDC Core §3.1.3.7(6) TLS server validation
 * stands in for the signature check; the claims are still verified.
 */
export function verifyIdTokenClaims(
	idToken: string,
	expected: { clientId: string; nonce?: string; subject?: string; now?: number },
): IdClaims {
	const parts = idToken.split(".");
	if (parts.length !== 3) throw new Error("identity: malformed id_token");
	const header = JSON.parse(decodeBase64Url(parts[0]!)) as { alg?: string };
	const payload = JSON.parse(decodeBase64Url(parts[1]!)) as Record<string, unknown>;
	const now = (expected.now ?? Date.now()) / 1000;
	if (header.alg !== "RS256") throw new Error("identity: unexpected alg");
	if (payload.iss !== ISSUER) throw new Error("identity: issuer");
	const aud = payload.aud;
	const audOk = aud === expected.clientId || (Array.isArray(aud) && aud.includes(expected.clientId));
	if (!audOk) throw new Error("identity: audience");
	if (Array.isArray(aud) && aud.length > 1 && payload.azp !== expected.clientId) throw new Error("identity: azp");
	if (payload.azp !== undefined && payload.azp !== expected.clientId) throw new Error("identity: azp");
	if (typeof payload.exp !== "number" || payload.exp < now - 5) throw new Error("identity: expired");
	if (typeof payload.sub !== "string" || !payload.sub) throw new Error("identity: subject");
	if (expected.nonce !== undefined && payload.nonce !== expected.nonce) throw new Error("identity: nonce");
	if (expected.subject && payload.sub !== expected.subject) throw new Error("identity: different account");
	return { sub: payload.sub, ...(typeof payload.email === "string" ? { email: payload.email } : {}) };
}

/** Validate a token response; previous values carry over on refresh. */
export function tokenSet(
	body: Record<string, unknown>,
	previous?: Pick<ChatGPTAccount, "refreshToken" | "idToken" | "scopes">,
	now = Date.now(),
): Pick<ChatGPTAccount, "accessToken" | "refreshToken" | "idToken" | "scopes" | "expiresAt"> {
	const scopes = typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : previous?.scopes ?? [];
	const refreshToken = (typeof body.refresh_token === "string" && body.refresh_token) || previous?.refreshToken;
	const idToken = (typeof body.id_token === "string" && body.id_token) || previous?.idToken;
	if (SCOPES.some((s) => !scopes.includes(s))) {
		// Signed in, but plan use was not authorized.
		return { scopes, expiresAt: 0, ...(refreshToken ? { refreshToken } : {}), ...(idToken ? { idToken } : {}) };
	}
	const access = body.access_token;
	const expiresIn = body.expires_in;
	if (
		typeof access !== "string" ||
		!access ||
		access.startsWith("sk-") ||
		String(body.token_type ?? "").toLowerCase() !== "bearer" ||
		typeof expiresIn !== "number" ||
		!(expiresIn > 0)
	) {
		throw new Error("identity: invalid token response");
	}
	if (!refreshToken) throw new Error("identity: missing refresh token");
	return { accessToken: access, refreshToken, ...(idToken ? { idToken } : {}), scopes, expiresAt: now + expiresIn * 1000 };
}

export const planEnabled = (a: Pick<ChatGPTAccount, "accessToken" | "scopes">) =>
	!!a.accessToken && SCOPES.every((s) => a.scopes.includes(s));

/** Refresh a little before expiry. */
export const needsRefresh = (a: Pick<ChatGPTAccount, "expiresAt">, now = Date.now()) => a.expiresAt - now < 120_000;

export interface CatalogModel {
	id: string;
	name: string;
}

/** ChatGPT plan catalog (`models[]` with slug/display_name) or API-key catalog (`data[]`). */
export function parseModelCatalog(body: unknown): CatalogModel[] {
	const b = body as { models?: unknown; data?: unknown };
	if (Array.isArray(b.models)) {
		return (b.models as Array<{ slug?: unknown; display_name?: unknown; visibility?: unknown }>)
			.filter((m) => m && m.visibility === "list" && typeof m.slug === "string" && m.slug)
			.map((m) => ({ id: m.slug as string, name: typeof m.display_name === "string" ? m.display_name : (m.slug as string) }));
	}
	if (Array.isArray(b.data)) {
		return (b.data as Array<{ id?: unknown }>)
			.filter((m) => typeof m.id === "string" && /^(gpt|o\d|chatgpt)/.test(m.id as string))
			.filter((m) => !/(audio|realtime|tts|transcribe|image|search|embedding|instruct|moderation)/.test(m.id as string))
			.map((m) => ({ id: m.id as string, name: m.id as string }))
			.sort((x, y) => y.id.localeCompare(x.id));
	}
	return [];
}

/** Minimal HTTP/1.1 response for the loopback callback (bounce back into the app). */
export function callbackHttpResponse(appReturnUrl: string, ok: boolean): string {
	const message = ok ? "Signed in. Returning to LearnHarness…" : "Sign-in could not be verified. Return to LearnHarness.";
	const html =
		`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">` +
		`<meta http-equiv="refresh" content="0;url=${appReturnUrl}"><title>LearnHarness</title></head>` +
		`<body style="font-family:-apple-system,system-ui,sans-serif;padding:32px"><p>${message}</p>` +
		`<p><a href="${appReturnUrl}">Open LearnHarness</a></p></body></html>`;
	const bytes = new TextEncoder().encode(html).length;
	return (
		`HTTP/1.1 302 Found\r\nLocation: ${appReturnUrl}\r\nContent-Type: text/html; charset=utf-8\r\n` +
		`Content-Length: ${bytes}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n${html}`
	);
}

export const notFoundHttpResponse = () =>
	"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
