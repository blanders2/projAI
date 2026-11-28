import { createRootRoute, createRoute, createRouter, Outlet, redirect, RouterProvider, useRouterState } from "@tanstack/react-router";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { checkPaired, connectHub } from "./hub.ts";
import { registerServiceWorker, useApprovalAlerts } from "./notifications.ts";
import { PairPage } from "./PairPage.tsx";
import { applyShellClasses } from "./shell.ts";
import { IssueView } from "./issue/IssueView.tsx";
import { SessionView } from "./session/SessionView.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { cx, Toaster, TextAskHost, useDrawer } from "./ui.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { HomeView, ProjectView } from "./views.tsx";
import "./styles.css";

/** Desktop: sidebar beside the content. Phone: sidebar is a drawer from the left. */
function Shell() {
  const drawer = useDrawer((s) => s.open);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => useDrawer.setState({ open: false }), [pathname]);
  useApprovalAlerts(pathname, navigateTo);
  return (
    <div className="flex h-full">
      {/* One sidebar: in the layout on desktop, a slide-in drawer on phones. */}
      <div
        className={cx(
          "fixed inset-0 z-40 bg-black/50 transition-opacity md:hidden",
          drawer ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onClick={() => useDrawer.setState({ open: false })}
      />
      <div
        className={cx(
          "fixed inset-y-0 left-0 z-50 flex transition-transform md:static md:z-auto md:translate-x-0 md:transition-none",
          drawer ? "translate-x-0 shadow-2xl" : "-translate-x-full",
        )}
      >
        <Sidebar />
      </div>
      <main className="min-w-0 flex-1">
        <Outlet />
      </main>
      <Toaster />
      <TextAskHost />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Shell });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomeView }),
  createRoute({ getParentRoute: () => rootRoute, path: "/projects/$projectId", component: ProjectView }),
  createRoute({ getParentRoute: () => rootRoute, path: "/settings/$section", component: SettingsView }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    beforeLoad: () => {
      throw redirect({ to: "/settings/$section", params: { section: "general" } });
    },
  }),
  // Old addresses of pages that moved into Settings.
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/hosts",
    beforeLoad: () => {
      throw redirect({ to: "/settings/$section", params: { section: "computers" } });
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/remote",
    beforeLoad: () => {
      throw redirect({ to: "/settings/$section", params: { section: "remote" } });
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: "/sessions/$sessionId", component: SessionView }),
  // An issue and its sessions; `session` picks the selected one (sessions with an issue open here).
  createRoute({
    getParentRoute: () => rootRoute,
    path: "/issues/$itemKey",
    component: IssueView,
    validateSearch: (s: Record<string, unknown>): { session?: string } => (typeof s.session === "string" ? { session: s.session } : {}),
  }),
]);

const router = createRouter({ routeTree });
/** For notification taps: in-app navigation without a reload. */
const navigateTo = (url: string) => void router.history.push(url);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

applyShellClasses();
const root = createRoot(document.getElementById("root")!);

// A device that isn't paired gets only the pairing page (and no socket attempts).
void checkPaired().then((paired) => {
  if (!paired || location.pathname === "/pair") {
    if (paired) {
      location.replace("/");
      return;
    }
    if (location.pathname !== "/pair") history.replaceState(null, "", `/pair${location.hash}`);
    root.render(
      <StrictMode>
        <PairPage />
      </StrictMode>,
    );
    return;
  }
  connectHub();
  void registerServiceWorker(navigateTo);
  root.render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
});
