import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runTurn } from "../src/core/agent";
import { composeInstructions, listSegments } from "../src/core/prompts";
import { derivePlanStatuses, parseMermaidPlan, planToMermaid } from "../src/core/plan";
import {
	coerceCorrectAnswer,
	compactAnswerForModel,
	isCorrect,
	questionNeedsReveal,
	quizInputProblems,
	resolveCorrect,
	shuffleOptions,
} from "../src/core/questions";
import { heal, validate } from "../src/core/schema";
import {
	activeProblem,
	answerResult,
	dismissalPair,
	newSession,
	nextMarker,
	pendingQuestions,
	phaseOf,
	thinkingMarker,
	userMessage,
	type Session,
} from "../src/core/session";
import { concludeTool, probeDoneTool, runTool, teachQuizTool, toolsFor, type ToolContext } from "../src/core/tools";
import { demoEngine } from "../src/llm/demo";
import { buildInput, buildRequestBody, ResponseAccumulator, SseDecoder, type ModelEngine } from "../src/llm/responses";
import { HANDOFF_TEXT, INTERRUPTED_TEXT } from "../src/core/contracts";

const UPSTREAM = path.resolve(import.meta.dir, "../../learnharness/src/agent");

describe("prompts", () => {
	test("composition order matches upstream", () => {
		expect(listSegments("prober").map((s) => s.path)).toEqual([
			"system-prompt.md",
			"prober/10-probe-doctrine.md",
			"shared/10-voice.md",
			"shared/15-accuracy.md",
			"shared/16-mental-model.md",
			"shared/20-question-tools.md",
			"shared/25-confidence.md",
			"shared/30-learner-files.md",
			"shared/35-side-conversations.md",
			"shared/40-formatting.md",
			"mobile/90-host.md",
		]);
		expect(listSegments("teacher")[0]!.path).toBe("system-prompt.md");
		expect(listSegments("teacher")[1]!.path).toBe("teacher/05-method.md");
		const practice = listSegments("practice").map((s) => s.path);
		expect(practice[0]).toBe("practice/00-base.md");
		expect(practice).not.toContain("system-prompt.md");
		expect(practice).not.toContain("shared/20-question-tools.md");
		expect(practice).toContain("shared/40-formatting.md");
	});

	test("prompt text is verbatim upstream (when the upstream checkout is present)", () => {
		let upstream: string;
		try {
			upstream = readFileSync(path.join(UPSTREAM, "prompts/teacher/05-method.md"), "utf8");
		} catch {
			return; // upstream repo not checked out next to this one
		}
		const seg = listSegments("teacher").find((s) => s.path === "teacher/05-method.md")!;
		expect(seg.text).toBe(upstream);
		expect(listSegments("teacher")[0]!.text).toBe(readFileSync(path.join(UPSTREAM, "system-prompt.md"), "utf8"));
	});

	test("segments join with the upstream separator", () => {
		const composed = composeInstructions("prober");
		expect(composed.startsWith("# The agent")).toBe(true);
		expect(composed).toContain("\n\n---\n\n# The probe");
	});
});

describe("plan map", () => {
	test("parses chains, labels and dedupes edges", () => {
		const r = parseMermaidPlan('graph TD\n  a["Alpha"] --> b[Beta] --> c\n  a --> b\n%% note');
		expect(r.ok).toBe(true);
		expect(r.plan!.nodes).toEqual([
			{ id: "a", title: "Alpha" },
			{ id: "b", title: "Beta" },
			{ id: "c", title: "c" },
		]);
		expect(r.plan!.edges).toHaveLength(2);
	});
	test("rejects bad slugs, missing header and cycles", () => {
		expect(parseMermaidPlan("graph TD\n  Bad[x]").problems[0]).toContain("lowercase slug");
		expect(parseMermaidPlan("a --> b").ok).toBe(false);
		expect(parseMermaidPlan("graph TD\n a --> b\n b --> a").problems[0]).toContain("cycle");
	});
	test("position derives from tagged calls", () => {
		const tree = parseMermaidPlan("graph TD\n a --> b --> c").plan!;
		const s = derivePlanStatuses(tree, ["a", "a", "b", "zzz"]);
		expect(s.current).toBe("b");
		expect([...s.visited]).toEqual(["a"]);
		expect(planToMermaid(tree, s)).toContain("class b current;");
	});
});

