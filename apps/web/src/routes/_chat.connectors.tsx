import { createFileRoute, redirect } from "@tanstack/react-router";

/** Kept for links from before this page moved into Settings. */
export const Route = createFileRoute("/_chat/connectors")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/connectors", replace: true });
  },
});
