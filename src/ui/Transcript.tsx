/**
 * Transcript projection: native messages → learner-visible items (upstream
 * projectView idea). Tool-result bookkeeping, markers and placeholders are
 * folded into cards instead of shown raw.
 */
import { Pressable, StyleSheet, Text, View } from "react-native";
import { memo, useState } from "react";
import { derivePlanStatuses, nodeStatus, type PlanTree } from "../core/plan";
import type { QuestionAnswerData } from "../core/questions";
import { resultsById, taggedNodeIds, type Message, type ToolCallBlock } from "../core/session";
import { AnsweredCard } from "./QuestionDock";
import { RichText } from "./RichText";
import { colors } from "./theme";

const QUESTION = new Set(["quiz", "explain", "probe", "recall", "ask_user_question"]);

export const Transcript = memo(TranscriptImpl);

function TranscriptImpl({ messages, hideCalls }: { messages: readonly Message[]; hideCalls: ReadonlySet<string> }) {
	const results = resultsById(messages);
	const items: React.ReactNode[] = [];
	const concluded = new Map<string, Record<string, unknown>>();
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		for (const b of m.content) if (b.type === "toolCall" && b.name === "conclude") concluded.set(b.id, b.arguments);
	}
	messages.forEach((m, i) => {
		if (m.role === "user") {
			items.push(
				<View key={m.id} style={styles.userRow}>
					<View style={styles.userBubble}>
						<Text selectable style={styles.userText}>{m.text}</Text>
					</View>
				</View>,
			);
		} else if (m.role === "marker") {
			if (m.kind === "probe-handoff") items.push(<Divider key={m.id} label="Planning" />);
			else if (m.kind === "practice-next") items.push(<Divider key={m.id} label="Next problem" />);
			else if (m.kind === "practice-thinking") {
				const text = (m.details as { text?: string } | undefined)?.text ?? m.content;
				items.push(
					<View key={m.id} style={styles.userRow}>
						<View style={[styles.userBubble, styles.thinkingBubble]}>
							<Text style={styles.thinkingLabel}>Your thinking</Text>
							<Text selectable style={styles.userText}>{text}</Text>
						</View>
					</View>,
				);
			}
		} else if (m.role === "assistant") {
			m.content.forEach((b, bi) => {
				const key = `${m.id}_${bi}`;
				if (b.type === "text" && b.text.trim()) items.push(<View key={key} style={styles.prose}><RichText text={b.text} /></View>);
				if (b.type !== "toolCall") return;
				const result = results.get(b.id);
				if (QUESTION.has(b.name)) {
					if (result && !result.isError && result.details) items.push(<AnsweredCard key={key} call={b} answer={result.details as QuestionAnswerData} />);
					else if (!result && !hideCalls.has(b.id) && m.stopReason === "aborted") items.push(<Note key={key} text="Question interrupted." />);
				} else if (b.name === "probe_done" && result && !result.isError) {
					items.push(<AssessmentCard key={key} call={b} />);
				} else if (b.name === "plan_init" && result && !result.isError) {
					const tree = (result.details as { tree?: PlanTree } | undefined)?.tree;
					if (tree) items.push(<PlanCard key={key} tree={tree} tagged={taggedNodeIds(messages.slice(0, i + 1))} />);
				} else if (b.name === "problem" && result && !result.isError) {
					items.push(<ProblemCard key={key} call={b} concluded={findConclusion(messages, b.id, concluded)} />);
				}
			});
			if (m.stopReason === "error" && m.error) items.push(<Note key={`${m.id}_err`} text={m.error} tone="bad" />);
		}
	});
	return <View style={{ gap: 14 }}>{items}</View>;
}

function findConclusion(messages: readonly Message[], problemId: string, concludes: Map<string, Record<string, unknown>>) {
	let seen = false;
	const results = resultsById(messages);
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		for (const b of m.content) {
			if (b.type !== "toolCall") continue;
			if (b.id === problemId) seen = true;
			else if (seen && b.name === "conclude" && results.get(b.id)?.isError === false) return concludes.get(b.id) ?? {};
		}
	}
	return null;
}

function Divider({ label }: { label: string }) {
	return (
		<View style={styles.divider}>
			<View style={styles.rule} />
			<Text style={styles.dividerText}>{label}</Text>
			<View style={styles.rule} />
		</View>
	);
}

function Note({ text, tone }: { text: string; tone?: "bad" }) {
	return <Text style={[styles.note, tone === "bad" && { color: colors.bad }]}>{text}</Text>;
}

function AssessmentCard({ call }: { call: ToolCallBlock }) {
	const a = (call.arguments as { assessment?: { strands?: Array<{ strand: string; assessment: string }>; summary?: string } }).assessment;
	return (
		<View style={styles.card} testID="assessment-card">
			<Text style={styles.cardLabel}>Where you stand</Text>
			{a?.summary ? <RichText text={a.summary} theme={{ fontSize: 15 }} /> : null}
			{(a?.strands ?? []).map((s, i) => (
				<View key={i} style={styles.strand}>
					<Text style={styles.strandName}>{s.strand}</Text>
					<RichText text={s.assessment} theme={{ fontSize: 14, ink: colors.muted }} />
				</View>
			))}
		</View>
	);
}

