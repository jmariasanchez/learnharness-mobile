import { fetch as expoFetch } from "expo/fetch";
import { demoEngine } from "../llm/demo";
import { responsesEngine, type FetchLike, type ModelEngine } from "../llm/responses";
import { chatGPTAccessToken } from "./chatgpt";
import { getApiKey, type Provider } from "./storage";

export function engineFor(provider: Provider | string | undefined): ModelEngine {
	if (provider === "chatgpt") {
		return responsesEngine({ label: "ChatGPT", chatgpt: true, credential: chatGPTAccessToken, fetch: expoFetch as unknown as FetchLike });
	}
	if (provider === "apikey") {
		return responsesEngine({
			label: "OpenAI API",
			chatgpt: false,
			credential: async () => {
				const key = await getApiKey();
				if (!key) throw new Error("invalid_api_key: no OpenAI API key saved");
				return key;
			},
			fetch: expoFetch as unknown as FetchLike,
		});
	}
	return demoEngine();
}

export const PROVIDER_LABEL: Record<string, string> = {
	chatgpt: "ChatGPT",
	apikey: "OpenAI API key",
	demo: "Demo (offline)",
};
