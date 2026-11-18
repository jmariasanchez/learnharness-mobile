import { router, useFocusEffect, Link } from "expo-router";
import { useCallback, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { newSession, userMessage, type SessionKind } from "../core/session";
import { PROVIDER_LABEL } from "../platform/engine";
import { deleteSession, listSessions, loadSettings, saveSession, type SessionSummary, type Settings } from "../platform/storage";
import { colors, fonts } from "../ui/theme";

export default function Home() {
	const [sessions, setSessions] = useState<SessionSummary[]>([]);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [goal, setGoal] = useState("");
	const [kind, setKind] = useState<SessionKind>("teach");

	useFocusEffect(
		useCallback(() => {
			void listSessions().then(setSessions);
			void loadSettings().then(setSettings);
		}, []),
	);

	const start = async () => {
		const text = goal.trim();
		if (!text || !settings) return;
		if (settings.provider !== "demo" && !settings.model) {
			Alert.alert("Choose a model", "Open Settings to connect ChatGPT and pick a model.");
			return;
		}
		const s = newSession({
			kind,
			mechanic: settings.mechanic,
			provider: settings.provider,
			model: settings.provider === "demo" ? "demo" : settings.model,
			title: text.length > 60 ? `${text.slice(0, 57)}…` : text,
		});
		s.messages.push(userMessage(text));
		await saveSession(s);
		setGoal("");
		router.push({ pathname: "/session/[id]", params: { id: s.id, autostart: "1" } });
	};

	const remove = (s: SessionSummary) =>
		Alert.alert("Delete session?", s.title, [
			{ text: "Cancel", style: "cancel" },
			{ text: "Delete", style: "destructive", onPress: () => void deleteSession(s.id).then(() => listSessions().then(setSessions)) },
		]);

	return (
		<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={90}>
			<ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
				<Text style={styles.tagline}>An agent harness for learning.</Text>
				<View style={styles.composer}>
					<View style={styles.segment}>
						{(["teach", "practice"] as const).map((k) => (
							<Pressable key={k} testID={`kind-${k}`} onPress={() => setKind(k)} style={[styles.segmentItem, kind === k && styles.segmentOn]}>
								<Text style={[styles.segmentText, kind === k && styles.segmentTextOn]}>{k === "teach" ? "Learn" : "Practice"}</Text>
							</Pressable>
						))}
					</View>
					<TextInput
						testID="goal-input"
						style={styles.goal}
						multiline
						placeholder={kind === "teach" ? "What do you want to understand?" : "What do you want to practice?"}
						placeholderTextColor={colors.faint}
						value={goal}
						onChangeText={setGoal}
					/>
					<View style={styles.composerFooter}>
						<Link href="/settings" asChild>
							<Pressable testID="provider-pill" style={styles.pill}>
								<Text style={styles.pillText} numberOfLines={1}>
									{settings ? `${PROVIDER_LABEL[settings.provider]}${settings.provider !== "demo" && settings.model ? ` · ${settings.model}` : ""}` : "…"}
								</Text>
							</Pressable>
						</Link>
						<Pressable testID="start-session" onPress={start} disabled={!goal.trim()} style={[styles.start, !goal.trim() && { opacity: 0.35 }]}>
							<Text style={styles.startText}>Start</Text>
						</Pressable>
					</View>
				</View>
				<Text style={styles.howto}>
					{kind === "teach"
						? "It measures where your understanding ends, plans a path to your goal, then teaches one reasoning step at a time."
						: "Varied problems that make knowledge come to mind on its own. Hints adapt to your reasoning."}
				</Text>

				{sessions.length > 0 ? <Text style={styles.section}>Sessions</Text> : null}
				{sessions.map((s) => (
					<Pressable
						key={s.id}
						testID={`session-${s.id}`}
						onPress={() => router.push({ pathname: "/session/[id]", params: { id: s.id } })}
						onLongPress={() => remove(s)}
						style={styles.row}
					>
						<Text style={styles.rowKind}>{s.kind === "practice" ? "Practice" : "Learn"}</Text>
						<Text style={styles.rowTitle} numberOfLines={2}>{s.title}</Text>
						<Text style={styles.rowDate}>{new Date(s.updatedAt).toLocaleDateString()}</Text>
					</Pressable>
				))}
				<View style={styles.footer}>
					<Link href="/settings" style={styles.footerLink}>Settings</Link>
				</View>
			</ScrollView>
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	page: { padding: 18, gap: 14, paddingBottom: 60 },
	tagline: { fontFamily: fonts.serif, fontSize: 22, color: colors.ink, marginTop: 4 },
	composer: { backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 12, gap: 10 },
	segment: { flexDirection: "row", backgroundColor: colors.paper, borderRadius: 10, padding: 3, alignSelf: "flex-start" },
	segmentItem: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8 },
	segmentOn: { backgroundColor: colors.card, shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
	segmentText: { fontSize: 14, color: colors.muted, fontWeight: "500" },
	segmentTextOn: { color: colors.ink },
	goal: { minHeight: 90, fontSize: 17, color: colors.ink, textAlignVertical: "top", fontFamily: fonts.serif },
	composerFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
	pill: { flexShrink: 1, backgroundColor: colors.paper, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
	pillText: { fontSize: 13, color: colors.muted },
	start: { backgroundColor: colors.ink, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 9 },
	startText: { color: "#fff", fontWeight: "600", fontSize: 15 },
	howto: { fontSize: 13, color: colors.muted, lineHeight: 19 },
	section: { fontSize: 12, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: colors.faint, marginTop: 12 },
	row: { backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.line, padding: 12, gap: 3 },
	rowKind: { fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", color: colors.accent },
	rowTitle: { fontSize: 16, color: colors.ink },
	rowDate: { fontSize: 12, color: colors.faint },
	footer: { alignItems: "center", marginTop: 20 },
	footerLink: { color: colors.accent, fontSize: 15 },
});
