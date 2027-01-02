import { createFileRoute, redirect } from "@tanstack/react-router";

/** Kept for links from before this page moved into Settings. */
export const Route = createFileRoute("/_chat/vault")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/vault", replace: true });
  },
});
