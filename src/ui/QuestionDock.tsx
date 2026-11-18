/**
 * The question dock: one pending question at a time.
 *  - quiz/probe: shuffled options, automatic "I don't know", confidence
 *    stops (0/30/50/70/90/100), optional thinking field; graded on device
 *  - explain/recall: free-text answer graded by the model against its
 *    committed answer (shown on submit)
 *  - ask_user_question: options + "Other", or free text; ungraded
 *  - reveal law: a teach-phase CHECK arrives collapsed behind
 *    "Check your understanding" with a thinking-while-reading field;
 *    predictions arrive open.
 */
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
	CONFIDENCE_STOPS,
	DEFAULT_CONFIDENCE_INDEX,
	isCorrect,
	normalizeOptions,
	questionKindOf,
	questionNeedsReveal,
	resolveCorrect,
	shuffleOptions,
	type QuestionAnswerData,
	type QuizQuestionType,
} from "../core/questions";
import type { ToolCallBlock } from "../core/session";
import { RichText } from "./RichText";
import { colors, fonts } from "./theme";

interface Props {
	call: ToolCallBlock;
	onAnswer: (data: QuestionAnswerData) => void;
	position?: { index: number; total: number };
}

const TOOL_LABEL: Record<string, string> = {
	probe: "Probe",
	recall: "Recall",
	quiz: "Quiz",
	explain: "Explain",
	ask_user_question: "Question",
};

