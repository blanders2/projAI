import { isChat, mainIssueLink, type Session } from "@projai/contracts";
import { Menu } from "@base-ui/react/menu";
import { Navigate, useParams } from "@tanstack/react-router";
import { ChevronDown, CircleCheck, ExternalLink, Link2, Loader2, PanelRightClose, PanelRightOpen, Pin, SquareTerminal } from "lucide-react";
import { useEffect, useState } from "react";
import { useHub } from "../hub.ts";
import { clearSessionNotifications } from "../notifications.ts";
import { AgentWorkbench } from "../plugins.tsx";
import { DetailsPanel, useSessionPanel } from "./DetailsPanel.tsx";
import { Button, cx, IconButton, MenuButton } from "../ui.tsx";
import { AgentBadge, agentLabel, SessionStatusPill } from "./meta.tsx";
import { RenameSessionDialog, SessionMenu } from "./SessionMenu.tsx";
import { openSession, openTarget } from "./open.ts";
import { AssociateItemDialog } from "../trackers.tsx";

/**
 * A session's page. The session itself, its messages and its conversation, are shown only in the agent's own app
 * (Claude's desktop app, or a CLI in your terminal): here you open it, see whether it is working or waiting for you,
 * and manage where it works (the Details panel). A session with an issue is shown on its main issue's page instead,
 * selected among the issue's sessions (`IssueView`); this page is for sessions without one.
 */
export function SessionView() {
  const { sessionId } = useParams({ from: "/sessions/$sessionId" });
  const snapshot = useHub((s) => s.snapshot);
  const remote = useHub((s) => s.client?.remote ?? false);
  const session = snapshot?.sessions.find((s) => s.id === sessionId);
  const repo = snapshot?.repos.find((r) => r.id === session?.repoId) ?? null;
  // A chat runs on this computer (the hub's).
  const host = snapshot?.hosts.find((h) => (session && isChat(session) ? h.kind === "local" : h.id === repo?.hostId));
  const project = snapshot?.projects.find((p) => p.id === session?.projectId) ?? null;
  const panel = useSessionPanel();
  const [phoneDetails, setPhoneDetails] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [linking, setLinking] = useState(false);
  const issue = snapshot && session ? mainIssueLink(snapshot.workItemLinks, session.id) : undefined;

  // Looking at the session answers its notification.
  useEffect(() => {
    void clearSessionNotifications(sessionId);
  }, [sessionId, session?.status]);

  if (!snapshot) return null;
  if (!session) return <div className="p-6 text-muted">Session not found.</div>;
  if (issue) return <Navigate to="/issues/$itemKey" params={{ itemKey: issue.itemKey }} search={{ session: session.id }} replace />;
  const target = openTarget(session, host, snapshot.settings.claudeOpenIn);

  return (
    <div className="flex h-full flex-col">
      <header className="titlebar titlebar-trailing flex h-11 shrink-0 items-center gap-2.5 border-b border-line px-5">
        <MenuButton />
        <AgentBadge agent={session.agent} />
        <h1
          className="min-w-0 truncate text-[14px] font-semibold"
          title={`${session.title} (double-click to rename)`}
          onDoubleClick={() => setRenaming(true)}
        >
          {session.title}
        </h1>
        {session.pinnedAt && <Pin aria-label="Pinned" className="size-3 shrink-0 text-faint" />}
        <span className="hidden sm:inline-flex">
          {session.completedAt ? (
            <span className="inline-flex h-5 items-center gap-1 rounded-full bg-raised px-2 text-[11px] font-medium text-muted" title="Marked complete">
              <CircleCheck className="size-3" /> Completed
            </span>
          ) : (
            <SessionStatusPill status={session.status} />
          )}
        </span>
        <span className="ml-auto" />
        {!remote && <OpenButton session={session} target={target} canUseApp={session.agent === "claude" && host?.kind === "local"} />}
        <SessionMenu session={session} />
        {/* The Details panel, on the right: a column on wide screens (remembered on the hub), a drawer on phones. */}
        <IconButton label={panel.open ? "Hide details" : "Show details"} className="hidden md:inline-flex" onClick={() => panel.setOpen(!panel.open)}>
          {panel.open ? <PanelRightClose /> : <PanelRightOpen />}
        </IconButton>
        <IconButton label="Details" className="md:hidden" onClick={() => setPhoneDetails(true)}>
          <PanelRightOpen />
        </IconButton>
        <RenameSessionDialog session={session} open={renaming} onOpenChange={setRenaming} />
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <AgentWorkbench scope={{ project, repo, session }}>
            <div className="h-full overflow-y-auto">
              <div className="mx-auto flex max-w-[820px] flex-col gap-4 px-5 py-6">
                <Where session={session} target={target} remote={remote} />
                {/* A chat is in no project, so it has no issues. */}
                {session.projectId && (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-line px-3 py-3 text-[13px] text-muted">
                    <span className="min-w-0 flex-1">This session has no issue. Link it to one to see it with the issue's other sessions, time and worktrees.</span>
                    <button type="button" onClick={() => setLinking(true)} className="inline-flex items-center gap-1 text-[12.5px] text-accent hover:underline">
                      <Link2 className="size-3.5" /> Link to an issue…
                    </button>
                  </div>
                )}
                {linking && session.projectId && (
                  <AssociateItemDialog projectId={session.projectId} target={{ sessionId: session.id }} open onOpenChange={setLinking} />
                )}
              </div>
            </div>
          </AgentWorkbench>
        </div>
        <DetailsPanel session={session} phoneOpen={phoneDetails} onPhoneClose={() => setPhoneDetails(false)} />
      </div>
    </div>
  );
}

