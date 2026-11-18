/**
 * The session record and its transcript. Provider-neutral, like the
 * desktop's native pi messages: the record IS the agent state, and every
 * turn rebuilds the model context from it.
 */
import { CONCLUDE_ACK_TEXT, HANDOFF_TEXT, NEXT_PROBLEM_TEXT, THINKING_LABEL } from "./contracts";
import type { PlanTree } from "./plan";
import { QUESTION_TOOLS, type QuestionAnswerData, compactAnswerForModel } from "./questions";

export type SessionKind = "teach" | "practice";
export type QuizMechanic = "choice" | "free";

export interface TextBlock {
	type: "text";
	text: string;
	/** Raw Responses `message` output item, replayed verbatim. */
	raw?: Record<string, unknown>;
}
export interface ToolCallBlock {
	type: "toolCall";
	/** The Responses call_id. */
	id: string;
	name: string;
	arguments: Record<string, unknown>;
	/** Raw `function_call` output item, replayed verbatim. */
	raw?: Record<string, unknown>;
}
export interface ReasoningBlock {
	type: "reasoning";
	summary: string;
	raw?: Record<string, unknown>;
}
export type AssistantBlock = TextBlock | ToolCallBlock | ReasoningBlock;

export interface UserMessage {
	role: "user";
	id: string;
	text: string;
	ts: number;
}
export interface AssistantMessage {
	role: "assistant";
	id: string;
	content: AssistantBlock[];
	stopReason: "stop" | "toolUse" | "error" | "aborted";
	error?: string;
	model?: string;
	ts: number;
}
export interface ToolResultMessage {
	role: "toolResult";
	id: string;
	toolCallId: string;
	toolName: string;
	text: string;
	isError: boolean;
	details?: unknown;
	ts: number;
}
export type MarkerKind = "probe-handoff" | "practice-thinking" | "practice-next";
export interface MarkerMessage {
	role: "marker";
	id: string;
	kind: MarkerKind;
	/** Model-facing text. */
	content: string;
	details?: unknown;
	ts: number;
}
export type Message = UserMessage | AssistantMessage | ToolResultMessage | MarkerMessage;

export interface Session {
	version: 1;
	id: string;
	title: string;
	kind: SessionKind;
	mechanic: QuizMechanic;
	/** Provider chosen at creation (sessions keep their explicit choice). */
	provider?: string;
	model: string;
	createdAt: number;
	updatedAt: number;
	messages: Message[];
	tree?: PlanTree;
}

