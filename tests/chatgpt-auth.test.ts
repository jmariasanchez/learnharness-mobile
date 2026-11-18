import { describe, expect, test } from "bun:test";
import {
	DYNAMIC_CLIENT_ID,
	buildAuthorizeUrl,
	codeExchangeBody,
	parseCallback,
	parseModelCatalog,
	planEnabled,
	SCOPES,
	tokenSet,
	verifyIdTokenClaims,
	base64UrlFromBytes,
} from "../src/llm/chatgpt-auth";
import { createHash } from "node:crypto";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (payload: Record<string, unknown>) => `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;

describe("Sign in with ChatGPT protocol", () => {
	test("first sign-in registers with dynamic_agent_client; returning reuses the issued id", () => {
		const first = new URL(buildAuthorizeUrl({ redirectUri: "http://127.0.0.1:1455/auth/callback", state: "s", nonce: "n", codeChallenge: "c", hostId: "urn:uuid:h" }));
		expect(first.origin + first.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
		expect(first.searchParams.get("client_id")).toBe(DYNAMIC_CLIENT_ID);
		expect(first.searchParams.get("agent_name_hint")).toBe("LearnHarness Mobile");
		expect(first.searchParams.get("scope")).toBe(SCOPES.join(" "));
		expect(first.searchParams.get("resource")).toBe("https://api.openai.com/v1");
		expect(first.searchParams.get("code_challenge_method")).toBe("S256");
		const back = new URL(buildAuthorizeUrl({ redirectUri: "x", state: "s", nonce: "n", codeChallenge: "c", hostId: "h", returning: { clientId: "oaiapp_1", idToken: "t", email: "e@x" } }));
		expect(back.searchParams.get("client_id")).toBe("oaiapp_1");
		expect(back.searchParams.has("agent_name_hint")).toBe(false);
		expect(back.searchParams.get("id_token_hint")).toBe("t");
	});

	test("callback validation", () => {
		expect(parseCallback("GET", "/favicon.ico", "s").kind).toBe("ignore");
		expect(parseCallback("GET", "/auth/callback?state=wrong&code=c", "s").kind).toBe("ignore");
		expect(parseCallback("GET", "/auth/callback?state=s&error=access_denied", "s")).toEqual({ kind: "error", reason: "cancelled" });
		expect(parseCallback("GET", `/auth/callback?state=s&code=c&client_id=${DYNAMIC_CLIENT_ID}`, "s").kind).toBe("error");
		expect(parseCallback("GET", "/auth/callback?state=s&code=abc&client_id=oaiapp_x", "s")).toEqual({ kind: "code", code: "abc", clientId: "oaiapp_x" });
		expect(parseCallback("GET", "/auth/callback?state=s&code=abc", "s", "oaiapp_saved")).toEqual({ kind: "code", code: "abc", clientId: "oaiapp_saved" });
	});

	test("PKCE challenge encoding matches node's base64url(sha256)", () => {
		const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
		expect(base64UrlFromBytes(bytes)).toBe(Buffer.from(bytes).toString("base64url"));
		const digest = createHash("sha256").update("verifier").digest();
		expect(base64UrlFromBytes(new Uint8Array(digest))).toBe(digest.toString("base64url"));
	});

	test("code exchange carries resource and verifier", () => {
		const body = new URLSearchParams(codeExchangeBody({ clientId: "oaiapp_x", code: "c", verifier: "v", redirectUri: "r" }));
		expect(body.get("grant_type")).toBe("authorization_code");
		expect(body.get("resource")).toBe("https://api.openai.com/v1");
		expect(body.get("code_verifier")).toBe("v");
	});

	test("id token claims", () => {
		const now = Date.now();
		const good = idToken({ iss: "https://auth.openai.com", aud: "oaiapp_x", sub: "u1", exp: now / 1000 + 60, nonce: "n", email: "a@b" });
		expect(verifyIdTokenClaims(good, { clientId: "oaiapp_x", nonce: "n", now })).toEqual({ sub: "u1", email: "a@b" });
		expect(() => verifyIdTokenClaims(good, { clientId: "other", nonce: "n", now })).toThrow();
		expect(() => verifyIdTokenClaims(good, { clientId: "oaiapp_x", nonce: "bad", now })).toThrow();
		expect(() => verifyIdTokenClaims(good, { clientId: "oaiapp_x", subject: "u2", now })).toThrow();
	});

	test("token set: plan permission requires every scope", () => {
		const full = tokenSet({ access_token: "at", refresh_token: "rt", token_type: "Bearer", expires_in: 3600, scope: SCOPES.join(" ") }, undefined, 0);
		expect(planEnabled(full)).toBe(true);
		expect(full.expiresAt).toBe(3_600_000);
		const partial = tokenSet({ refresh_token: "rt", scope: "openid email" });
		expect(planEnabled(partial)).toBe(false);
		expect(() => tokenSet({ access_token: "sk-x", token_type: "bearer", expires_in: 1, scope: SCOPES.join(" "), refresh_token: "r" })).toThrow();
	});

	test("model catalogs", () => {
		expect(parseModelCatalog({ models: [{ slug: "gpt-a", display_name: "GPT A", visibility: "list" }, { slug: "hidden", visibility: "hide" }] })).toEqual([{ id: "gpt-a", name: "GPT A" }]);
		expect(parseModelCatalog({ data: [{ id: "gpt-5" }, { id: "tts-1" }, { id: "gpt-4o-audio" }] }).map((m) => m.id)).toEqual(["gpt-5"]);
	});
});
