/**
 * The tool registries for the three agents, with the upstream tool
 * descriptions and call-boundary contracts (src/agent/tools.ts,
 * tools/probe.ts, tools/plan.ts, tools/practice.ts).
 *
 * Desktop-only tools (file system, research/pdf/demo/visual jobs, graph
 * readers, show_image) are omitted on mobile; prompts/mobile/90-host.md
 * tells the agent so.
 */
import { CONCLUDE_ACK_TEXT, PLAN_NODE_IDS_REMINDER, PROBE_DONE_ACK_TEXT, PROBLEM_POSED_TEXT, QUESTION_POSED_TEXT } from "./contracts";
import { parseMermaidPlan, type PlanTree } from "./plan";
import {
	askOptionProblems,
	askSchema,
	explainInputProblems,
	probeExplainSchema,
	probeQuizSchema,
	quizInputProblems,
	teachExplainSchema,
	teachQuizSchema,
	type RawOption,
} from "./questions";
import { arr, bool, heal, literalUnion, obj, str, validate, anyOf, type Schema } from "./schema";
import { activeProblem, pendingQuestions, probeConcluded, type Message, type QuizMechanic } from "./session";

export interface ToolContext {
	/** The live transcript (including this turn's messages so far). */
	messages: () => readonly Message[];
	tree: () => PlanTree | undefined;
	setTree: (tree: PlanTree) => void;
	/** Queue the probe → teach handoff after this turn ends. */
	queueHandoff: () => void;
}

export interface ToolOutcome {
	text: string;
	isError: boolean;
	details?: unknown;
	/** End the turn after this batch (question/problem poses). */
	terminate?: boolean;
	/** In-memory placeholder only: never persisted (the learner's answer becomes the result). */
	placeholder?: boolean;
}

export interface Tool {
	name: string;
	description: string;
	parameters: Schema;
	execute: (input: Record<string, unknown>, ctx: ToolContext) => ToolOutcome;
}

export function invalidInput(toolName: string, problems: string[]): ToolOutcome {
	return { text: `Invalid tool input for tool "${toolName}":\n${problems.map((p) => `- ${p}`).join("\n")}`, isError: true, details: { problems } };
}

/** Heal → schema validation → the tool's own refinements. */
export function runTool(tool: Tool, rawArgs: unknown, ctx: ToolContext): ToolOutcome {
	const args = heal(rawArgs, tool.parameters);
	const problems = validate(args, tool.parameters);
	if (problems.length > 0) return invalidInput(tool.name, problems);
	return tool.execute(args as Record<string, unknown>, ctx);
}

const questionPosed = (): ToolOutcome => ({ text: QUESTION_POSED_TEXT, isError: false, terminate: true, placeholder: true });

// ─── question tool descriptions (upstream, mechanics only) ─────────────────

export const quizExampleBody = {
	question: "A signal is $y=\\sin(2x)$ and $\\frac{dx}{dt}=3$. What is $\\frac{dy}{dt}$?",
	options: [
		{ label: "$6\\cos(2x)$", value: "a" },
		{ label: "$2\\cos(2x)$", value: "b" },
		{ label: "$3\\cos(2x)$", value: "c" },
	],
	explanation:
		"The phase changes twice as fast as $x$; multiply by the sine's slope:\n$$\n\\frac{dy}{dt}=\\cos(2x)\\cdot2\\cdot3=6\\cos(2x)\n$$",
	correctAnswer: "a",
};