describe("questions", () => {
	const options = [
		{ label: "A", value: "a" },
		{ label: "B", value: "b" },
	];
	test("authoring contract", () => {
		expect(quizInputProblems({ options, correctAnswer: "a" })).toEqual([]);
		expect(quizInputProblems({ options, correctAnswer: "z" })[0]).toContain("does not match");
		expect(quizInputProblems({ options, correctAnswer: ["a", "b"] })[0]).toContain("multiSelect");
		expect(coerceCorrectAnswer('":a"', ["a", "b"])).toEqual(["a"]);
	});
	test("grading after deterministic shuffle", () => {
		const shuffled = shuffleOptions(options, "call_1");
		expect(shuffleOptions(options, "call_1")).toEqual(shuffled);
		const correct = resolveCorrect("b", shuffled);
		const bIndex = shuffled.findIndex((o) => o.value === "b") + 1;
		expect(correct).toEqual([bIndex]);
		expect(isCorrect([bIndex], correct)).toBe(true);
	});
	test("reveal law and compact answer", () => {
		expect(questionNeedsReveal("quiz", { type: "check" })).toBe(true);
		expect(questionNeedsReveal("quiz", { type: '"predict"' })).toBe(false);
		expect(questionNeedsReveal("probe", {})).toBe(false);
		expect(
			compactAnswerForModel({
				kind: "quiz",
				tool: "quiz",
				questionText: "q",
				dontKnow: false,
				answers: [{ index: 1, label: "A", value: "a" }],
				correct: true,
				confidence: 70,
				thinking: "t",
				readingThinking: "r",
				answeredAt: "",
			}),
		).toEqual({ kind: "quiz", answers: [{ index: 1, label: "A" }], correct: true, confidence: 70, thinking: "t", thinkingWhileReading: "r" });
	});
	test("heal repairs model wobble before validation", () => {
		const healed = heal({ type: '"check"', nodeId: "a", question: "q", options: JSON.stringify(options), explanation: "e", correctAnswer: "a" }, teachQuizTool.parameters);
		expect(validate(healed, teachQuizTool.parameters)).toEqual([]);
	});
});

function ctxFor(session: Session): ToolContext {
	return { messages: () => session.messages, tree: () => session.tree, setTree: () => {}, queueHandoff: () => {} };
}

describe("tools", () => {
	test("registries per agent and mechanic", () => {
		expect(toolsFor("prober", "choice").map((t) => t.name)).toEqual(["probe", "ask_user_question", "probe_done"]);
		expect(toolsFor("prober", "free").map((t) => t.name)).toEqual(["recall", "ask_user_question", "probe_done"]);
		expect(toolsFor("teacher", "choice").map((t) => t.name)).toEqual(["quiz", "ask_user_question", "plan_init"]);
		expect(toolsFor("practice", "choice").map((t) => t.name)).toEqual(["problem", "conclude"]);
	});
	test("teach quiz validates nodeId against the live plan", () => {
		const s = newSession({ kind: "teach", mechanic: "choice", model: "m", title: "t" });
		const args = { type: "check", nodeId: "x", question: "q", options: [{ label: "A" }, { label: "B" }], explanation: "e", correctAnswer: "A" };
		expect(runTool(teachQuizTool, args, ctxFor(s)).text).toContain("No plan map exists yet");
		s.tree = { nodes: [{ id: "x", title: "X" }], edges: [] };
		const ok = runTool(teachQuizTool, args, ctxFor(s));
		expect(ok.isError).toBe(false);
		expect(ok.placeholder).toBe(true);
	});
	test("probe_done refuses while a question is open; conclude needs an active problem", () => {
		const s = newSession({ kind: "teach", mechanic: "choice", model: "m", title: "t" });
		s.messages.push({ role: "assistant", id: "a", content: [{ type: "toolCall", id: "c1", name: "probe", arguments: {} }], stopReason: "toolUse", ts: 0 });
		expect(runTool(probeDoneTool, { assessment: { strands: [{ strand: "s", assessment: "a" }] } }, ctxFor(s)).isError).toBe(true);
		expect(runTool(concludeTool, { outcome: "solved", verdict: "v", rung: null, missClass: null, retest: false }, ctxFor(s)).isError).toBe(true);
	});
});

