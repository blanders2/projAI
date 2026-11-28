import { Menu } from "@base-ui/react/menu";
import { isChat, type Session } from "@projai/contracts";
import { Bug, CircleCheck, Link2, MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, Trash2 } from "lucide-react";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import { AssociateItemDialog, CaptureBugDialog, itemFromLink, ReportDialog, useSessionLinks } from "../trackers.tsx";
import { useEffect, useState } from "react";
import { call } from "../hub.ts";
import { attempt, cx, FormDialog, Input } from "../ui.tsx";

export const pinSession = (s: Session, pinned: boolean) => attempt(() => call("sessions.setPinned", { sessionId: s.id, pinned }));
export const completeSession = (s: Session, completed: boolean) => attempt(() => call("sessions.setCompleted", { sessionId: s.id, completed }));

/** Rename, pin, complete and delete: the same menu on every session row and in the session's header. */
export function SessionMenu({ session, className }: { session: Session; className?: string }) {
  const [renaming, setRenaming] = useState(false);
  const [associating, setAssociating] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [report, setReport] = useState<"update" | "wrap-up" | null>(null);
  const links = useSessionLinks(session.id);
  const main = links.find((l) => l.main) ?? links[0];
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  // Chats have no project, so no issues: those items are left out.
  const chat = isChat(session);
  /** Deletes the session and its transcript; off its page if you're on it. */
  const remove = async () => {
    const what = chat ? `the chat "${session.title}" and its folder (with any files the agent made there)` : `"${session.title}" and its transcript`;
    if (!confirm(`Delete ${what}?`)) return;
    const viewing = matchRoute({ to: "/sessions/$sessionId", params: { sessionId: session.id } });
    const ok = await attempt(() => call("sessions.remove", { sessionId: session.id }));
    if (ok && viewing) await navigate(session.projectId ? { to: "/projects/$projectId", params: { projectId: session.projectId } } : { to: "/" });
  };
  const item = "flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none data-[highlighted]:bg-raised [&_svg]:size-3.5 [&_svg]:text-muted";
  return (
    <>
      <Menu.Root>
        <Menu.Trigger
          aria-label="Session options"
          title="Session options"
          // Rows are links: keep the click here.
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className={cx(
            "inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-line hover:text-fg data-[popup-open]:bg-line data-[popup-open]:text-fg [&_svg]:size-3.5",
            className,
          )}
        >
          <MoreHorizontal />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="end" sideOffset={4} className="no-drag z-50">
            <Menu.Popup className="no-drag w-[230px] rounded-lg border border-line bg-panel p-1 shadow-2xl outline-none">
              <Menu.Item className={item} onClick={() => setRenaming(true)}>
                <Pencil /> Rename…
              </Menu.Item>
              {!session.completedAt && (
                <Menu.Item className={item} onClick={() => void pinSession(session, !session.pinnedAt)}>
                  {session.pinnedAt ? <PinOff /> : <Pin />} {session.pinnedAt ? "Unpin" : "Pin to top"}
                </Menu.Item>
              )}
              <Menu.Item
                className={item}
                // With a work item, completing is the wrap-up: summary, time and status, all reviewed first.
                onClick={() => (!session.completedAt && main ? setReport("wrap-up") : void completeSession(session, !session.completedAt))}
              >
                {session.completedAt ? <RotateCcw /> : <CircleCheck />} {session.completedAt ? "Reopen" : "Mark complete"}
              </Menu.Item>
              {!chat && (
                <>
                  <Menu.Separator className="my-1 h-px bg-line" />
                  <Menu.Item className={item} onClick={() => setAssociating(true)}>
                    <Link2 /> Associate with issue…
                  </Menu.Item>
                  {main && (
                    <Menu.Item className={item} onClick={() => setReport("update")}>
                      <MessageSquare /> Post an update on {main.itemRef === "local" ? "its issue" : main.itemRef}…
                    </Menu.Item>
                  )}
                  <Menu.Item className={item} onClick={() => setCapturing(true)}>
                    <Bug /> This is a bug…
                  </Menu.Item>
                </>
              )}
              <Menu.Separator className="my-1 h-px bg-line" />
              <Menu.Item className={cx(item, "text-bad [&_svg]:text-bad")} onClick={() => void remove()}>
                <Trash2 /> Delete…
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <RenameSessionDialog session={session} open={renaming} onOpenChange={setRenaming} />
      {associating && session.projectId && (
        <AssociateItemDialog projectId={session.projectId} target={{ sessionId: session.id }} open onOpenChange={setAssociating} />
      )}
      {!chat && <CaptureBugDialog session={session} open={capturing} onOpenChange={setCapturing} />}
      {report && main && (
        <ReportDialog
          item={itemFromLink(main)}
          sessionId={session.id}
          completing={report === "wrap-up"}
          onClose={() => setReport(null)}
          onCompleted={async () => {
            await completeSession(session, true);
          }}
        />
      )}
    </>
  );
}

export function RenameSessionDialog({ session, open, onOpenChange }: { session: Session; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [title, setTitle] = useState(session.title);
  useEffect(() => {
    if (open) setTitle(session.title);
  }, [open, session.title]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Rename session"
      description="Your name stays: it won't be replaced by the first message or the agent's suggestions."
      submitLabel="Rename"
      onSubmit={async () => {
        if (!title.trim()) throw new Error("Give the session a name.");
        if (title.trim() !== session.title) await call("sessions.rename", { sessionId: session.id, title: title.trim() });
      }}
    >
      <Input autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
    </FormDialog>
  );
}
