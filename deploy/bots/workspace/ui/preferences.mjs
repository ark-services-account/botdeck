// The workspace has no environment RPC connection. Sidebar animation is a local preference.
export function useClientSettings(select) {
  return select({ panelAnimationDurationMs: 160 });
}

export function useNativeTitlebarHeight() {
  return 0;
}
