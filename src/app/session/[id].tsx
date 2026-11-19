import { Stack, useLocalSearchParams } from "expo-router";
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { activeProblem, pendingQuestions, phaseOf } from "../../core/session";
import { useSessionController } from "../../platform/useSession";
import { QuestionDock } from "../../ui/QuestionDock";
import { RichText } from "../../ui/RichText";
import { Transcript } from "../../ui/Transcript";
import { colors } from "../../ui/theme";

const PHASE_LABEL = { probe: "Measuring", plan: "Planning", teach: "Teaching", practice: "Practice" } as const;
const AGENT_LABEL: Record<string, string> = { prober: "Measuring", teacher: "Teaching", practice: "Practice" };

export default function SessionScreen() {
	const { id, autostart } = useLocalSearchParams<{ id: string; autostart?: string }>();
	const ctl = useSessionController(id, autostart === "1");
	const [draft, setDraft] = useState("");
	const scroll = useRef<ScrollViewInstance>(null);
	const insets = useSafeAreaInsets();
	const s = ctl.session;

	const pending = useMemo(() => (s && !ctl.running ? pendingQuestions(s.messages) : []), [s, ctl.running]);
	const problem = useMemo(() => (s ? activeProblem(s.messages) : null), [s]);
	const hideCalls = useMemo(() => new Set(pending.map((p) => p.id)), [pending]);
	const phase = s ? phaseOf(s) : "probe";
	const current = pending[0];
	const practiceIdle = s?.kind === "practice" && !problem && !ctl.running && s.messages.some((m) => m.role === "assistant");

	if (!s) {
		return (
			<View style={styles.center}>
				<ActivityIndicator />
			</View>
		);
	}

	const sendDraft = () => {
		const text = draft.trim();
		if (!text || ctl.running) return;
		setDraft("");
		Keyboard.dismiss();
		if (problem) ctl.submitThinking(text);
		else ctl.send(text);
	};

	return (
		<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={Platform.OS === "ios" ? 90 : 0}>
			<Stack.Screen options={{ title: PHASE_LABEL[phase] }} />
			<ScrollView
				ref={scroll}
				testID="transcript"
				contentContainerStyle={styles.transcript}
				onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
				keyboardShouldPersistTaps="handled"
			>
				<Text style={styles.title}>{s.title}</Text>
				<Transcript messages={s.messages} hideCalls={hideCalls} />
				{ctl.running ? (
					<View style={styles.live} testID="live">
						<View style={styles.liveHeader}>
							<ActivityIndicator size="small" color={colors.muted} />
							<Text style={styles.liveLabel}>
								{ctl.live.toolName ? `${AGENT_LABEL[ctl.live.agent] ?? "Working"} · preparing ${ctl.live.toolName.replace(/_/g, " ")}` : ctl.live.reasoning && !ctl.live.text ? "Thinking…" : AGENT_LABEL[ctl.live.agent] ?? "Working"}
							</Text>
						</View>
						{ctl.live.reasoning && !ctl.live.text ? <Text style={styles.reasoning} numberOfLines={4}>{ctl.live.reasoning}</Text> : null}
						{ctl.live.text ? <RichText text={ctl.live.text} streaming /> : null}
					</View>
				) : null}
				{ctl.error ? (
					<View style={styles.error} testID="turn-error">
						<Text style={styles.errorText}>{ctl.error}</Text>
						<Pressable onPress={ctl.retry} style={styles.retry}>
							<Text style={styles.retryText}>Retry</Text>
						</Pressable>
					</View>
				) : null}
			</ScrollView>

			<View style={{ paddingBottom: Math.max(insets.bottom, 8), backgroundColor: colors.card }}>
				{current ? (
					<QuestionDock key={current.id} call={current} onAnswer={(a) => ctl.answer(current, a)} position={{ index: 1, total: pending.length }} />
				) : (
					<View style={styles.composer}>
						{practiceIdle ? (
							<Pressable testID="next-problem" onPress={ctl.nextProblem} style={styles.chip}>
								<Text style={styles.chipText}>Next problem →</Text>
							</Pressable>
						) : null}
						{problem && !ctl.running ? (
							<Pressable testID="dismiss-problem" onPress={ctl.dismissProblem}>
								<Text style={styles.dismiss}>Dismiss problem</Text>
							</Pressable>
						) : null}
						<View style={styles.inputRow}>
							<TextInput
								testID="composer-input"
								style={styles.input}
								multiline
								placeholder={problem ? "Your thinking: work, ask for a hint, or give an answer" : "Reply"}
								placeholderTextColor={colors.faint}
								value={draft}
								onChangeText={setDraft}
							/>
							{ctl.running ? (
								<Pressable testID="stop" onPress={ctl.stop} style={[styles.send, { backgroundColor: colors.bad }]}>
									<Text style={styles.sendText}>■</Text>
								</Pressable>
							) : (
								<Pressable testID="send" onPress={sendDraft} disabled={!draft.trim()} style={[styles.send, !draft.trim() && { opacity: 0.35 }]}>
									<Text style={styles.sendText}>↑</Text>
								</Pressable>
							)}
						</View>
					</View>
				)}
			</View>
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	center: { flex: 1, alignItems: "center", justifyContent: "center" },
	transcript: { padding: 16, gap: 14, paddingBottom: 30 },
	title: { fontSize: 13, color: colors.faint, marginBottom: 2 },
	live: { gap: 8 },
	liveHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
	liveLabel: { fontSize: 13, color: colors.muted },
	reasoning: { fontSize: 13, color: colors.faint, fontStyle: "italic" },
	error: { backgroundColor: colors.badSoft, borderRadius: 10, padding: 12, gap: 8 },
	errorText: { color: colors.bad, fontSize: 14 },
	retry: { alignSelf: "flex-start", backgroundColor: colors.card, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
	retryText: { color: colors.ink, fontWeight: "600" },
	composer: { borderTopWidth: 1, borderColor: colors.line, padding: 10, gap: 8 },
	chip: { alignSelf: "flex-start", backgroundColor: colors.accentSoft, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
	chipText: { color: colors.accent, fontWeight: "600" },
	dismiss: { fontSize: 13, color: colors.muted, textDecorationLine: "underline" },
	inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
	input: { flex: 1, maxHeight: 140, minHeight: 42, borderWidth: 1, borderColor: colors.line, borderRadius: 20, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10, fontSize: 16, color: colors.ink, backgroundColor: colors.paper },
	send: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.ink, alignItems: "center", justifyContent: "center" },
	sendText: { color: "#fff", fontSize: 18, fontWeight: "700" },
});
