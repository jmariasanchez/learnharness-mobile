/**
 * Question core: the quiz / explain / ask schemas, the authoring contract
 * (schema-valid ⇔ gradeable), shuffling, grading, and the compact answer
 * the model receives. Port of upstream src/core/question-core.ts.
 */
import { anyOf, arr, bool, literalUnion, obj, str, stripModelValueDebris, type Schema } from "./schema";

export interface QuizOption {
	label: string;
	value: string;
}

// ─── schemas (descriptions verbatim from upstream) ──────────────────────────

const quizOption = obj(
	{
		label: str("Display label for the answer option — a bare claim, no reasoning"),
		value: str("Optional machine-readable value returned for the option. Defaults to the label."),
	},
	["value"],
);

const askOption = obj(
	{
		label: str("Display label for the answer option — a bare claim, no reasoning"),
		value: str("Optional machine-readable value returned for the option. Defaults to the label."),
		description: str("Optional extra detail shown below the option"),
	},
	["value", "description"],
);

const details = str("Optional extra context or instructions shown under the question.");

const quizBaseProps: Record<string, Schema> = {
	question: str(
		"The single quiz question to ask. ONE question per turn: ask, then end your turn — the answer determines the next question.",
	),
	options: arr(
		quizOption,
		"REQUIRED. The answer options (2 or more) as a JSON ARRAY of option objects — never a " +
			"JSON-encoded string. Options only — there is no free-text mode. " +
			"Give each option a stable `value`; you reference the correct one by that value in correctAnswer. " +
			"Never add your own 'I don't know' option — that choice is added for you.",
		2,
	),
	multiSelect: bool("Set to true when more than one option is correct and the learner must select all of them."),
	explanation: str(
		"REQUIRED. Explanation revealed AFTER the learner answers (shown whether they got it right or wrong). " +
			"Use it to reinforce why the correct answer is correct. It is written BEFORE correctAnswer by design: " +
			"reason it out first, then commit the answer the reasoning supports.",
	),
	correctAnswer: anyOf(
		[str(), arr(str())],
		"REQUIRED. The correct answer as the option value(s) — the `value` field of the option you intend. " +
			'Single-select: a single string (e.g. "mercury"). Multi-select: an array of strings (e.g. ["belize", "niue"]); ' +
			"the learner is only correct if their selection matches this set exactly. " +
			"Always pass the value, not a position number — this is self-checking and prevents miscounting. " +
			"A value that matches no option fails validation and the call is returned to you to fix.",
	),
	details,
};

const predictCheckType = literalUnion(
	["predict", "check"],
	"REQUIRED — the question's role in the teaching cycle, as a bare word (no quotes): predict = posed BEFORE " +
		"you teach the step (its own turn; the learner answers, then your teaching resolves it — arrives open, never " +
		"collapsed); check = posed AFTER the step's teaching is complete (arrives collapsed behind the Check your " +
		"understanding reveal). ONE question per turn either way.",
);

const nodeIdField = str(
	"REQUIRED plan-tree node id this question is about — must EXACTLY match one of this session's " +
		"plan_init node slugs (validated at call time; a mismatched id is rejected back to you). " +
		"The lesson's position on the map derives from these tags (the node the latest tagged question is about is " +
		"where the map stands; earlier ones count as visited). A node takes as many questions as it deserves: stay on " +
		"one node for as many turns as the understanding needs — one reasoning step at a time, never rush forward. " +
		"For off-map checks use ask_user_question.",
);

export const probeQuizSchema = obj(quizBaseProps, ["multiSelect", "details"]);
export const teachQuizSchema = obj({ type: predictCheckType, nodeId: nodeIdField, ...quizBaseProps }, [
	"multiSelect",
	"details",
]);

