/**
 * OpenAI Responses API transport (streaming, stateless).
 *
 * One wire format for both credentials:
 *  - "Sign in with ChatGPT" plan usage: OAuth access token, tools grouped in
 *    a namespace, store:false + stream:true, no sampling/limit fields
 *    (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
 *  - OpenAI API key: the same request; namespaces are accepted there too.
 *
 * History is replayed from the record each turn (no previous_response_id):
 * assistant output items are replayed verbatim (reasoning items carry
 * encrypted_content), learner answers are function_call_output items.
 */
import { INTERRUPTED_TEXT } from "../core/contracts";
import type { AssistantBlock, AssistantMessage, Message } from "../core/session";
import { toJsonSchema } from "../core/schema";
import type { Tool } from "../core/tools";

export const RESPONSES_URL = "https://api.openai.com/v1/responses";
export const TOOL_NAMESPACE = "learnharness";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

export interface ModelRequest {
	model: string;
	instructions: string;
	messages: readonly Message[];
	tools: readonly Tool[];
	reasoningEffort?: ReasoningEffort;
	signal?: AbortSignal;
}

export type StreamEvent =
	| { type: "text_delta"; delta: string }
	| { type: "reasoning_delta"; delta: string }
	| { type: "tool_call_start"; name: string }
	| { type: "tool_args_delta"; delta: string };

export interface ModelResult {
	content: AssistantBlock[];
	stopReason: AssistantMessage["stopReason"];
	error?: string;
	usage?: { input: number; output: number; cached: number };
}

/** The engine seam: tests and the offline demo inject their own. */
export interface ModelEngine {
	label: string;
	run(request: ModelRequest, onEvent: (event: StreamEvent) => void): Promise<ModelResult>;
}

// ─── request building ──────────────────────────────────────────────────────

export function buildInput(messages: readonly Message[], model: string): unknown[] {
	const input: unknown[] = [];
	const answered = new Set(messages.filter((m) => m.role === "toolResult").map((m) => (m as { toolCallId: string }).toolCallId));
	messages.forEach((m, index) => {
		switch (m.role) {
			case "user":
				input.push({ role: "user", content: [{ type: "input_text", text: m.text }] });
				return;
			case "marker":
				input.push({ role: "user", content: [{ type: "input_text", text: m.content }] });
				return;
			case "toolResult":
				input.push({ type: "function_call_output", call_id: m.toolCallId, output: m.text });
				return;
			case "assistant": {
				// A failed attempt stays on disk for the learner but leaves the model
				// context (upstream: explicit retry omits the failed tail).
				if (m.stopReason === "error") return;
				const sameModel = m.model === model;
				for (const block of m.content) {
					if (block.type === "reasoning") {
						if (sameModel && block.raw && typeof block.raw.encrypted_content === "string") input.push(block.raw);
					} else if (block.type === "text") {
						if (!block.text) continue;
						input.push(
							sameModel && block.raw
								? block.raw
								: { type: "message", role: "assistant", content: [{ type: "output_text", text: block.text, annotations: [] }] },
						);
					} else {
						input.push(
							sameModel && block.raw
								? block.raw
								: {
										type: "function_call",
										call_id: block.id,
										name: block.name,
										arguments: JSON.stringify(block.arguments),
										namespace: TOOL_NAMESPACE,
									},
						);
					}
				}
				// Every call needs an output. Calls left unanswered by an aborted turn
				// get the interrupted marker right after their message.
				const later = messages.slice(index + 1);
				const laterResults = new Set(later.filter((x) => x.role === "toolResult").map((x) => (x as { toolCallId: string }).toolCallId));
				for (const block of m.content) {
					if (block.type === "toolCall" && !answered.has(block.id) && !laterResults.has(block.id)) {
						input.push({ type: "function_call_output", call_id: block.id, output: INTERRUPTED_TEXT });
					}
				}
				return;
			}
		}
	});
	return input;
}

