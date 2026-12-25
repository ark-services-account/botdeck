import type { ScopedThreadRef } from "@t3tools/contracts";

import { readThreadPreviewState } from "../previewStateStore";
import { useRightPanelStore } from "../rightPanelStore";

/** Shows the page the bot has open, or a new tab when it has none. */
export function watchBrowser(threadRef: ScopedThreadRef, openNewTab: () => void): void {
  const { activeTabId } = readThreadPreviewState(threadRef);
  if (activeTabId === null) openNewTab();
  else useRightPanelStore.getState().openBrowser(threadRef, activeTabId);
}
