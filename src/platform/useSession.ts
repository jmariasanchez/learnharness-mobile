/**
 * The session controller: owns one session record, runs turns, persists
 * every update, and exposes the learner actions (send, answer, think,
 * next, dismiss, stop, retry).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { runTurn } from "../core/agent";
import type { QuestionAnswerData } from "../core/questions";
import {
	activeProblem,
	answerResult,
	dismissalPair,
	nextMarker,
	pendingQuestions,
	thinkingMarker,
	userMessage,
	type Message,
	type Session,
	type ToolCallBlock,
} from "../core/session";
import { engineFor } from "./engine";
import { loadSession, loadSettings, saveSession } from "./storage";

export interface LiveState {
	agent: string;
	text: string;
	reasoning: string;
	toolName: string | null;
}

const EMPTY_LIVE: LiveState = { agent: "", text: "", reasoning: "", toolName: null };

export function useSessionController(id: string, autostart: boolean) {
	const [session, setSession] = useState<Session | null>(null);
	const [running, setRunning] = useState(false);
	const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
	const [error, setError] = useState<string | null>(null);
	const sessionRef = useRef<Session | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const started = useRef(false);

	const commit = useCallback((next: Session) => {
		sessionRef.current = next;
		setSession(next);
		void saveSession(next);
	}, []);

	const run = useCallback(
		async (start: Session) => {
			if (abortRef.current) return;
			const controller = new AbortController();
			abortRef.current = controller;
			setRunning(true);
			setError(null);
			setLive(EMPTY_LIVE);
			try {
				const settings = await loadSettings();
				const outcome = await runTurn(
					start,
					{ engine: engineFor(start.provider), reasoningEffort: settings.reasoningEffort, signal: controller.signal },
					{
						onUpdate: (s) => {
							commit(s);
							setLive((l) => ({ ...l, text: "", reasoning: "", toolName: null }));
						},
						onCallStart: (agent) => setLive({ ...EMPTY_LIVE, agent }),
						onStream: (e) =>
							setLive((l) =>
								e.type === "text_delta"
									? { ...l, text: l.text + e.delta }
									: e.type === "reasoning_delta"
										? { ...l, reasoning: l.reasoning + e.delta }
										: e.type === "tool_call_start"
											? { ...l, toolName: e.name }
											: l,
							),
					},
				);
				if (outcome.error) setError(outcome.error);
			} catch (err) {
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				abortRef.current = null;
				setRunning(false);
				setLive(EMPTY_LIVE);
			}
		},
		[commit],
	);

	useEffect(() => {
		let alive = true;
		void loadSession(id).then((s) => {
			if (!alive || !s) return;
			sessionRef.current = s;
			setSession(s);
			const last = s.messages.at(-1);
			if (autostart && !started.current && last && last.role === "user") {
				started.current = true;
				void run(s);
			}
		});
		return () => {
			alive = false;
			abortRef.current?.abort();
		};
	}, [id, autostart, run]);

	const append = useCallback(
		(messages: Message[], thenRun = true) => {
			const s = sessionRef.current;
			if (!s) return;
			const next = { ...s, messages: [...s.messages, ...messages], updatedAt: Date.now() };
			commit(next);
			if (thenRun) void run(next);
		},
		[commit, run],
	);

	const send = useCallback((text: string) => append([userMessage(text)]), [append]);

	/** Sibling questions are answered without inference until the last one resolves. */
	const answer = useCallback(
		(call: ToolCallBlock, data: QuestionAnswerData) => {
			const s = sessionRef.current;
			if (!s) return;
			const remaining = pendingQuestions(s.messages).filter((q) => q.id !== call.id);
			append([answerResult(call, data)], remaining.length === 0);
		},
		[append],
	);

	const submitThinking = useCallback(
		(text: string) => {
			const s = sessionRef.current;
			const problem = s ? activeProblem(s.messages) : null;
			if (problem) append([thinkingMarker(problem.id, text)]);
		},
		[append],
	);

	const nextProblem = useCallback(() => append([nextMarker()]), [append]);

	const dismissProblem = useCallback(() => {
		const s = sessionRef.current;
		const problem = s ? activeProblem(s.messages) : null;
		if (problem) append(dismissalPair(problem.id), false);
	}, [append]);

	const stop = useCallback(() => abortRef.current?.abort(), []);
	const retry = useCallback(() => {
		if (sessionRef.current) void run(sessionRef.current);
	}, [run]);

	return { session, running, live, error, send, answer, submitThinking, nextProblem, dismissProblem, stop, retry };
}