export function QuestionDock({ call, onAnswer, position }: Props) {
	const kind = questionKindOf(call.name);
	const input = call.arguments as Record<string, unknown>;
	const questionType = (typeof input.type === "string" ? input.type.replace(/[^a-z]/g, "") : undefined) as QuizQuestionType | undefined;
	const needsReveal = questionNeedsReveal(call.name, input);
	const [revealed, setRevealed] = useState(!needsReveal);
	const [selected, setSelected] = useState<Set<number>>(new Set());
	const [dontKnow, setDontKnow] = useState(false);
	const [otherSelected, setOtherSelected] = useState(false);
	const [other, setOther] = useState("");
	const [text, setText] = useState("");
	const [thinking, setThinking] = useState("");
	const [readingThinking, setReadingThinking] = useState("");
	const [confIdx, setConfIdx] = useState(DEFAULT_CONFIDENCE_INDEX);
	const multi = input.multiSelect === true;

	const options = useMemo(() => {
		const normalized = normalizeOptions(input.options as never);
		return kind === "quiz" ? shuffleOptions(normalized, call.id) : normalized;
	}, [call.id]);
	const hasOptions = options.length > 0;
	const freeText = kind === "explain" || (kind === "ask" && !hasOptions);

	const toggle = (i: number) => {
		setDontKnow(false);
		if (!multi) setOtherSelected(false);
		setSelected((prev) => {
			const next = new Set(multi ? prev : []);
			if (prev.has(i) && multi) next.delete(i);
			else next.add(i);
			return next;
		});
	};

	const ready = freeText
		? text.trim().length > 0 || (kind === "explain" && dontKnow)
		: dontKnow || selected.size > 0 || (otherSelected && other.trim().length > 0);

	const submit = () => {
		const answers = [...selected].sort((a, b) => a - b).map((i) => ({ index: i, label: options[i - 1]!.label, value: options[i - 1]!.value }));
		const base: QuestionAnswerData = {
			kind,
			tool: call.name,
			...(questionType === "predict" || questionType === "check" ? { questionType } : {}),
			questionText: String(input.question ?? ""),
			...(hasOptions ? { options: options.map((o, i) => ({ index: i + 1, label: o.label })) } : {}),
			dontKnow,
			answers: dontKnow ? [] : answers,
			...(thinking.trim() ? { thinking: thinking.trim() } : {}),
			...(readingThinking.trim() ? { readingThinking: readingThinking.trim() } : {}),
			answeredAt: new Date().toISOString(),
		};
		if (kind === "quiz") {
			const correctIndices = resolveCorrect(input.correctAnswer as string | string[], options);
			onAnswer({
				...base,
				correct: !dontKnow && isCorrect(answers.map((a) => a.index), correctIndices),
				correctIndices,
				...(typeof input.explanation === "string" ? { explanation: input.explanation } : {}),
				...(dontKnow ? {} : { confidence: CONFIDENCE_STOPS[confIdx] }),
			});
		} else if (kind === "explain") {
			onAnswer({ ...base, ...(dontKnow ? {} : { text: text.trim() }), committed: String(input.correctAnswer ?? "") });
		} else {
			onAnswer({ ...base, ...(freeText ? { text: text.trim() } : {}), ...(otherSelected && other.trim() ? { other: other.trim() } : {}) });
		}
	};

	if (!revealed) {
		return (
			<View style={styles.dock} testID="question-dock-collapsed">
				<Text style={styles.readingLabel}>Thinking while reading (optional)</Text>
				<TextInput
					testID="reading-thinking"
					style={[styles.input, styles.thinking]}
					multiline
					placeholder="What were you thinking as you read?"
					placeholderTextColor={colors.faint}
					value={readingThinking}
					onChangeText={setReadingThinking}
				/>
				<Pressable testID="reveal-check" style={styles.primary} onPress={() => setRevealed(true)}>
					<Text style={styles.primaryText}>Check your understanding</Text>
				</Pressable>
			</View>
		);
	}

	return (
		<View style={styles.dock} testID="question-dock">
			<View style={styles.header}>
				<Text style={styles.badge}>
					{questionType === "predict" ? "Predict" : questionType === "check" ? "Check" : TOOL_LABEL[call.name] ?? "Question"}
				</Text>
				{position && position.total > 1 ? <Text style={styles.count}>{`${position.index} of ${position.total}`}</Text> : null}
			</View>
			<RichText text={String(input.question ?? "")} theme={{ fontSize: 17 }} />
			{typeof input.details === "string" && input.details ? <RichText text={input.details} theme={{ fontSize: 14, ink: colors.muted }} /> : null}

			{hasOptions && kind !== "explain"
				? options.map((o, i) => {
						const idx = i + 1;
						const on = selected.has(idx);
						return (
							<Pressable key={o.value} testID={`option-${idx}`} onPress={() => toggle(idx)} style={[styles.option, on && styles.optionOn]}>
								<Text style={[styles.optionKey, on && styles.optionKeyOn]}>{idx}</Text>
								<View style={{ flex: 1 }}>
									<RichText text={o.label} theme={{ fontSize: 16, serif: false }} />
									{o.description ? <Text style={styles.optionDesc}>{o.description}</Text> : null}
								</View>
							</Pressable>
						);
					})
				: null}

			{kind === "ask" && hasOptions ? (
				<Pressable testID="option-other" onPress={() => { setOtherSelected(!otherSelected); if (!multi) setSelected(new Set()); }} style={[styles.option, otherSelected && styles.optionOn]}>
					<Text style={[styles.optionKey, otherSelected && styles.optionKeyOn]}>+</Text>
					<Text style={styles.optionPlain}>Other…</Text>
				</Pressable>
			) : null}
			{otherSelected ? (
				<TextInput style={styles.input} placeholder="Your answer" placeholderTextColor={colors.faint} value={other} onChangeText={setOther} />
			) : null}

			{kind !== "ask" ? (
				<Pressable testID="option-dont-know" onPress={() => { setDontKnow(!dontKnow); setSelected(new Set()); }} style={[styles.option, styles.dontKnow, dontKnow && styles.optionOn]}>
					<Text style={[styles.optionKey, dontKnow && styles.optionKeyOn]}>?</Text>
					<Text style={[styles.optionPlain, { fontFamily: fonts.mono, fontSize: 14 }]}>I don't know</Text>
				</Pressable>
			) : null}

			{freeText && !dontKnow ? (
				<TextInput
					testID="free-answer"
					style={[styles.input, styles.answer]}
					multiline
					placeholder={kind === "explain" ? "Explain it in your own words" : "Your answer"}
					placeholderTextColor={colors.faint}
					value={text}
					onChangeText={setText}
				/>
			) : null}

			{kind === "quiz" && !dontKnow ? (
				<View style={styles.confRow} testID="confidence">
					<Text style={styles.confLabel}>Confidence</Text>
					<View style={styles.confStops}>
						{CONFIDENCE_STOPS.map((stop, i) => (
							<Pressable key={stop} testID={`confidence-${stop}`} onPress={() => setConfIdx(i)} style={[styles.confStop, i === confIdx && styles.confStopOn]}>
								<Text style={[styles.confText, i === confIdx && styles.confTextOn]}>{stop}%</Text>
							</Pressable>
						))}
					</View>
				</View>
			) : null}

			{kind !== "ask" ? (
				<TextInput
					testID="thinking"
					style={[styles.input, styles.thinking]}
					multiline
					placeholder="Thinking (optional): reason out loud"
					placeholderTextColor={colors.faint}
					value={thinking}
					onChangeText={setThinking}
				/>
			) : null}

			<Pressable testID="submit-answer" disabled={!ready} onPress={submit} style={[styles.primary, !ready && styles.disabled]}>
				<Text style={styles.primaryText}>Submit</Text>
			</Pressable>
		</View>
	);
}