const PLACE = { app: "Claude's app", terminal: "your terminal" } as const;

/** Open (in the usual place), with the other place in a menu for Claude sessions on this computer. */
export function OpenButton({ session, target, canUseApp }: { session: Session; target: "app" | "terminal"; canUseApp: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async (where?: "app" | "terminal") => {
    setBusy(true);
    await openSession(session.id, where);
    setBusy(false);
  };
  const other = target === "app" ? "terminal" : "app";
  return (
    <span className="inline-flex">
      <Button variant="primary" disabled={busy} onClick={() => void run()} className={cx(canUseApp && "rounded-r-none")} title={`Open in ${PLACE[target]}`}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : target === "app" ? <ExternalLink className="size-3.5" /> : <SquareTerminal className="size-3.5" />}
        {session.agentSessionId ? "Continue" : "Open"}
        <span className="hidden lg:inline"> in {target === "app" ? "Claude" : "terminal"}</span>
      </Button>
      {canUseApp && (
        <Menu.Root>
          <Menu.Trigger aria-label="Open elsewhere" className="inline-flex h-7 items-center rounded-r-md border-l border-bg/20 bg-fg px-1.5 text-bg hover:bg-fg/85">
            <ChevronDown className="size-3.5" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner side="bottom" align="end" sideOffset={4} className="no-drag z-50">
              <Menu.Popup className="no-drag rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
                <Menu.Item onClick={() => void run(other)} className="cursor-default rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised">
                  Open in {PLACE[other]}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </span>
  );
}

/** Where the session runs and what to do there. */
export function Where({ session, target, remote }: { session: Session; target: "app" | "terminal"; remote: boolean }) {
  const agent = agentLabel(session.agent);
  const text = (() => {
    switch (session.status) {
      case "starting":
        return target === "app"
          ? "Opening in Claude's app. Confirm the folder there; projAI picks the session up when Claude starts."
          : `Opening ${agent} in your terminal…`;
      case "running":
        return `${agent} is working. Follow it and steer it in its own window.`;
      case "awaiting-approval":
        return `${agent} is waiting for your permission in its window.`;
      case "idle":
        return session.agent === "claude" ? `Open in ${agent}, waiting for you.` : `Opened in your terminal. projAI doesn't see what ${agent} does there.`;
      case "error":
        return session.error ?? "It could not be opened.";
      default:
        return session.agentSessionId
          ? `Not open. ${remote ? "Continue it on your computer." : "Continue picks up the same conversation."}`
          : remote
            ? "Not opened yet. Open it on your computer."
            : `Open starts ${agent} in ${target === "app" ? "Claude's desktop app" : "your terminal"}, in ${isChat(session) ? "this chat's own folder" : "this session's folder"}.`;
    }
  })();
  return <p className={cx("rounded-lg border border-line bg-panel px-3 py-2.5 text-[13px]", session.status === "error" ? "text-bad" : "text-muted")}>{text}</p>;
}