function PlanCard({ tree, tagged }: { tree: PlanTree; tagged: string[] }) {
	const statuses = derivePlanStatuses(tree, tagged);
	const order = topoOrder(tree);
	const title = new Map(tree.nodes.map((n) => [n.id, n.title]));
	return (
		<View style={styles.card} testID="plan-card">
			<Text style={styles.cardLabel}>The plan</Text>
			{order.map((id, i) => {
				const status = nodeStatus(statuses, id);
				const reqs = tree.edges.filter((e) => e.to === id).map((e) => e.from);
				const onlyPrev = reqs.length === 1 && reqs[0] === order[i - 1];
				return (
					<View key={id} style={styles.planRow} testID={`plan-node-${id}`}>
						<View style={styles.planRail}>
							<View style={[styles.planDot, status === "current" && styles.planDotCurrent, status === "visited" && styles.planDotVisited]}>
								{status === "visited" ? <Text style={styles.planCheck}>✓</Text> : null}
							</View>
							{i < order.length - 1 ? <View style={styles.planLine} /> : null}
						</View>
						<View style={styles.planBody}>
							<Text style={[styles.planTitle, status === "current" && { color: colors.accent, fontWeight: "600" }, status === "visited" && { color: colors.muted }]}>
								{title.get(id)}
							</Text>
							{reqs.length && !onlyPrev ? <Text style={styles.planReq}>after {reqs.map((r) => title.get(r)).join(", ")}</Text> : null}
						</View>
					</View>
				);
			})}
		</View>
	);
}

/** Kahn order, ties broken by declaration order, so the list reads as a path. */
function topoOrder(tree: PlanTree): string[] {
	const indeg = new Map(tree.nodes.map((n) => [n.id, 0]));
	for (const e of tree.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
	const out: string[] = [];
	const ready = tree.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
	while (ready.length) {
		const id = ready.shift()!;
		out.push(id);
		for (const e of tree.edges) {
			if (e.from !== id) continue;
			const d = (indeg.get(e.to) ?? 0) - 1;
			indeg.set(e.to, d);
			if (d === 0) ready.push(e.to);
		}
	}
	return out.length === tree.nodes.length ? out : tree.nodes.map((n) => n.id);
}

function ProblemCard({ call, concluded }: { call: ToolCallBlock; concluded: Record<string, unknown> | null }) {
	const [showSolution, setShowSolution] = useState(true);
	const args = call.arguments as { statement?: string; mode?: string; modelSolution?: string };
	const outcome = concluded?.outcome as string | undefined;
	return (
		<View style={[styles.card, styles.problem]} testID="problem-card">
			<View style={styles.problemHeader}>
				<Text style={styles.cardLabel}>Problem{args.mode ? ` · ${args.mode}` : ""}</Text>
				{outcome ? <Text style={[styles.outcome, outcome === "solved" ? { color: colors.good } : outcome === "dismissed" ? undefined : { color: colors.bad }]}>{outcome}</Text> : null}
			</View>
			<RichText text={args.statement ?? ""} theme={{ fontSize: 17 }} />
			{concluded ? (
				<View style={styles.solution}>
					{typeof concluded.verdict === "string" ? <RichText text={concluded.verdict} theme={{ fontSize: 14, ink: colors.muted }} /> : null}
					{outcome !== "dismissed" ? (
						<Pressable onPress={() => setShowSolution(!showSolution)}>
							<Text style={styles.solutionToggle}>{showSolution ? "Hide solution" : "Show solution"}</Text>
						</Pressable>
					) : null}
					{showSolution && outcome !== "dismissed" ? <RichText text={args.modelSolution ?? ""} theme={{ fontSize: 15 }} /> : null}
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	userRow: { alignItems: "flex-end" },
	userBubble: { maxWidth: "82%", backgroundColor: colors.ink, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 14, paddingVertical: 9 },
	userText: { color: "#fff", fontSize: 15, lineHeight: 21 },
	thinkingBubble: { backgroundColor: "#3a3934" },
	thinkingLabel: { color: "#cfcac0", fontSize: 11, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 2 },
	prose: { paddingHorizontal: 2 },
	divider: { flexDirection: "row", alignItems: "center", gap: 10, marginVertical: 4 },
	rule: { flex: 1, height: 1, backgroundColor: colors.line },
	dividerText: { fontSize: 11, letterSpacing: 1, textTransform: "uppercase", color: colors.faint, fontWeight: "600" },
	note: { fontSize: 13, color: colors.muted, fontStyle: "italic" },
	card: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, gap: 8 },
	cardLabel: { fontSize: 11, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: colors.accent },
	strand: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 6, gap: 2 },
	strandName: { fontSize: 14, fontWeight: "600", color: colors.ink },
	problem: { borderColor: colors.accent },
	problemHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
	outcome: { fontSize: 12, fontWeight: "600", color: colors.muted },
	solution: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 8, gap: 6 },
	solutionToggle: { fontSize: 13, color: colors.accent, fontWeight: "600" },
	planRow: { flexDirection: "row", gap: 10 },
	planRail: { width: 18, alignItems: "center" },
	planDot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: colors.faint, backgroundColor: colors.card, marginTop: 3, alignItems: "center", justifyContent: "center" },
	planDotCurrent: { borderColor: colors.accent, backgroundColor: colors.accent },
	planDotVisited: { borderColor: colors.good, backgroundColor: colors.good },
	planCheck: { color: "#fff", fontSize: 9, fontWeight: "800", lineHeight: 11 },
	planLine: { flex: 1, width: 2, backgroundColor: colors.line, marginVertical: 2, minHeight: 10 },
	planBody: { flex: 1, paddingBottom: 12 },
	planTitle: { fontSize: 16, color: colors.ink, lineHeight: 22 },
	planReq: { fontSize: 12, color: colors.faint, marginTop: 1 },
});