function quizDescription(delta: { name: "quiz" | "probe"; nodeId: boolean; types: boolean }): string {
	const base =
		"Ask the learner a GRADED question with a known correct answer, then instantly grade and give feedback. " +
		"Unlike ask_user_question (which collects preferences/decisions with no right answer), " +
		delta.name +
		" always has a " +
		"correct answer supplied by you, marks the learner's selection right/wrong, reveals the correct answer, and " +
		"can show an explanation. Options-only: single-select or multi-select, plus an automatic 'I don't know' " +
		"choice so the learner can signal a genuine gap instead of guessing. An always-present optional thinking " +
		"field lets the learner attach his reasoning to ANY answer; it reaches you only when non-empty. " +
		"No free-text answers — for non-graded questions use ask_user_question instead. " +
		(delta.types
			? "Every call declares `type` — the question's role in the teaching cycle; the field's own description says when each kind fires. "
			: "") +
		(delta.nodeId
			? "Set `nodeId` (required) to the plan node this question is about — validated at call time against the session's plan map. For off-map checks use ask_user_question. "
			: "") +
		"ONE question per turn: call a single " +
		delta.name +
		", then end your turn — his answer determines the next.";
	const example = delta.nodeId ? { type: "check", nodeId: "chain-rule", ...quizExampleBody } : quizExampleBody;
	return (
		base +
		"\nExample arguments — copy the escaping exactly: inside JSON strings a LaTeX backslash is \\\\ and a newline is \\n.\n```json\n" +
		JSON.stringify(example, null, 2) +
		"\n```" +
		(delta.nodeId ? " The example's nodeId is illustrative — copy an exact id from this session's plan_init." : "")
	);
}

function explainDescription(name: "explain" | "recall", nodeId: boolean): string {
	return (
		"Ask the learner to EXPLAIN something in his own words — a graded check with NO options: he types a free-text " +
		"answer. Unlike ask_user_question (no right answer), " +
		name +
		" always has one. THE COMMITMENT RULE: " +
		"correctAnswer is the FULL correct answer in your own words, reasoning included, COMMITTED before he ever " +
		"sees the question. When his answer returns, grade it strictly against the commitment — never revise it " +
		"after seeing his words. He sees the committed answer on submit. " +
		(nodeId
			? "Set `nodeId` (required) to the plan node this question is about — validated at call time against the session's plan map. "
			: "") +
		"ONE question per turn: call a single " + name + ", then end your turn — his answer determines the next."
	);
}

function nodeIdProblem(ctx: ToolContext, nodeId: unknown): string | null {
	const known = ctx.tree()?.nodes.map((n) => n.id) ?? [];
	if (typeof nodeId === "string" && known.includes(nodeId)) return null;
	return (
		`nodeId "${String(nodeId)}" matches no node in this session's plan map. ` +
		(known.length > 0
			? `Copy one of your plan_init slugs exactly (${known.slice(0, 5).join(", ")}${known.length > 5 ? ", …" : ""}).`
			: "No plan map exists yet — call plan_init before posing quizzes.")
	);
}

const quizProblemsOf = (input: Record<string, unknown>) =>
	quizInputProblems({
		options: input.options as RawOption[],
		correctAnswer: input.correctAnswer as string | string[],
		multiSelect: input.multiSelect as boolean | undefined,
	});

// ─── the tools ──────────────────────────────────────────────────────────────

export const askUserQuestionTool: Tool = {
	name: "ask_user_question",
	description:
		"Ask the learner a single question and pause until they answer. NOT graded — there is no correct answer. " +
		"Use when requirements are ambiguous, preferences are needed, a decision would materially affect the lesson, " +
		"or you need an open-ended response. ONE question per turn: call a single ask_user_question, then end your " +
		"turn — his answer determines the next.",
	parameters: askSchema,
	execute: (input) => {
		const problems = askOptionProblems((input.options as RawOption[] | undefined) ?? []);
		return problems.length > 0 ? invalidInput("ask_user_question", problems) : questionPosed();
	},
};

export const probeQuizTool: Tool = {
	name: "probe",
	description: quizDescription({ name: "probe", nodeId: false, types: false }),
	parameters: probeQuizSchema,
	execute: (input) => {
		const problems = quizProblemsOf(input);
		return problems.length > 0 ? invalidInput("probe", problems) : questionPosed();
	},
};

export const probeRecallTool: Tool = {
	name: "recall",
	description: explainDescription("recall", false),
	parameters: probeExplainSchema,
	execute: (input) => {
		const problems = explainInputProblems({ correctAnswer: String(input.correctAnswer) });
		return problems.length > 0 ? invalidInput("recall", problems) : questionPosed();
	},
};