const explainBaseProps: Record<string, Schema> = {
	question: str(
		"The single question to ask. ONE question per turn: ask, then end your turn — the answer determines the next.",
	),
	correctAnswer: str(
		"REQUIRED. The full correct answer in your own words, reasoning included — COMMITTED before the learner " +
			"ever sees the question. The commitment is immutable: when his answer returns, grade it strictly against this " +
			"text — never revise the commitment after seeing his words, and never mark a wrong answer right to be kind. " +
			"It is shown to him on submit; your next reply grades the nuance of what he wrote.",
	),
	details,
};
export const probeExplainSchema = obj(explainBaseProps, ["details"]);
export const teachExplainSchema = obj({ type: predictCheckType, nodeId: nodeIdField, ...explainBaseProps }, ["details"]);

export const askSchema = obj(
	{
		question: str(
			"The single question to ask the learner. ONE question per turn: ask, then end your turn — the answer determines the next question.",
		),
		details,
		options: arr(
			askOption,
			"Optional multiple-choice options. Omit for free-form text input. " +
				"The learner can always choose 'Other' and type a custom answer when options are provided.",
			2,
		),
		multiSelect: bool("Set to true to allow multiple answers to the same question."),
	},
	["details", "options", "multiSelect"],
);

// ─── authoring contract ─────────────────────────────────────────────────────

export interface RawOption {
	label: string;
	value?: string;
	description?: string;
}

function optionProblems(options: RawOption[]): { problems: string[]; keys: string[] } {
	const problems: string[] = [];
	const keys: string[] = [];
	options.forEach((option, i) => {
		const label = option.label.trim();
		if (label.length === 0) {
			problems.push(`options[${i}].label is empty — every option needs a label.`);
			return;
		}
		const key = option.value?.trim() || label;
		if (keys.includes(key)) problems.push(`Two options resolve to the same value "${key}" — options must be distinct.`);
		keys.push(key);
	});
	return { problems, keys };
}

export function askOptionProblems(options: RawOption[]): string[] {
	return optionProblems(options).problems;
}

export function coerceCorrectAnswer(correctAnswer: string | string[], optionValues: readonly string[]): string[] {
	const clean = (value: string): string => {
		const trimmed = value.trim();
		return optionValues.includes(trimmed) ? trimmed : stripModelValueDebris(value);
	};
	if (Array.isArray(correctAnswer)) return correctAnswer.map(clean);
	const trimmed = correctAnswer.trim();
	if (optionValues.includes(trimmed)) return [trimmed];
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) return parsed.map((v) => clean(String(v)));
		} catch {
			// a literal value
		}
	}
	return [clean(correctAnswer)];
}

export function quizInputProblems(input: {
	options: RawOption[];
	correctAnswer: string | string[];
	multiSelect?: boolean;
}): string[] {
	const { problems, keys } = optionProblems(input.options);
	const unique = [...new Set(coerceCorrectAnswer(input.correctAnswer, keys))];
	if (unique.length === 0 || unique.some((v) => v.length === 0)) {
		problems.push("correctAnswer is required — provide the value (or label) of the correct option(s).");
		return problems;
	}
	for (const v of unique) {
		if (!keys.includes(v)) {
			problems.push(
				`correctAnswer "${v}" does not match any option value. Valid values: ${keys.map((k) => `"${k}"`).join(", ")}. ` +
					"Copy the exact value (or label) of the intended option — never a paraphrase or slug.",
			);
		}
	}
	if (unique.length > 1 && input.multiSelect !== true) {
		problems.push(
			`correctAnswer lists ${unique.length} values but multiSelect is not true — a single-select question with several ` +
				"correct answers can never be answered correctly. Set multiSelect: true, or make exactly one option correct.",
		);
	}
	return problems;
}

export function explainInputProblems(input: { correctAnswer: string }): string[] {
	return input.correctAnswer.trim().length === 0
		? ["correctAnswer is required — commit to the full correct answer BEFORE posing the question."]
		: [];
}

// ─── display + grading ──────────────────────────────────────────────────────

export function normalizeOptions(options: RawOption[] | string | undefined): Array<QuizOption & { description?: string }> {
	let list: unknown = options;
	if (typeof list === "string") {
		try {
			list = JSON.parse(list);
		} catch {
			list = [];
		}
	}
	if (!Array.isArray(list)) return [];
	return (list as RawOption[])
		.filter((o) => o && typeof o.label === "string" && o.label.trim().length > 0)
		.map((o) => ({
			label: o.label.trim(),
			value: o.value?.trim() || o.label.trim(),
			...(o.description?.trim() ? { description: o.description.trim() } : {}),
		}));
}

