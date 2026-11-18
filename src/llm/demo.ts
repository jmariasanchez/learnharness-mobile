/**
 * A scripted, offline engine that walks the real protocol (probe → probe_done
 * → handoff → plan_init → predict/check quiz → reply) through the same tool
 * validation as a live model. It exists so the app is explorable without a
 * ChatGPT account and so tests can drive the whole loop deterministically.
 * It is NOT a tutor: every reply is canned.
 */
import type { AssistantBlock, Message } from "../core/session";
import type { ModelEngine, ModelRequest, StreamEvent } from "./responses";

let seq = 0;
const call = (name: string, args: Record<string, unknown>): AssistantBlock => ({
	type: "toolCall",
	id: `call_demo_${Date.now().toString(36)}_${seq++}`,
	name,
	arguments: args,
});
const text = (t: string): AssistantBlock => ({ type: "text", text: t });

function lastLearnerSignal(messages: readonly Message[]): Message | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role !== "assistant") return m;
	}
	return undefined;
}

const count = (messages: readonly Message[], tool: string) =>
	messages.filter((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.name === tool)).length;

function script(req: ModelRequest): AssistantBlock[] {
	const names = req.tools.map((t) => t.name);
	const msgs = req.messages;
	const last = lastLearnerSignal(msgs);
	const free = names.includes("recall") || names.includes("explain");

	// The follow-up call after a non-terminating tool: closing words, end the turn.
	if (last?.role === "toolResult") {
		if (last.isError) return [text(`(demo) The tool refused: ${last.text}`)];
		if (last.toolName === "probe_done") return [text("That's enough to plan from.")];
		if (last.toolName === "plan_init") return [text("Does this plan work for you?")];
		if (last.toolName === "conclude") return [text("Concluded. Tap **Next problem** when ready.")];
	}

	if (names.includes("probe_done")) {
		const probes = count(msgs, free ? "recall" : "probe");
		const asks = count(msgs, "ask_user_question");
		if (asks === 0) {
			return [
				text("*Demo mode — scripted replies, no model is called.*\n\nFirst, what should this session leave you able to do?"),
				call("ask_user_question", {
					question: "Which goal is closest?",
					options: [
						{ label: "Differentiate composite functions fluently (Recommended)", value: "fluency" },
						{ label: "See *why* the chain rule is true", value: "why" },
					],
				}),
			];
		}
		if (probes === 0) {
			return free
				? [call("recall", { question: "In your own words: what does $\\frac{dy}{dx}$ measure?", correctAnswer: "How fast $y$ changes per unit change in $x$: the limit of $\\Delta y/\\Delta x$ as $\\Delta x\\to0$." })]
				: [
						call("probe", {
							question: "What is $\\frac{d}{dx}\\,x^3$?",
							options: [
								{ label: "$3x^2$", value: "a" },
								{ label: "$x^2$", value: "b" },
								{ label: "$3x^3$", value: "c" },
							],
							explanation: "Power rule: bring the exponent down and lower it by one, $\\frac{d}{dx}x^n=nx^{n-1}$.",
							correctAnswer: "a",
						}),
					];
		}
		return [
			call("probe_done", {
				assessment: {
					strands: [
						{ strand: "Derivative as a rate", assessment: "Floor: power rule. Ceiling: composition not yet probed (demo)." },
						{ strand: "Function composition", assessment: "Assumed solid for the demo." },
					],
					summary: "Demo assessment: enter at composite rates of change.",
				},
			}),
		];
	}

	if (names.includes("plan_init")) {
		const hasPlan = msgs.some((m) => m.role === "toolResult" && m.toolName === "plan_init" && !m.isError);
		if (!hasPlan) {
			return [
				text(
					"## The approach\n\nWe start from one unconditional truth (a derivative is a **rate**), then discover the chain rule as the only way rates can multiply through a composition.",
				),
				call("plan_init", {
					mermaid:
						"graph TD\n  rate[Derivative as a rate] --> compose[Rates through a composition]\n  compose --> chain[The chain rule]",
				}),
			];
		}
		const quizTool = free ? "explain" : "quiz";
		const quizzes = count(msgs, quizTool);
		if (last?.role === "user" && quizzes === 0) {
			return [
				call(quizTool, {
					type: "predict",
					nodeId: "compose",
					question: "If $u$ changes 2× as fast as $x$, and $y$ changes 3× as fast as $u$, how fast does $y$ change relative to $x$?",
					...(free
						? { correctAnswer: "6× as fast: the rates multiply, $\\frac{dy}{dx}=3\\cdot2=6$." }
						: {
								options: [
									{ label: "$6$×", value: "six" },
									{ label: "$5$×", value: "five" },
									{ label: "$1.5$×", value: "onefive" },
								],
								explanation: "Each unit of $x$ yields 2 units of $u$, each yielding 3 units of $y$: $3\\cdot2=6$.",
								correctAnswer: "six",
							}),
				}),
			];
		}
		if (quizzes === 1) {
			return [
				text(
					"Rates through a chain **multiply**:\n\n$$\n\\frac{dy}{dx}=\\frac{dy}{du}\\cdot\\frac{du}{dx}\n$$\n\n> [!IMPORTANT]\n> Each link scales the change it receives.",
				),
				call(quizTool, {
					type: "check",
					nodeId: "chain",
					question: "What is $\\frac{d}{dx}\\sin(x^2)$?",
					...(free
						? { correctAnswer: "$2x\\cos(x^2)$: outer rate $\\cos(u)$ at $u=x^2$, times inner rate $2x$." }
						: {
								options: [
									{ label: "$2x\\cos(x^2)$", value: "a" },
									{ label: "$\\cos(x^2)$", value: "b" },
									{ label: "$\\cos(2x)$", value: "c" },
								],
								explanation: "Outer rate $\\cos(u)$ evaluated at $u=x^2$, times the inner rate $2x$.",
								correctAnswer: "a",
							}),
				}),
			];
		}
		return [text("That's the demo arc. Connect ChatGPT in **Settings** for a real, adaptive session.")];
	}

	// practice
	const problems = count(msgs, "problem");
	const concluded = count(msgs, "conclude");
	if (problems === concluded && (problems === 0 || (last?.role === "marker" && last.kind === "practice-next"))) {
		if (problems >= 2) return [text("That completes the demo practice arc.")];
		return [
			text("*Demo mode.*"),
			call("problem", {
				statement: problems === 0 ? "Differentiate $f(x)=(3x+1)^5$." : "Differentiate $g(x)=e^{\\sin x}$.",
				mode: "recall",
				modelSolution: problems === 0 ? "$f'(x)=5(3x+1)^4\\cdot3=15(3x+1)^4$" : "$g'(x)=e^{\\sin x}\\cos x$",
			}),
		];
	}
	if (last?.role === "marker" && last.kind === "practice-thinking") {
		return [call("conclude", { outcome: "solved", verdict: "Demo verdict: submission received.", rung: null, missClass: null, retest: false })];
	}
	return [text("Ask anything about the last problem, or tap **Next problem**.")];
}

export function demoEngine(): ModelEngine {
	return {
		label: "Demo (offline)",
		async run(request, onEvent: (e: StreamEvent) => void) {
			const blocks = script(request);
			for (const b of blocks) {
				if (b.type === "text") {
					for (const word of b.text.split(/(\s+)/)) {
						if (request.signal?.aborted) return { content: [], stopReason: "aborted", error: "Stopped." };
						onEvent({ type: "text_delta", delta: word });
						await new Promise((r) => setTimeout(r, 4));
					}
				} else if (b.type === "toolCall") onEvent({ type: "tool_call_start", name: b.name });
			}
			return { content: blocks, stopReason: blocks.some((b) => b.type === "toolCall") ? "toolUse" : "stop" };
		},
	};
}
