import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { colors } from "../ui/theme";

export default function RootLayout() {
	return (
		<SafeAreaProvider>
			<StatusBar style="dark" />
			<Stack
				screenOptions={{
					headerStyle: { backgroundColor: colors.paper },
					headerShadowVisible: false,
					headerTintColor: colors.ink,
					headerTitleStyle: { fontWeight: "600" },
					contentStyle: { backgroundColor: colors.paper },
				}}
			>
				<Stack.Screen name="index" options={{ title: "LearnHarness" }} />
				<Stack.Screen name="session/[id]" options={{ title: "" }} />
				<Stack.Screen name="settings" options={{ title: "Settings", presentation: "modal" }} />
				<Stack.Screen name="auth" options={{ headerShown: false }} />
			</Stack>
		</SafeAreaProvider>
	);
}
