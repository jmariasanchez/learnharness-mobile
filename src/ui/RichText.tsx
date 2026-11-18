/**
 * Rich text: plain prose renders natively (fast, selectable); anything
 * with markdown, LaTeX or mermaid goes through an auto-sized WebView.
 */
import { memo, useMemo, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { needsRichRendering, rendererHtml, type RenderTheme } from "./renderer-html";
import { colors, fonts, renderTheme } from "./theme";

interface Props {
	text: string;
	theme?: Partial<RenderTheme>;
	/** Streaming text: render natively until settled to avoid WebView churn. */
	streaming?: boolean;
	testID?: string;
}

function RichTextImpl({ text, theme, streaming, testID }: Props) {
	const merged = { ...renderTheme, ...theme };
	const [height, setHeight] = useState(24);
	const html = useMemo(() => rendererHtml(text, merged), [text, merged.fontSize, merged.ink, merged.serif]);
	if (streaming || !needsRichRendering(text)) {
		return (
			<Text testID={testID} selectable style={[styles.plain, { fontSize: merged.fontSize, color: merged.ink, fontFamily: merged.serif ? fonts.serif : undefined }]}>
				{text}
			</Text>
		);
	}
	return (
		<View testID={testID} style={{ height }}>
			<WebView
				originWhitelist={["*"]}
				source={{ html, baseUrl: "https://learnharness.local/" }}
				style={styles.web}
				scrollEnabled={false}
				showsVerticalScrollIndicator={false}
				showsHorizontalScrollIndicator={false}
				javaScriptEnabled
				setSupportMultipleWindows={false}
				onShouldStartLoadWithRequest={(req) => req.url.startsWith("https://learnharness.local") || req.url === "about:blank"}
				onMessage={(event) => {
					try {
						const msg = JSON.parse(event.nativeEvent.data) as { type: string; height?: number; href?: string };
						if (msg.type === "height" && msg.height && Math.abs(msg.height - height) > 1) setHeight(msg.height + 4);
						if (msg.type === "link" && msg.href && /^https?:/.test(msg.href)) void Linking.openURL(msg.href);
					} catch {
						// ignore
					}
				}}
			/>
		</View>
	);
}

export const RichText = memo(RichTextImpl);

const styles = StyleSheet.create({
	plain: { lineHeight: 24 },
	web: { backgroundColor: "transparent", opacity: 0.99 },
});

export { colors };
