import { Dialog } from "@base-ui/react/dialog";
import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, cx } from "../ui.tsx";
import { REWIND_CHOICES, runRewind, type Rewound } from "./Transcript.tsx";

/**
 * `/rewind`, like Claude Code's: pick one of your earlier messages, then whether to rewind the conversation,
 * the code, or both. The same action as the ↺ button next to each message.
 */
export function RewindDialog({
  open,
  onOpenChange,
  sessionId,
  messages,
  onRewound,
  mainOnly = null,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessionId: string;
  /** Your rewindable messages, newest first. */
  messages: { seq: number; text: string }[];
  onRewound: (r: Rewound) => void;
  /** The session has other locations: code is restored in its main location (named here) only. */
  mainOnly?: string | null;
}) {
  const [seq, setSeq] = useState<number | null>(null);
  const [choice, setChoice] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setSeq(messages[0]?.seq ?? null);
      setChoice(0);
    }
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="no-drag fixed inset-0 bg-black/50" />
        <Dialog.Popup className="no-drag fixed top-[10%] left-1/2 flex max-h-[80vh] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col rounded-xl border border-line bg-panel p-5 shadow-2xl outline-none">
          <Dialog.Title className="flex items-center gap-2 text-[15px] font-semibold">
            <RotateCcw className="size-4" /> Rewind
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-[12.5px] text-muted">Go back to just before one of your messages.</Dialog.Description>

          <div className="mt-4 min-h-0 flex-1 overflow-y-auto rounded-lg border border-line">
            {messages.length === 0 && <p className="p-3 text-[12.5px] text-faint">No messages to rewind to yet.</p>}
            {messages.map((m) => (
              <button
                key={m.seq}
                type="button"
                onClick={() => setSeq(m.seq)}
                className={cx(
                  "block w-full border-b border-line px-3 py-2 text-left text-[12.5px] last:border-b-0",
                  seq === m.seq ? "bg-accent/10 text-fg" : "text-muted hover:bg-raised",
                )}
              >
                <span className="line-clamp-2 whitespace-pre-wrap">{m.text}</span>
              </button>
            ))}
          </div>

          <div className="mt-3 flex flex-col gap-1.5">
            {REWIND_CHOICES.map((c, i) => (
              <button
                key={c.label}
                type="button"
                onClick={() => setChoice(i)}
                className={cx("flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left", choice === i ? "border-accent bg-accent/10" : "border-line hover:border-faint")}
              >
                <span className={cx("mt-1 size-3 shrink-0 rounded-full border-2", choice === i ? "border-accent bg-accent" : "border-faint")} />
                <span>
                  <span className="block text-[12.5px]">{c.label}</span>
                  <span className="block text-[11px] text-faint">{c.detail}</span>
                </span>
              </button>
            ))}
          </div>

          {mainOnly && (
            <p className="mt-2 text-[11.5px] text-warn">
              Code is restored in {mainOnly} only: Claude's file checkpoints don't cover this session's other locations.
            </p>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
            <Button
              variant="primary"
              disabled={busy || seq === null}
              onClick={async () => {
                if (seq === null) return;
                setBusy(true);
                const ok = await runRewind(sessionId, seq, REWIND_CHOICES[choice]!, onRewound);
                setBusy(false);
                if (ok) onOpenChange(false);
              }}
            >
              {busy ? "Rewinding…" : "Rewind"}
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