/** The answered card in the transcript. */
export function AnsweredCard({ call, answer }: { call: ToolCallBlock; answer: QuestionAnswerData }) {
	const input = call.arguments as Record<string, unknown>;
	const verdict = answer.dismissed ? "Dismissed" : answer.dontKnow ? "Didn't know" : answer.correct === true ? "Correct" : answer.correct === false ? "Incorrect" : null;
	const tone = answer.correct === true ? styles.good : answer.correct === false || answer.dontKnow ? styles.bad : null;
	const label = answer.questionType === "predict" ? "Prediction" : answer.questionType === "check" ? "Check" : TOOL_LABEL[call.name] ?? "Question";
	const correct = new Set(answer.correctIndices ?? []);
	return (
		<View style={styles.answered} testID="answered-card">
			<View style={styles.header}>
				<Text style={styles.badge}>{label}</Text>
				{verdict ? <Text style={[styles.verdict, tone]}>{verdict}{answer.confidence !== undefined ? ` · ${answer.confidence}% sure` : ""}</Text> : null}
			</View>
			<RichText text={String(input.question ?? answer.questionText)} theme={{ fontSize: 15 }} />
			{answer.options && answer.kind === "quiz"
				? answer.options.map((o) => {
						const picked = answer.answers.some((a) => a.index === o.index);
						return (
							<View key={o.index} style={[styles.reviewOption, correct.has(o.index) && styles.reviewCorrect, picked && !correct.has(o.index) && styles.reviewWrong]}>
								<Text style={styles.reviewMark}>{correct.has(o.index) ? "✓" : picked ? "✗" : " "}</Text>
								<View style={{ flex: 1 }}>
									<RichText text={o.label} theme={{ fontSize: 14, serif: false }} />
								</View>
							</View>
						);
					})
				: null}
			{answer.kind === "ask" ? <Text style={styles.yours}>{[...answer.answers.map((a) => a.label), answer.other, answer.text].filter(Boolean).join(", ")}</Text> : null}
			{answer.kind === "explain" && answer.text ? <Text style={styles.yours}>{answer.text}</Text> : null}
			{answer.thinking ? <Text style={styles.thinkingEcho}>{`Thinking: ${answer.thinking}`}</Text> : null}
			{answer.explanation ? (
				<View style={styles.explanation}>
					<RichText text={answer.explanation} theme={{ fontSize: 14 }} />
				</View>
			) : null}
			{answer.committed ? (
				<View style={styles.explanation}>
					<Text style={styles.committedLabel}>Committed answer</Text>
					<RichText text={answer.committed} theme={{ fontSize: 14 }} />
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	dock: { backgroundColor: colors.card, borderTopWidth: 1, borderColor: colors.line, padding: 14, gap: 10 },
	header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
	badge: { fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: colors.accent },
	count: { fontSize: 12, color: colors.muted },
	option: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderColor: colors.line, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10, backgroundColor: colors.paper },
	optionOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
	optionKey: { width: 22, height: 22, borderRadius: 11, textAlign: "center", lineHeight: 22, fontSize: 12, fontWeight: "600", color: colors.muted, backgroundColor: colors.line, overflow: "hidden" },
	optionKeyOn: { color: "#fff", backgroundColor: colors.accent },
	optionPlain: { fontSize: 16, color: colors.ink, flex: 1 },
	optionDesc: { fontSize: 13, color: colors.muted, marginTop: 2 },
	dontKnow: { backgroundColor: "transparent" },
	input: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 10, fontSize: 15, color: colors.ink, backgroundColor: colors.paper },
	answer: { minHeight: 80, textAlignVertical: "top" },
	thinking: { minHeight: 56, textAlignVertical: "top", fontSize: 14 },
	readingLabel: { fontSize: 12, color: colors.muted },
	confRow: { gap: 6 },
	confLabel: { fontSize: 12, color: colors.muted },
	confStops: { flexDirection: "row", gap: 6 },
	confStop: { flex: 1, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: colors.line, alignItems: "center" },
	confStopOn: { backgroundColor: colors.ink, borderColor: colors.ink },
	confText: { fontSize: 12, color: colors.muted, fontVariant: ["tabular-nums"] },
	confTextOn: { color: "#fff", fontWeight: "600" },
	primary: { backgroundColor: colors.ink, borderRadius: 12, paddingVertical: 13, alignItems: "center" },
	primaryText: { color: "#fff", fontSize: 16, fontWeight: "600" },
	disabled: { opacity: 0.35 },
	answered: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, gap: 8 },
	verdict: { fontSize: 12, fontWeight: "600", color: colors.muted },
	good: { color: colors.good },
	bad: { color: colors.bad },
	reviewOption: { flexDirection: "row", gap: 8, alignItems: "center", borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
	reviewCorrect: { backgroundColor: colors.goodSoft },
	reviewWrong: { backgroundColor: colors.badSoft },
	reviewMark: { width: 14, fontSize: 13, color: colors.muted },
	yours: { fontSize: 15, color: colors.ink, fontStyle: "italic" },
	thinkingEcho: { fontSize: 13, color: colors.muted },
	explanation: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 8, gap: 4 },
	committedLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: colors.muted },
});
