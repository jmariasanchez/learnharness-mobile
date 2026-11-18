import { Platform } from "react-native";

export const colors = {
	paper: "#f7f5f0",
	card: "#ffffff",
	ink: "#1d1c1a",
	muted: "#6f6a62",
	faint: "#a8a298",
	line: "#e4dfd5",
	accent: "#2d5bd7",
	accentSoft: "#e8eefc",
	good: "#2f7a4b",
	goodSoft: "#e5f2e9",
	bad: "#b3412f",
	badSoft: "#f8e7e3",
	codeBg: "#f0ede6",
};

export const fonts = {
	serif: Platform.select({ ios: "Iowan Old Style", android: "serif", default: "serif" }),
	mono: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
};

export const renderTheme = {
	ink: colors.ink,
	muted: colors.muted,
	accent: colors.accent,
	codeBg: colors.codeBg,
	fontSize: 16,
	serif: true,
};
