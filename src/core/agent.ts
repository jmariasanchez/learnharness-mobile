/**
 * The turn runner: one application turn = repeated model calls with tool
 * execution until a terminating tool (question / problem), a plain reply,
 * or a failure. Mirrors the desktop's server-owned Agent run:
 *
 *  - the agent is chosen from the transcript (prober until a clean
 *    probe_done, then teacher; practice sessions use the practitioner),
 *  - question tools return an in-memory placeholder that is never saved;
 *    the learner's answer later becomes that call's tool result,
 *  - a clean probe_done queues the handoff: after the prober's turn ends,
 *    the handoff marker is appended and the teacher runs immediately.
 */
import { composeInstructions } from "./prompts";
import {
	agentKindOf,
	handoffMarker,
	newId,
	type AssistantMessage,
	type Message,
	type Session,
	type ToolCallBlock,
	type ToolResultMessage,
} from "./session";
import { runTool, toolsFor, type ToolContext } from "./tools";
import type { ModelEngine, ReasoningEffort, StreamEvent } from "../llm/responses";

export interface TurnCallbacks {
	/** Called whenever the session record changes (persist + render). */
	onUpdate: (session: Session) => void;
	/** Live stream events for the in-flight model call. */
	onStream?: (event: StreamEvent) => void;
	/** Fresh call: clears the live stream buffer. */
	onCallStart?: (agent: string) => void;
}

export interface TurnOptions {
	engine: ModelEngine;
	reasoningEffort?: ReasoningEffort;
	signal?: AbortSignal;
	/** Safety valve on internal model calls per turn. */
	maxCalls?: number;
	promptOverrides?: Record<string, string>;
}

export interface TurnOutcome {
	session: Session;
	error?: string;
}

export async function runTurn(start: Session, opts: TurnOptions, cb: TurnCallbacks): Promise<TurnOutcome> {
	let session = start;
	const maxCalls = opts.maxCalls ?? 12;
	let calls = 0;
	// One agent per application turn (upstream constructs a fresh Agent per
	// turn); the probe → teach handoff swaps it only once the prober's turn ends.
	let agent = agentKindOf(session);
	let pendingHandoff = false;
	const update = (next: Session) => {
		session = { ...next, updatedAt: Date.now() };
		cb.onUpdate(session);
	};

	for (;;) {
		if (opts.signal?.aborted) return { session };
		if (calls++ >= maxCalls) return { session, error: "Stopped: too many model calls in one turn." };
		const tools = toolsFor(agent, session.mechanic);
		cb.onCallStart?.(agent);
		const result = await opts.engine.run(
			{
				model: session.model,
				instructions: composeInstructions(agent, opts.promptOverrides),
				messages: session.messages,
				tools,
				reasoningEffort: opts.reasoningEffort,
				signal: opts.signal,
			},
			(event) => cb.onStream?.(event),
		);
		const assistant: AssistantMessage = {
			role: "assistant",
			id: newId(),
			content: result.content,
			stopReason: result.stopReason,
			...(result.error ? { error: result.error } : {}),
			model: session.model,
			ts: Date.now(),
		};
		if (result.stopReason === "error" || result.stopReason === "aborted") {
			// Keep partial output; unanswered calls are repaired at the provider boundary.
			if (assistant.content.length > 0 || result.error) update({ ...session, messages: [...session.messages, assistant] });
			return { session, error: result.error };
		}

		let messages: Message[] = [...session.messages, assistant];
		let tree = session.tree;
		let terminate = false;
		const ctx: ToolContext = {
			messages: () => messages,
			tree: () => tree,
			setTree: (t) => {
				tree = t;
			},
			queueHandoff: () => {
				pendingHandoff = true;
			},
		};
		const toolCalls = assistant.content.filter((b): b is ToolCallBlock => b.type === "toolCall");
		for (const call of toolCalls) {
			const tool = tools.find((t) => t.name === call.name);
			const outcome = tool
				? runTool(tool, call.arguments, ctx)
				: { text: `Tool "${call.name}" is not available on this host.`, isError: true };
			if ("terminate" in outcome && outcome.terminate) terminate = true;
			if ("placeholder" in outcome && outcome.placeholder) continue; // never persisted
			const resultMessage: ToolResultMessage = {
				role: "toolResult",
				id: newId(),
				toolCallId: call.id,
				toolName: call.name,
				text: outcome.text,
				isError: outcome.isError,
				...("details" in outcome && outcome.details !== undefined ? { details: outcome.details } : {}),
				ts: Date.now(),
			};
			messages = [...messages, resultMessage];
		}
		update({ ...session, messages, tree });

		// A batch that posed a question/problem ends the turn: the learner answers next.
		// A plain reply (no tool calls) ends it too.
		if (toolCalls.length === 0 || terminate) {
			if (pendingHandoff) {
				// The prober's turn is over: wake the teacher for planning right away.
				pendingHandoff = false;
				update({ ...session, messages: [...session.messages, handoffMarker()] });
				agent = agentKindOf(session);
				continue;
			}
			return { session };
		}
		// Non-terminating tools (probe_done, plan_init, conclude, refused calls): the model continues.
	}
}