/** Deterministic per-question shuffle (stable across reloads). */
export function shuffleOptions<T>(options: readonly T[], seed: string): T[] {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
	const rand = () => {
		h += 0x6d2b79f5;
		let t = h;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const out = [...options];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/** Correct option values → 1-based display indices (run AFTER shuffling). */
export function resolveCorrect(correctAnswer: string | string[], options: QuizOption[]): number[] {
	const values = coerceCorrectAnswer(correctAnswer, options.map((o) => o.value));
	const byValue = new Map(options.map((o, i) => [o.value, i + 1]));
	const indices = values.map((v) => byValue.get(v.trim())).filter((i): i is number => i !== undefined);
	return [...new Set(indices)].sort((a, b) => a - b);
}

export function isCorrect(selected: number[], correct: number[]): boolean {
	if (selected.length !== correct.length) return false;
	const a = [...selected].sort((x, y) => x - y);
	const b = [...correct].sort((x, y) => x - y);
	return a.every((v, i) => v === b[i]);
}

/** Confidence slider stops: raw probability (%) that the pick is correct. */
export const CONFIDENCE_STOPS: readonly number[] = [0, 30, 50, 70, 90, 100];
export const DEFAULT_CONFIDENCE_INDEX = 2;

export type QuestionKind = "quiz" | "ask" | "explain";
export type QuizQuestionType = "predict" | "check";

export interface OptionAnswer {
	label: string;
	value: string;
	index: number;
}

/** The learner's full answer record (rides the tool result's details). */
export interface QuestionAnswerData {
	kind: QuestionKind;
	tool: string;
	questionType?: QuizQuestionType;
	questionText: string;
	options?: { index: number; label: string }[];
	dontKnow: boolean;
	answers: OptionAnswer[];
	other?: string;
	text?: string;
	thinking?: string;
	readingThinking?: string;
	confidence?: number;
	correct?: boolean;
	correctIndices?: number[];
	committed?: string;
	explanation?: string;
	dismissed?: boolean;
	answeredAt: string;
}

/** What the model sees: the learner's side only (the call already holds the rest). */
export function compactAnswerForModel(ad: QuestionAnswerData): Record<string, unknown> {
	if (ad.dismissed) return { kind: ad.kind, dismissed: true };
	const out: Record<string, unknown> = { kind: ad.kind };
	if (ad.dontKnow) out.dontKnow = true;
	if (Array.isArray(ad.answers) && ad.answers.length > 0) out.answers = ad.answers.map((a) => ({ index: a.index, label: a.label }));
	if (ad.text) out.text = ad.text;
	if (ad.other) out.other = ad.other;
	if (ad.correct !== undefined && !ad.dontKnow) out.correct = ad.correct;
	if (ad.confidence !== undefined) out.confidence = ad.confidence;
	if (ad.thinking) out.thinking = ad.thinking;
	if (ad.readingThinking) out.thinkingWhileReading = ad.readingThinking;
	return out;
}

/** Question tools: their calls end the turn and wait for the learner. */
export const QUESTION_TOOLS = ["quiz", "explain", "probe", "recall", "ask_user_question"] as const;
export const TEACH_QUIZ_TOOLS = ["quiz", "explain"] as const;

export function questionKindOf(tool: string): QuestionKind {
	if (tool === "ask_user_question") return "ask";
	if (tool === "explain" || tool === "recall") return "explain";
	return "quiz";
}

/** The reveal law: a teach-phase CHECK collapses behind the reveal; a prediction never does. */
export function questionNeedsReveal(tool: string, input: { type?: unknown } | null | undefined): boolean {
	if (tool !== "quiz" && tool !== "explain") return false;
	const raw = typeof input?.type === "string" ? stripModelValueDebris(input.type) : undefined;
	return raw !== "predict";
}