export function buildRequestBody(request: ModelRequest): Record<string, unknown> {
	const tools = request.tools.map((tool) => ({
		type: "function",
		name: tool.name,
		description: tool.description,
		parameters: toJsonSchema(tool.parameters),
		strict: false,
	}));
	return {
		model: request.model,
		instructions: request.instructions,
		input: buildInput(request.messages, request.model),
		...(tools.length
			? {
					tools: [{ type: "namespace", name: TOOL_NAMESPACE, description: "LearnHarness learning tools", tools }],
					tool_choice: "auto",
					parallel_tool_calls: false,
				}
			: {}),
		reasoning: { effort: request.reasoningEffort ?? "medium", summary: "auto" },
		include: ["reasoning.encrypted_content"],
		store: false,
		stream: true,
	};
}

// ─── SSE ───────────────────────────────────────────────────────────────────

/** Incremental SSE decoder: feed text chunks, get parsed `data:` JSON payloads. */
export class SseDecoder {
	private buffer = "";
	push(chunk: string): unknown[] {
		this.buffer += chunk.replace(/\r\n/g, "\n");
		const out: unknown[] = [];
		let cut: number;
		while ((cut = this.buffer.indexOf("\n\n")) !== -1) {
			const frame = this.buffer.slice(0, cut);
			this.buffer = this.buffer.slice(cut + 2);
			const data = frame
				.split("\n")
				.filter((l) => l.startsWith("data:"))
				.map((l) => l.slice(5).replace(/^ /, ""))
				.join("\n");
			if (!data || data === "[DONE]") continue;
			try {
				out.push(JSON.parse(data));
			} catch {
				// ignore malformed keep-alives
			}
		}
		return out;
	}
}

interface ResponsesEvent {
	type?: string;
	delta?: string;
	item?: Record<string, unknown>;
	output_index?: number;
	response?: { status?: string; error?: { code?: string; message?: string } | null; usage?: Record<string, unknown>; incomplete_details?: { reason?: string } };
	code?: string;
	message?: string;
	error?: { code?: string; message?: string };
}

/** Folds Responses stream events into the assistant blocks. */
export class ResponseAccumulator {
	private items = new Map<number, Record<string, unknown>>();
	completed = false;
	failure: string | null = null;
	usage?: ModelResult["usage"];

	constructor(private readonly onEvent: (event: StreamEvent) => void) {}

	handle(event: ResponsesEvent): void {
		switch (event.type) {
			case "response.output_item.added":
				if (event.item?.type === "function_call") this.onEvent({ type: "tool_call_start", name: String(event.item.name ?? "") });
				return;
			case "response.output_text.delta":
				if (event.delta) this.onEvent({ type: "text_delta", delta: event.delta });
				return;
			case "response.reasoning_summary_text.delta":
				if (event.delta) this.onEvent({ type: "reasoning_delta", delta: event.delta });
				return;
			case "response.function_call_arguments.delta":
				if (event.delta) this.onEvent({ type: "tool_args_delta", delta: event.delta });
				return;
			case "response.output_item.done":
				if (event.item) this.items.set(event.output_index ?? this.items.size, event.item);
				return;
			case "response.completed": {
				this.completed = true;
				const u = event.response?.usage as { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | undefined;
				if (u) this.usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cached: u.input_tokens_details?.cached_tokens ?? 0 };
				return;
			}
			case "response.incomplete":
				this.failure = `incomplete response (${event.response?.incomplete_details?.reason ?? "unknown"})`;
				return;
			case "response.failed":
				this.failure = event.response?.error?.code ?? event.response?.error?.message ?? "response failed";
				return;
			case "error":
				this.failure = event.code ?? event.error?.code ?? event.message ?? event.error?.message ?? "stream error";
				return;
		}
	}

