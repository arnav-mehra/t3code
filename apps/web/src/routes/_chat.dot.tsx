import { createFileRoute, redirect } from "@tanstack/react-router";
import { isElectron } from "../env";

export const Route = createFileRoute("/_chat/dot")({
  beforeLoad: () => {
    if (!isElectron) throw redirect({ to: "/", replace: true });
  },
  // The shell keeps the webview alive when navigating between Dot and threads.
  component: () => null,
});
