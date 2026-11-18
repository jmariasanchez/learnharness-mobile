/**
 * Local persistence: sessions + preferences in AsyncStorage, credentials
 * (OpenAI API key, ChatGPT tokens, host id) in the OS keychain / keystore
 * via expo-secure-store. Mirrors the desktop split of chats/settings vs
 * a separate auth file.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import type { Session } from "../core/session";
import type { ChatGPTAccount } from "../llm/chatgpt-auth";
import type { ReasoningEffort } from "../llm/responses";

const SESSION_INDEX = "lh.sessions.index";
const sessionKey = (id: string) => `lh.session.${id}`;
const SETTINGS_KEY = "lh.settings";

export type Provider = "chatgpt" | "apikey" | "demo";

export interface Settings {
	provider: Provider;
	model: string;
	reasoningEffort: ReasoningEffort;
	mechanic: "choice" | "free";
}

export const DEFAULT_SETTINGS: Settings = {
	provider: "demo",
	model: "",
	reasoningEffort: "medium",
	mechanic: "choice",
};

export interface SessionSummary {
	id: string;
	title: string;
	kind: Session["kind"];
	updatedAt: number;
}

export async function loadSettings(): Promise<Settings> {
	const raw = await AsyncStorage.getItem(SETTINGS_KEY);
	if (!raw) return DEFAULT_SETTINGS;
	try {
		return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export async function saveSettings(settings: Settings): Promise<void> {
	await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function listSessions(): Promise<SessionSummary[]> {
	const raw = await AsyncStorage.getItem(SESSION_INDEX);
	const list = raw ? (JSON.parse(raw) as SessionSummary[]) : [];
	return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadSession(id: string): Promise<Session | null> {
	const raw = await AsyncStorage.getItem(sessionKey(id));
	return raw ? (JSON.parse(raw) as Session) : null;
}

let writeChain: Promise<unknown> = Promise.resolve();
/** Serialized writes: the newest record always lands last. */
export function saveSession(session: Session): Promise<void> {
	const run = async () => {
		await AsyncStorage.setItem(sessionKey(session.id), JSON.stringify(session));
		const list = (await listSessions()).filter((s) => s.id !== session.id);
		list.push({ id: session.id, title: session.title, kind: session.kind, updatedAt: session.updatedAt });
		await AsyncStorage.setItem(SESSION_INDEX, JSON.stringify(list));
	};
	const next = writeChain.then(run, run);
	writeChain = next.catch(() => {});
	return next;
}

export async function deleteSession(id: string): Promise<void> {
	await AsyncStorage.removeItem(sessionKey(id));
	const list = (await listSessions()).filter((s) => s.id !== id);
	await AsyncStorage.setItem(SESSION_INDEX, JSON.stringify(list));
}

// ─── secure credentials ─────────────────────────────────────────────────────

const API_KEY = "lh.openai.apiKey";
const CHATGPT = "lh.chatgpt.account";
const HOST_ID = "lh.chatgpt.hostId";
const secureOpts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export const getApiKey = () => SecureStore.getItemAsync(API_KEY, secureOpts);
export const setApiKey = (key: string | null) =>
	key ? SecureStore.setItemAsync(API_KEY, key, secureOpts) : SecureStore.deleteItemAsync(API_KEY, secureOpts);

export async function getChatGPTAccount(): Promise<ChatGPTAccount | null> {
	const raw = await SecureStore.getItemAsync(CHATGPT, secureOpts);
	if (!raw) return null;
	try {
		return JSON.parse(raw) as ChatGPTAccount;
	} catch {
		return null;
	}
}
export const setChatGPTAccount = (account: ChatGPTAccount | null) =>
	account
		? SecureStore.setItemAsync(CHATGPT, JSON.stringify(account), secureOpts)
		: SecureStore.deleteItemAsync(CHATGPT, secureOpts);

/** Stable per-installation ext_agent_host_id (urn:uuid:…), created once. */
export async function getHostId(makeUuid: () => string): Promise<string> {
	const existing = await SecureStore.getItemAsync(HOST_ID, secureOpts);
	if (existing) return existing;
	const id = `urn:uuid:${makeUuid()}`;
	await SecureStore.setItemAsync(HOST_ID, id, secureOpts);
	return id;
}