	blocks(): AssistantBlock[] {
		const ordered = [...this.items.entries()].sort((a, b) => a[0] - b[0]).map(([, item]) => item);
		const blocks: AssistantBlock[] = [];
		for (const item of ordered) {
			if (item.type === "reasoning") {
				const summary = Array.isArray(item.summary)
					? (item.summary as Array<{ text?: string }>).map((s) => s.text ?? "").join("\n\n")
					: "";
				blocks.push({ type: "reasoning", summary, raw: item });
			} else if (item.type === "message") {
				const text = Array.isArray(item.content)
					? (item.content as Array<{ type?: string; text?: string }>)
							.filter((c) => c.type === "output_text")
							.map((c) => c.text ?? "")
							.join("")
					: "";
				blocks.push({ type: "text", text, raw: item });
			} else if (item.type === "function_call") {
				let args: Record<string, unknown> = {};
				try {
					const parsed = JSON.parse(String(item.arguments ?? "{}"));
					if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
				} catch {
					args = { __unparseable: String(item.arguments ?? "") };
				}
				blocks.push({ type: "toolCall", id: String(item.call_id), name: String(item.name), arguments: args, raw: item });
			}
		}
		return blocks;
	}
}

/** Maps transport failures to learner-facing messages (upstream chatGPTStreamError). */
export function describeFailure(message: string, chatgpt: boolean): string {
	const usage = "https://chatgpt.com/settings/usage";
	if (/subscription_sharing_usage_limit_exceeded|subscription_sharing_usage_unavailable|quota|429/.test(message))
		return chatgpt ? `ChatGPT plan usage limit reached. Manage usage at ${usage}.` : "Rate limit or quota reached for this API key.";
	if (/scope|authorization_context|permission/.test(message))
		return "ChatGPT plan permission is missing. Sign in again in Settings and authorize plan use.";
	if (/expired|invalid_grant|401|invalid_user|invalid_api_key/.test(message))
		return chatgpt ? "Your ChatGPT session expired. Sign in again in Settings." : "The API key was rejected. Check it in Settings.";
	if (/eligible|403/.test(message)) return "This account or workspace does not permit this request.";
	if (/model/.test(message)) return `The selected model is unavailable for this account. Pick another model in Settings. (${message})`;
	if (/abort|cancel/i.test(message)) return "Request cancelled.";
	return `Request failed: ${message}`;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
	ok: boolean;
	status: number;
	text(): Promise<string>;
	body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
}>;

export interface ResponsesEngineOptions {
	label: string;
	chatgpt: boolean;
	/** Returns a fresh bearer credential (refreshes OAuth tokens when needed). */
	credential: () => Promise<string>;
	fetch: FetchLike;
}

export function responsesEngine(opts: ResponsesEngineOptions): ModelEngine {
	return {
		label: opts.label,
		async run(request, onEvent) {
			const acc = new ResponseAccumulator(onEvent);
			try {
				const token = await opts.credential();
				const response = await opts.fetch(RESPONSES_URL, {
					method: "POST",
					headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
					body: JSON.stringify(buildRequestBody(request)),
					signal: request.signal,
				});
				if (!response.ok || !response.body) {
					const body = await response.text().catch(() => "");
					let code = `${response.status}`;
					try {
						const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } };
						code = `${response.status} ${parsed.error?.code ?? ""} ${parsed.error?.message ?? ""}`.trim();
					} catch {
						if (body) code = `${response.status} ${body.slice(0, 200)}`;
					}
					throw new Error(code);
				}
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				const sse = new SseDecoder();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					for (const event of sse.push(decoder.decode(value, { stream: true }))) acc.handle(event as ResponsesEvent);
				}
				if (acc.failure) throw new Error(acc.failure);
				if (!acc.completed) throw new Error("stream ended without response.completed");
				const content = acc.blocks();
				return { content, stopReason: content.some((b) => b.type === "toolCall") ? "toolUse" : "stop", usage: acc.usage };
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				const aborted = request.signal?.aborted === true;
				return {
					content: acc.blocks(),
					stopReason: aborted ? "aborted" : "error",
					error: aborted ? "Stopped." : describeFailure(message, opts.chatgpt),
				};
			}
		},
	};
}