describe("responses wire", () => {
	test("history replay: answers become function_call_output; unanswered aborted calls get the interrupted marker", () => {
		const msgs = [
			userMessage("hi"),
			{ role: "assistant" as const, id: "a", content: [{ type: "toolCall" as const, id: "c1", name: "probe", arguments: { q: 1 } }], stopReason: "aborted" as const, model: "other", ts: 0 },
		];
		const input = buildInput(msgs, "gpt-x") as Array<Record<string, unknown>>;
		expect(input[0]).toEqual({ role: "user", content: [{ type: "input_text", text: "hi" }] });
		expect(input[1]).toMatchObject({ type: "function_call", call_id: "c1", name: "probe", namespace: "learnharness" });
		expect(input[2]).toEqual({ type: "function_call_output", call_id: "c1", output: INTERRUPTED_TEXT });
	});
	test("request body follows the ChatGPT plan contract", () => {
		const body = buildRequestBody({ model: "gpt-x", instructions: "i", messages: [], tools: toolsFor("prober", "choice") });
		expect(body.store).toBe(false);
		expect(body.stream).toBe(true);
		expect(body).not.toHaveProperty("temperature");
		expect(body).not.toHaveProperty("max_output_tokens");
		expect(body).not.toHaveProperty("previous_response_id");
		const ns = (body.tools as Array<{ type: string; tools: unknown[] }>)[0]!;
		expect(ns.type).toBe("namespace");
		expect(ns.tools).toHaveLength(3);
	});
	test("SSE decoding + accumulation", () => {
		const sse = new SseDecoder();
		const deltas: string[] = [];
		const acc = new ResponseAccumulator((e) => e.type === "text_delta" && deltas.push(e.delta));
		const frames = [
			{ type: "response.output_text.delta", delta: "Hel" },
			{ type: "response.output_text.delta", delta: "lo" },
			{ type: "response.output_item.done", output_index: 0, item: { type: "message", content: [{ type: "output_text", text: "Hello" }] } },
			{ type: "response.output_item.done", output_index: 1, item: { type: "function_call", call_id: "c9", name: "probe", arguments: '{"a":1}' } },
			{ type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 2 } } },
		];
		const wire = frames.map((f) => `event: x\ndata: ${JSON.stringify(f)}\n\n`).join("");
		for (const chunk of [wire.slice(0, 37), wire.slice(37)]) for (const ev of sse.push(chunk)) acc.handle(ev as never);
		expect(deltas.join("")).toBe("Hello");
		expect(acc.completed).toBe(true);
		const blocks = acc.blocks();
		expect(blocks[0]).toMatchObject({ type: "text", text: "Hello" });
		expect(blocks[1]).toMatchObject({ type: "toolCall", id: "c9", name: "probe", arguments: { a: 1 } });
	});
});

async function drive(session: Session, engine: ModelEngine) {
	return (await runTurn(session, { engine }, { onUpdate: () => {} })).session;
}

describe("the full loop (demo engine through real tool validation)", () => {
	test("probe → probe_done → handoff → plan_init → predict → check", async () => {
		const engine = demoEngine();
		let s = newSession({ kind: "teach", mechanic: "choice", model: "demo", title: "chain rule" });
		s = { ...s, messages: [userMessage("Teach me the chain rule")] };
		s = await drive(s, engine);
		expect(phaseOf(s)).toBe("probe");
		let [q] = pendingQuestions(s.messages);
		expect(q!.name).toBe("ask_user_question");
		s = { ...s, messages: [...s.messages, answerResult(q!, { kind: "ask", tool: q!.name, questionText: "", dontKnow: false, answers: [{ index: 1, label: "x", value: "fluency" }], answeredAt: "" })] };
		s = await drive(s, engine);
		[q] = pendingQuestions(s.messages);
		expect(q!.name).toBe("probe");
		s = { ...s, messages: [...s.messages, answerResult(q!, { kind: "quiz", tool: "probe", questionText: "", dontKnow: false, answers: [], correct: true, confidence: 90, answeredAt: "" })] };
		s = await drive(s, engine);
		// probe_done → handoff marker → teacher planned in the same turn
		expect(s.messages.some((m) => m.role === "marker" && m.content === HANDOFF_TEXT)).toBe(true);
		expect(s.tree?.nodes.map((n) => n.id)).toEqual(["rate", "compose", "chain"]);
		expect(phaseOf(s)).toBe("plan");
		expect(pendingQuestions(s.messages)).toHaveLength(0);
		s = { ...s, messages: [...s.messages, userMessage("Looks good")] };
		s = await drive(s, engine);
		[q] = pendingQuestions(s.messages);
		expect(q!.name).toBe("quiz");
		expect(q!.arguments.type).toBe("predict");
		expect(phaseOf(s)).toBe("teach");
		// The placeholder result was never persisted.
		expect(s.messages.some((m) => m.role === "toolResult" && m.toolCallId === q!.id)).toBe(false);
	});

	test("practice: problem → thinking → conclude → pause → next", async () => {
		const engine = demoEngine();
		let s = newSession({ kind: "practice", mechanic: "choice", model: "demo", title: "p" });
		s = { ...s, messages: [userMessage("Chain rule practice")] };
		s = await drive(s, engine);
		const p = activeProblem(s.messages);
		expect(p?.name).toBe("problem");
		s = { ...s, messages: [...s.messages, thinkingMarker(p!.id, "15(3x+1)^4")] };
		s = await drive(s, engine);
		expect(activeProblem(s.messages)).toBeNull();
		s = { ...s, messages: [...s.messages, nextMarker()] };
		s = await drive(s, engine);
		expect(activeProblem(s.messages)).not.toBeNull();
		s = { ...s, messages: [...s.messages, ...dismissalPair(activeProblem(s.messages)!.id)] };
		expect(activeProblem(s.messages)).toBeNull();
	});
});
