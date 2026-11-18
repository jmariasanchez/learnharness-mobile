import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { planEnabled, USAGE_URL, type CatalogModel, type ChatGPTAccount } from "../llm/chatgpt-auth";
import type { ReasoningEffort } from "../llm/responses";
import { chatGPTAccessToken, fetchModelCatalog, signInWithChatGPT, signOutChatGPT } from "../platform/chatgpt";
import { getApiKey, getChatGPTAccount, loadSettings, saveSettings, setApiKey, type Provider, type Settings } from "../platform/storage";
import { colors } from "../ui/theme";

const EFFORTS: ReasoningEffort[] = ["low", "medium", "high"];

export default function SettingsScreen() {
	const [settings, setSettings] = useState<Settings | null>(null);
	const [account, setAccount] = useState<ChatGPTAccount | null>(null);
	const [apiKey, setKey] = useState("");
	const [hasKey, setHasKey] = useState(false);
	const [models, setModels] = useState<CatalogModel[]>([]);
	const [busy, setBusy] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);

	useEffect(() => {
		void loadSettings().then(setSettings);
		void getChatGPTAccount().then(setAccount);
		void getApiKey().then((k) => setHasKey(!!k));
	}, []);

	const update = (patch: Partial<Settings>) => {
		if (!settings) return;
		const next = { ...settings, ...patch };
		setSettings(next);
		void saveSettings(next);
	};

	const loadModels = async (provider: Provider) => {
		setBusy("models");
		setMessage(null);
		try {
			const token = provider === "chatgpt" ? await chatGPTAccessToken() : await getApiKey();
			if (!token) throw new Error("No credential saved.");
			const list = await fetchModelCatalog(token);
			setModels(list);
			if (list.length && settings && !list.some((m) => m.id === settings.model)) update({ provider, model: list[0]!.id });
			if (!list.length) setMessage("This account returned no selectable models.");
		} catch (err) {
			setMessage(`Could not load models: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			setBusy(null);
		}
	};

	useEffect(() => {
		if (!settings) return;
		if (settings.provider === "chatgpt" && account && planEnabled(account)) void loadModels("chatgpt");
		if (settings.provider === "apikey" && hasKey) void loadModels("apikey");
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [settings?.provider, account?.accessToken, hasKey]);

	const signIn = async () => {
		setBusy("signin");
		setMessage(null);
		try {
			const acc = await signInWithChatGPT();
			setAccount(acc);
			update({ provider: "chatgpt" });
		} catch (err) {
			setMessage(err instanceof Error ? err.message : String(err));
			setAccount(await getChatGPTAccount());
		} finally {
			setBusy(null);
		}
	};

	const signOut = async () => {
		await signOutChatGPT();
		setAccount(await getChatGPTAccount());
		setModels([]);
	};

	if (!settings) return <ActivityIndicator style={{ marginTop: 40 }} />;
	const connected = !!account && planEnabled(account);

	return (
		<ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
			<Text style={styles.section}>Model provider</Text>
			<View style={styles.group}>
				{(["chatgpt", "apikey", "demo"] as const).map((p) => (
					<Pressable key={p} testID={`provider-${p}`} onPress={() => update({ provider: p, ...(p !== settings.provider ? { model: "" } : {}) })} style={styles.radioRow}>
						<View style={[styles.radio, settings.provider === p && styles.radioOn]} />
						<View style={{ flex: 1 }}>
							<Text style={styles.rowTitle}>{p === "chatgpt" ? "ChatGPT plan" : p === "apikey" ? "OpenAI API key" : "Demo (offline)"}</Text>
							<Text style={styles.rowSub}>
								{p === "chatgpt"
									? "Sign in with ChatGPT. Eligible Plus/Pro plans cover usage."
									: p === "apikey"
										? "Billed to your OpenAI API account."
										: "Scripted walkthrough of the flow. No model is called."}
							</Text>
						</View>
					</Pressable>
				))}
			</View>

			{settings.provider === "chatgpt" ? (
				<View style={styles.group}>
					{connected ? (
						<>
							<Text style={styles.rowTitle}>Connected{account?.email ? ` as ${account.email}` : ""}</Text>
							<View style={styles.buttons}>
								<Pressable onPress={() => void Linking.openURL(USAGE_URL)} style={styles.secondary}>
									<Text style={styles.secondaryText}>Usage</Text>
								</Pressable>
								<Pressable testID="chatgpt-signout" onPress={signOut} style={styles.secondary}>
									<Text style={styles.secondaryText}>Sign out</Text>
								</Pressable>
							</View>
						</>
					) : (
						<Pressable testID="chatgpt-signin" onPress={signIn} disabled={busy === "signin"} style={styles.chatgpt}>
							{busy === "signin" ? <ActivityIndicator color="#fff" /> : <Text style={styles.chatgptText}>Continue with ChatGPT</Text>}
						</Pressable>
					)}
				</View>
			) : null}

			{settings.provider === "apikey" ? (
				<View style={styles.group}>
					<TextInput
						testID="api-key-input"
						style={styles.input}
						placeholder={hasKey ? "Saved. Paste a new key to replace" : "sk-…"}
						placeholderTextColor={colors.faint}
						autoCapitalize="none"
						autoCorrect={false}
						secureTextEntry
						value={apiKey}
						onChangeText={setKey}
					/>
					<View style={styles.buttons}>
						<Pressable
							onPress={async () => {
								if (!apiKey.trim()) return;
								await setApiKey(apiKey.trim());
								setKey("");
								setHasKey(true);
							}}
							style={styles.secondary}
						>
							<Text style={styles.secondaryText}>Save key</Text>
						</Pressable>
						{hasKey ? (
							<Pressable onPress={() => Alert.alert("Remove API key?", "", [{ text: "Cancel" }, { text: "Remove", style: "destructive", onPress: () => void setApiKey(null).then(() => { setHasKey(false); setModels([]); }) }])} style={styles.secondary}>
								<Text style={styles.secondaryText}>Remove</Text>
							</Pressable>
						) : null}
					</View>
				</View>
			) : null}

			{settings.provider !== "demo" ? (
				<>
					<Text style={styles.section}>Model</Text>
					<View style={styles.group}>
						{busy === "models" ? <ActivityIndicator /> : null}
						{models.map((m) => (
							<Pressable key={m.id} testID={`model-${m.id}`} onPress={() => update({ model: m.id })} style={styles.radioRow}>
								<View style={[styles.radio, settings.model === m.id && styles.radioOn]} />
								<Text style={styles.rowTitle}>{m.name}</Text>
							</Pressable>
						))}
						<TextInput
							style={styles.input}
							placeholder="Or type a model id"
							placeholderTextColor={colors.faint}
							autoCapitalize="none"
							autoCorrect={false}
							value={settings.model}
							onChangeText={(t) => update({ model: t.trim() })}
						/>
					</View>
					<Text style={styles.section}>Reasoning effort</Text>
					<View style={[styles.group, styles.buttons]}>
						{EFFORTS.map((e) => (
							<Pressable key={e} onPress={() => update({ reasoningEffort: e })} style={[styles.secondary, settings.reasoningEffort === e && styles.secondaryOn]}>
								<Text style={[styles.secondaryText, settings.reasoningEffort === e && { color: "#fff" }]}>{e}</Text>
							</Pressable>
						))}
					</View>
				</>
			) : null}

			<Text style={styles.section}>Quizzing mechanic</Text>
			<View style={[styles.group, styles.buttons]}>
				{(["choice", "free"] as const).map((m) => (
					<Pressable key={m} testID={`mechanic-${m}`} onPress={() => update({ mechanic: m })} style={[styles.secondary, settings.mechanic === m && styles.secondaryOn]}>
						<Text style={[styles.secondaryText, settings.mechanic === m && { color: "#fff" }]}>{m === "choice" ? "Multiple choice" : "Free recall"}</Text>
					</Pressable>
				))}
			</View>
			<Text style={styles.footnote}>Applies to new sessions. Keys and tokens stay in the device keychain. Model requests go directly to OpenAI.</Text>
			{message ? <Text style={styles.message}>{message}</Text> : null}
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	page: { padding: 16, gap: 8, paddingBottom: 60 },
	section: { fontSize: 12, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: colors.faint, marginTop: 14 },
	group: { backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.line, padding: 12, gap: 10 },
	radioRow: { flexDirection: "row", gap: 12, alignItems: "center" },
	radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colors.faint },
	radioOn: { borderColor: colors.accent, backgroundColor: colors.accent },
	rowTitle: { fontSize: 16, color: colors.ink },
	rowSub: { fontSize: 13, color: colors.muted, marginTop: 1 },
	buttons: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
	secondary: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
	secondaryOn: { backgroundColor: colors.ink, borderColor: colors.ink },
	secondaryText: { color: colors.ink, fontSize: 14 },
	chatgpt: { backgroundColor: "#000", borderRadius: 999, paddingVertical: 13, alignItems: "center" },
	chatgptText: { color: "#fff", fontWeight: "600", fontSize: 16 },
	input: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 10, fontSize: 15, color: colors.ink, backgroundColor: colors.paper },
	footnote: { fontSize: 12, color: colors.muted, marginTop: 10, lineHeight: 17 },
	message: { fontSize: 14, color: colors.bad, marginTop: 6 },
});
