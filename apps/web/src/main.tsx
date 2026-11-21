import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { connectHub } from "./hub.ts";
import { applyShellClasses } from "./shell.ts";
import { SessionView } from "./session/SessionView.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Toaster } from "./ui.tsx";
import { HomeView, HostsView, ProjectView } from "./views.tsx";
import "./styles.css";

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-full">
      <Sidebar />
      <main className="min-w-0 flex-1">
        <Outlet />
      </main>
      <Toaster />
    </div>
  ),
});

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomeView }),
  createRoute({ getParentRoute: () => rootRoute, path: "/projects/$projectId", component: ProjectView }),
  createRoute({ getParentRoute: () => rootRoute, path: "/hosts", component: HostsView }),
  createRoute({ getParentRoute: () => rootRoute, path: "/sessions/$sessionId", component: SessionView }),
]);

const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

applyShellClasses();
connectHub();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
