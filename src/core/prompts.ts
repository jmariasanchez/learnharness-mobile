/**
 * Prompt composition: the same rules as the desktop loader
 * (upstream src/agent/prompt-segments.ts + composeInstructions):
 *
 *   prober / teacher: system-prompt.md → sorted own fragments → sorted shared/
 *   practice:         sorted practice/ fragments → allowlisted shared/ appendix
 *
 * Fragments are trimmed, empties dropped, joined with "\n\n---\n\n".
 * Mobile adds one trailing host fragment (prompts/mobile/) that tells the
 * agent which desktop-only tools are absent; the upstream text is untouched.
 */
import { PROMPT_SOURCES } from "./prompts.generated";

export type AgentKind = "prober" | "teacher" | "practice";

/** A prompt fragment: numeric order key + .md. Nothing else loads. */
export const FRAGMENT_RE = /^\d+-[\w.-]+\.md$/;

/** Shared fragments the PRACTICE agent composes (upstream allowlist). */
export const PRACTICE_SHARED_FRAGMENTS = [
	"10-voice.md",
	"15-accuracy.md",
	"16-mental-model.md",
	"35-side-conversations.md",
	"40-formatting.md",
];

export interface PromptSegment {
	path: string;
	text: string;
}

function fragmentsIn(dir: string, allow?: readonly string[]): string[] {
	return Object.keys(PROMPT_SOURCES)
		.filter((p) => {
			const [d, file, extra] = p.split("/");
			return d === dir && file !== undefined && extra === undefined && FRAGMENT_RE.test(file) && (!allow || allow.includes(file));
		})
		.sort();
}

export function listSegments(agent: AgentKind): PromptSegment[] {
	const paths: string[] = agent === "practice" ? [] : ["system-prompt.md"];
	paths.push(...fragmentsIn(agent));
	paths.push(...fragmentsIn("shared", agent === "practice" ? PRACTICE_SHARED_FRAGMENTS : undefined));
	paths.push(...fragmentsIn("mobile"));
	return paths.map((path) => ({ path, text: PROMPT_SOURCES[path] ?? "" }));
}

export function composeInstructions(agent: AgentKind, overrides: Record<string, string> = {}): string {
	return listSegments(agent)
		.map((s) => (overrides[s.path] ?? s.text).trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}
