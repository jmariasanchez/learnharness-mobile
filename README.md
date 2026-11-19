# LearnHarness Mobile

A React Native (Expo) port of [LearnHarness](https://github.com/amosblomqvist/learnharness), the AI tutor that measures where your understanding ends, plans a path to your goal, and teaches one reasoning step at a time. Runs on iOS and Android.

This is the mobile sibling of the desktop app. It keeps the parts that make LearnHarness what it is:

- **Prompts, verbatim.** `prompts/` is copied unchanged from upstream `src/agent/prompts/` and composed with the same rules: prober and teacher get `system-prompt.md` + their fragments + `shared/`, practice gets its own fragments + the allowlisted shared ones, joined with `\n\n---\n\n`. The only addition is `prompts/mobile/90-host.md`, which tells the agent which desktop-only tools are absent.
- **The agent loop.** Probe → plan → teach, with the `probe_done` handoff marker and an immediate teacher turn. Practice mode has `problem` / `conclude`, thinking submissions, Next and Dismiss.
- **Tool contracts.** Same tool names, schemas, descriptions, and model-facing acknowledgement texts (`src/core/contracts.ts`), plus the same answer grading, confidence stops, and reveal rules.

Left out on purpose: the PDF and source library, web search, side chat, voice, and every provider besides OpenAI.

## Model access

Pick one in Settings:

| Provider | How |
| --- | --- |
| **ChatGPT plan** | *Sign in with ChatGPT* (OAuth + PKCE through a loopback on `127.0.0.1`, finished in an in-app auth session). Usage is covered by eligible plans. |
| **OpenAI API key** | Stored in the device keychain (SecureStore). Billed to your API account. |
| **Demo** | An offline scripted engine that walks through the whole flow without calling a model. This is the default. |

Requests go directly from the device to the OpenAI Responses API (`store: false`, streamed, encrypted reasoning replayed). No server sits in between.

## Develop

Requires [bun](https://bun.sh), Xcode (for iOS), and optionally the Android SDK.

```sh
bun install
bun run check          # prompts up to date + typecheck + unit tests
bun run ios            # build and launch in the iOS simulator
bun run android        # needs Android SDK / emulator
```

After editing anything in `prompts/`, regenerate the bundled copy:

```sh
bun run prompts
```

End-to-end flows (demo provider, iOS simulator, [Maestro](https://maestro.dev)) cover goal question, probe, handoff, plan, predict, reveal-collapsed check, and practice solve / next / dismiss:

```sh
bun run ios              # app + Metro running on a booted simulator
maestro test e2e/        # screenshots land in e2e/out/
```

## Layout

```
prompts/               verbatim upstream prompt fragments (+ mobile/90-host.md)
scripts/build-prompts.ts  prompts/ -> src/core/prompts.generated.ts
src/core/              pure logic, no React Native (bun-testable)
  agent.ts             runTurn: one agent per turn, probe->teach handoff
  tools.ts             tool registries per agent
  questions.ts         quiz/explain/ask schemas, grading, reveal law
  plan.ts              mermaid plan parsing, statuses, rendering
  session.ts           message model, markers, phase helpers
  contracts.ts         model-facing tool texts
src/llm/               Responses API transport, SIWC protocol, demo engine
src/platform/          storage, ChatGPT sign-in runtime, engine selection, session hook
src/ui/                transcript, question dock, WebView renderer (markdown, KaTeX, mermaid)
src/app/               Expo Router screens
tests/                 bun tests
e2e/                   Maestro flows (demo provider)
```

## License

AGPL-3.0, same as upstream. See `LICENSE`.