export const teachQuizTool: Tool = {
	name: "quiz",
	description: quizDescription({ name: "quiz", nodeId: true, types: true }),
	parameters: teachQuizSchema,
	execute: (input, ctx) => {
		const problems = quizProblemsOf(input);
		const nodeProblem = nodeIdProblem(ctx, input.nodeId);
		if (nodeProblem) problems.push(nodeProblem);
		return problems.length > 0 ? invalidInput("quiz", problems) : questionPosed();
	},
};

export const teachExplainTool: Tool = {
	name: "explain",
	description: explainDescription("explain", true),
	parameters: teachExplainSchema,
	execute: (input, ctx) => {
		const problems = explainInputProblems({ correctAnswer: String(input.correctAnswer) });
		const nodeProblem = nodeIdProblem(ctx, input.nodeId);
		if (nodeProblem) problems.push(nodeProblem);
		return problems.length > 0 ? invalidInput("explain", problems) : questionPosed();
	},
};

export const probeDoneSchema = obj({
	assessment: obj(
		{
			strands: arr(
				obj({
					strand: str("The dependency strand (e.g. 'the derivative as a limit') — a name the plan can hang a node on."),
					assessment: str(
						"Where his edge sits on this strand: the floor (what he reliably gets right), the ceiling (where it runs out), " +
							"misconceptions found, and what the lesson should build from.",
					),
				}),
				"Every strand the planned lesson will depend on, each with your read of his edge on it.",
				1,
			),
			summary: str("Optional overall synthesis: his apparent goal and where the teaching should enter."),
		},
		["summary"],
		"The learner assessment — the probe's distilled output.",
	),
});

export const probeDoneTool: Tool = {
	name: "probe_done",
	description:
		"Conclude the probing phase and hand off to the teaching phase. Call this ONCE, when the probe is " +
		"complete: every strand the lesson depends on is bracketed (a floor he reliably gets right AND a " +
		"ceiling where it runs out), and his learning goal is concrete. The input IS the learner assessment — " +
		"one strand per dependency the lesson will rest on, with your read of where his edge sits on it " +
		"(floor, ceiling, misconceptions, what to build from). It streams to the learner live and becomes " +
		"the handoff artifact the teacher plans from. Refused while a question is still open, and after " +
		"the probe is already concluded. After it succeeds, say your closing sentence and end your turn.",
	parameters: probeDoneSchema,
	execute: (_input, ctx) => {
		const messages = ctx.messages();
		if (pendingQuestions(messages).length > 0) {
			return {
				text:
					"A question is still open — resolve it (or let him answer) before concluding the probe. " +
					"probe_done only fires with no question outstanding.",
				isError: true,
			};
		}
		if (probeConcluded(messages)) {
			return { text: "The probe is already concluded — probe_done fires exactly once.", isError: true };
		}
		ctx.queueHandoff();
		return { text: PROBE_DONE_ACK_TEXT, isError: false, details: { ok: true } };
	},
};

export const planInitTool: Tool = {
	name: "plan_init",
	description:
		"Write or REWRITE this session's plan map — the dependency graph the learner follows live in the plan window. " +
		"Call once right after the probe concludes, to present the map; re-call whenever the map is wrong (the new block replaces the old tree). " +
		"A mermaid graph block (any direction): one node per line (`slug[Short Title]` — slugs are permanent lowercase ids: a-z, 0-9, hyphens/underscores), " +
		"`-->` edges meaning 'from must be understood before to' (chains fine). 5–15 nodes: a map, not a syllabus — one reasoning step per node, compress. " +
		"Every check you fire names the node it assesses via `nodeId`; where the lesson stands derives from those tags.",
	parameters: obj({
		mermaid: str(
			"A mermaid graph block (any direction), e.g.:\ngraph TD\n  primitives[Number primitives] --> operators[Arithmetic operators] --> expressions[Evaluating expressions]\n" +
				"The only strict rule: ids are permanent lowercase slugs (a-z, 0-9, hyphens/underscores) — checks reference them via nodeId. " +
				"Titles are free single-line text; `-->` means 'from = prerequisite' (chains fine); no subgraphs, styles, or classes.",
			{ minLength: 1 },
		),
	}),
	execute: (input, ctx) => {
		const parsed = parseMermaidPlan(String(input.mermaid));
		if (!parsed.ok || !parsed.plan) return { text: JSON.stringify({ ok: false, error: parsed.problems.join("\n") }), isError: true };
		ctx.setTree(parsed.plan);
		return {
			text: JSON.stringify({ ok: true, nodeIds: parsed.plan.nodes.map((n) => n.id), reminder: PLAN_NODE_IDS_REMINDER }),
			isError: false,
			details: { ok: true, tree: parsed.plan },
		};
	},
};

