export type ThemeBgToken =
	| "selectedBg"
	| "userMessageBg"
	| "customMessageBg"
	| "toolPendingBg"
	| "toolSuccessBg"
	| "toolErrorBg";

export type ShellBgSetting = ThemeBgToken | "default" | "none";

export type ToolShellSettings = {
	paddingX: number;
	paddingY: number;
	outerSpacing: number;
	pendingBg: ShellBgSetting;
	successBg: ShellBgSetting;
	errorBg: ShellBgSetting;
};

export type ToolShellConfigFile = {
	defaults?: Partial<ToolShellSettings>;
	tools?: Record<string, Partial<ToolShellSettings>>;
};