let counter = 0;
export function newId(prefix = "m"): string {
	counter = (counter + 1) % 1_000_000;
	return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function newSession(init: { kind: SessionKind; mechanic: QuizMechanic; model: string; title: string; provider?: string }): Session {
	const now = Date.now();
	return { version: 1, id: newId("s"), messages: [], createdAt: now, updatedAt: now, ...init };
}

export const userMessage = (text: string): UserMessage => ({ role: "user", id: newId(), text, ts: Date.now() });
export const handoffMarker = (): MarkerMessage => ({
	role: "marker",
	id: newId(),
	kind: "probe-handoff",
	content: HANDOFF_TEXT,
	ts: Date.now(),
});
export const thinkingMarker = (problemCallId: string, text: string): MarkerMessage => ({
	role: "marker",
	id: newId(),
	kind: "practice-thinking",
	content: `${THINKING_LABEL}:\n${text}`,
	details: { problemCallId, text },
	ts: Date.now(),
});
export const nextMarker = (): MarkerMessage => ({
	role: "marker",
	id: newId(),
	kind: "practice-next",
	content: NEXT_PROBLEM_TEXT,
	ts: Date.now(),
});

/** The learner's answer becomes the question call's tool result. */
export function answerResult(call: ToolCallBlock, answer: QuestionAnswerData): ToolResultMessage {
	return {
		role: "toolResult",
		id: newId(),
		toolCallId: call.id,
		toolName: call.name,
		text: JSON.stringify(compactAnswerForModel(answer)),
		isError: false,
		details: answer,
		ts: Date.now(),
	};
}

/** A dismissed practice problem reads to the model as a conclude with outcome "dismissed". */
export function dismissalPair(problemCallId: string): [AssistantMessage, ToolResultMessage] {
	const callId = newId("call_dismiss");
	const now = Date.now();
	return [
		{
			role: "assistant",
			id: newId(),
			content: [{ type: "toolCall", id: callId, name: "conclude", arguments: { outcome: "dismissed" } }],
			stopReason: "toolUse",
			ts: now,
		},
		{
			role: "toolResult",
			id: newId(),
			toolCallId: callId,
			toolName: "conclude",
			text: CONCLUDE_ACK_TEXT,
			isError: false,
			details: { outcome: "dismissed", problemCallId },
			ts: now,
		},
	];
}

// ─── folds over the transcript ──────────────────────────────────────────────

export function resultsById(messages: readonly Message[]): Map<string, ToolResultMessage> {
	const map = new Map<string, ToolResultMessage>();
	for (const m of messages) if (m.role === "toolResult") map.set(m.toolCallId, m);
	return map;
}

export function toolCallsOf(messages: readonly Message[]): Array<{ message: AssistantMessage; call: ToolCallBlock }> {
	const out: Array<{ message: AssistantMessage; call: ToolCallBlock }> = [];
	for (const m of messages) {
		if (m.role !== "assistant") continue;
		for (const b of m.content) if (b.type === "toolCall") out.push({ message: m, call: b });
	}
	return out;
}

const isQuestionTool = (name: string) => (QUESTION_TOOLS as readonly string[]).includes(name);

/** Unanswered question calls of the NEWEST assistant message (siblings resolve one by one). */
export function pendingQuestions(messages: readonly Message[]): ToolCallBlock[] {
	const results = resultsById(messages);
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "user" || m.role === "marker") return [];
		if (m.role !== "assistant") continue;
		if (m.stopReason === "aborted" || m.stopReason === "error") return [];
		return m.content.filter(
			(b): b is ToolCallBlock => b.type === "toolCall" && isQuestionTool(b.name) && !results.has(b.id),
		);
	}
	return [];
}

/** The probe → teach seam: a probe_done call with a clean (non-error) result. */
export function probeConcluded(messages: readonly Message[]): boolean {
	const results = resultsById(messages);
	return toolCallsOf(messages).some(({ call }) => call.name === "probe_done" && results.get(call.id)?.isError === false);
}

/** The active practice problem: newest clean `problem` with no clean conclude after it. */
export function activeProblem(messages: readonly Message[]): ToolCallBlock | null {
	const results = resultsById(messages);
	const calls = toolCallsOf(messages);
	for (let i = calls.length - 1; i >= 0; i--) {
		const { call } = calls[i]!;
		const result = results.get(call.id);
		if (!result || result.isError) continue;
		if (call.name === "conclude") return null;
		if (call.name === "problem") return call;
	}
	return null;
}

/** Node ids of tagged teach-phase quiz/explain calls, in call order. */
export function taggedNodeIds(messages: readonly Message[]): string[] {
	const results = resultsById(messages);
	return toolCallsOf(messages)
		.filter(({ call }) => (call.name === "quiz" || call.name === "explain") && results.get(call.id)?.isError !== true)
		.map(({ call }) => call.arguments.nodeId)
		.filter((id): id is string => typeof id === "string");
}

export type Phase = "probe" | "plan" | "teach" | "practice";

/** Display phase: probe until probe_done; plan until the first tagged quiz/explain; then teach. */
export function phaseOf(session: Session): Phase {
	if (session.kind === "practice") return "practice";
	if (!probeConcluded(session.messages)) return "probe";
	return taggedNodeIds(session.messages).length > 0 ? "teach" : "plan";
}

export function agentKindOf(session: Session): "prober" | "teacher" | "practice" {
	if (session.kind === "practice") return "practice";
	return probeConcluded(session.messages) ? "teacher" : "prober";
}