export const problemSchema = obj(
	{
		statement: str(
			"REQUIRED — the problem as the learner sees it (markdown + LaTeX). Must be self-contained and " +
				"solvable from the session's material. NEVER announces the target proposition.",
		),
		mode: literalUnion(
			["recall", "discrimination", "composition"],
			"REQUIRED — the demand mode: recall, discrimination, or composition (bare words, no quotes).",
		),
		modelSolution: str(
			"REQUIRED — the full solution, moves in order, committed BEFORE the learner sees the problem. This IS the reveal — conclude shows it verbatim; never re-author it.",
		),
	},
	[],
);

export const problemTool: Tool = {
	name: "problem",
	description:
		"Pose one practice problem. Ends the turn — the learner works in the thinking field; their thinking " +
		"traces and answer commits arrive back as labeled messages. The modelSolution rides this call's " +
		"arguments and stays hidden from the learner until you conclude (conclude shows it verbatim — the " +
		"reveal needs no new field). Only one problem may be active — conclude it before posing the next.",
	parameters: problemSchema,
	execute: (_input, ctx) => {
		if (activeProblem(ctx.messages())) {
			return invalidInput("problem", ["a problem is already active — call conclude on it before posing the next one"]);
		}
		return { text: PROBLEM_POSED_TEXT, isError: false, terminate: true };
	},
};

export const concludeSchema = obj({
	outcome: literalUnion(
		["solved", "solvedWithHints", "movedOn", "surrendered", "dismissed"],
		"REQUIRED — the outcome: solved, solvedWithHints, movedOn, or surrendered — bare words, no quotes (dismissed is synthesized, never yours).",
	),
	verdict: str(
		"REQUIRED — the plain-language verdict: what was credited, where it broke. On a wrong answer: localize the break, do NOT give the correction.",
	),
	rung: anyOf(
		[literalUnion(["R0", "R1", "R2", "R3", "R4", "R5"]), { type: "null" }],
		"REQUIRED — the hint-ladder rung the problem needed: R0 through R5, or null = no hint was given (bare, no quotes).",
	),
	missClass: anyOf(
		[literalUnion(["cue", "discrimination", "execution", "careless", "structural"]), { type: "null" }],
		"REQUIRED — the miss classification: cue, discrimination, execution, careless, or structural — or null = no miss (bare, no quotes).",
	),
	retest: bool("REQUIRED — true marks the problem for a fresh-surface retest before the session ends."),
});

export const concludeTool: Tool = {
	name: "conclude",
	description:
		"Conclude the active problem: records the outcome + verdict, reveals the committed solution, and frees " +
		"the learner's composer. After the result, say your closing words about the learner's work if useful, then " +
		"END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's " +
		"explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, " +
		"answer their questions about the concluded one. Nothing may conclude unless a problem is active.",
	parameters: concludeSchema,
	execute: (_input, ctx) => {
		if (!activeProblem(ctx.messages())) return invalidInput("conclude", ["no active problem to conclude — pose one first"]);
		return { text: CONCLUDE_ACK_TEXT, isError: false };
	},
};

/** The registry each agent gets. Quizzing mechanic picks probe/quiz (choice) or recall/explain (free). */
export function toolsFor(agent: "prober" | "teacher" | "practice", mechanic: QuizMechanic): Tool[] {
	if (agent === "practice") return [problemTool, concludeTool];
	if (agent === "prober") {
		return [mechanic === "free" ? probeRecallTool : probeQuizTool, askUserQuestionTool, probeDoneTool];
	}
	return [mechanic === "free" ? teachExplainTool : teachQuizTool, askUserQuestionTool, planInitTool];
}
