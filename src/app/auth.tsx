// Landing target for learnharness://auth after the ChatGPT sign-in loopback.
// The sign-in promise in settings completes on its own; this route only
// returns the learner to where they were.
import { Redirect } from "expo-router";

export default function AuthReturn() {
	return <Redirect href="/settings" />;
}
