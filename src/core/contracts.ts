/**
 * Model-facing texts, single-sourced. Every string here is copied verbatim
 * from the desktop LearnHarness (src/core/contracts/*.ts,
 * src/agent/tool-execute.ts, src/agent/tools/plan.ts) so the agents see
 * exactly the protocol they were tuned on.
 */

/** probe_done ack (upstream core/contracts/probe.ts). */
export const PROBE_DONE_ACK_TEXT =
	"Assessment recorded — it is shown to the learner now and the teacher plans from it. Say your closing sentence and end your turn; the teaching phase takes over from here.";

/** The probe → teach handoff wake (upstream core/contracts/chat.ts). */
export const HANDOFF_TEXT =
	"Next: plan the full teaching arc from my current understanding to the goal understanding. " +
	"Apply the teaching methodology in your system prompt, and find the optimal way to teach me this. " +
	"Find the unconditional truths, plan the motivated derivations/discoveries, so every reasoning step has to land as obviously true. " +
	"Take your time here and really think this through. " +
	"When it's genuinely reasoned out, call plan_init and present the plan; I'll accept it or ask for changes.";

/** Practice submission label. */
export const THINKING_LABEL = "Your thinking";

export const CONCLUDE_ACK_TEXT =
	"Problem concluded. Say your closing words about the learner's work if useful, then END YOUR TURN — no further tool calls. The next problem is NEVER posed here: it waits for the learner's explicit go-ahead (a *Next problem* message, or their own words asking for the next one). Between problems, answer their questions about the concluded one.";

export const NEXT_PROBLEM_TEXT =
	"[NEXT PROBLEM] — the learner's explicit go-ahead: pose the next problem now per the selection rules, or wrap the session in text if the arc is complete.";

/** An aborted turn's unanswered question calls (upstream native-messages.ts). */
export const INTERRUPTED_TEXT =
	"The question was interrupted — the learner never answered; continue without holding a result for it.";

/** The placeholder a posed question returns in-memory (never persisted). */
export const QUESTION_POSED_TEXT =
	"Question posed — the turn ends here; the learner's graded answer arrives as this call's result.";

export const PROBLEM_POSED_TEXT =
	"Problem posed — the turn ends here; the learner's thinking traces and answer commits arrive as labeled messages.";

export const PLAN_NODE_IDS_REMINDER =
	"These are the plan's node ids — the only valid nodeId values for every quiz and explain call from here on. Reference them exactly.";
