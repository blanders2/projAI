import { Dialog } from "@base-ui/react/dialog";
import clsx from "clsx";
import { Menu } from "lucide-react";
import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { create } from "zustand";

export { clsx as cx };

export function Button({
  variant = "default",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "primary" | "danger" | "ghost" }) {
  return (
    <button
      type="button"
      {...props}
      className={clsx(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
        variant === "default" && "border border-line bg-raised text-fg hover:bg-line",
        variant === "primary" && "bg-fg text-bg hover:bg-fg/85",
        variant === "danger" && "border border-bad/40 text-bad hover:bg-bad/10",
        variant === "ghost" && "text-muted hover:bg-raised hover:text-fg",
        className,
      )}
    />
  );
}

export function IconButton({ label, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...props}
      className={clsx(
        "inline-flex size-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-line hover:text-fg disabled:opacity-40 [&_svg]:size-3.5",
        className,
      )}
    />
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={clsx(
        "h-8 w-full rounded-md border border-line bg-bg px-2.5 text-[13px] text-fg outline-none placeholder:text-faint focus:border-accent",
        props.className,
      )}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11.5px] text-faint">{hint}</span>}
    </label>
  );
}

/** A modal form. `onSubmit` may throw; the message is shown inline. */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  onSubmit,
  children,
  wide = false,
}: {
  wide?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  submitLabel: string;
  onSubmit: () => Promise<void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) setError(null);
        onOpenChange(o);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="no-drag fixed inset-0 bg-black/50 backdrop-blur-[1px]" />
        <Dialog.Popup className={clsx("no-drag fixed left-1/2 max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-xl border border-line bg-panel p-5 shadow-2xl outline-none", wide ? "top-[8%] w-[600px]" : "top-[18%] w-[440px]")}
        >
          <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
          {description && <Dialog.Description className="mt-1 text-[12.5px] text-muted">{description}</Dialog.Description>}
          <form
            className="mt-4 flex flex-col gap-3.5"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await onSubmit();
                onOpenChange(false);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {children}
            {error && <p className="rounded-md border border-bad/30 bg-bad/10 px-2.5 py-2 text-[12px] text-bad">{error}</p>}
            <div className="mt-1 flex justify-end gap-2">
              <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Working…" : submitLabel}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Toasts: transient feedback for actions like "Open in VS Code".
interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}
const useToasts = create<{ items: Toast[] }>(() => ({ items: [] }));
let toastId = 0;
export function toast(text: string, kind: Toast["kind"] = "info") {
  const id = ++toastId;
  useToasts.setState((s) => ({ items: [...s.items, { id, kind, text }] }));
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), kind === "error" ? 8000 : 3500);
}
export async function attempt<T>(fn: () => Promise<T>, success?: (v: T) => string) {
  try {
    const v = await fn();
    if (success) toast(success(v));
    return v;
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
    return undefined;
  }
}
export function Toaster() {
  const items = useToasts((s) => s.items);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          className={clsx(
            "pointer-events-auto rounded-lg border px-3 py-2 text-[12.5px] shadow-lg break-words",
            t.kind === "error" ? "border-bad/40 bg-panel text-bad" : "border-line bg-panel text-fg",
          )}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Phone layout: the sidebar becomes a drawer opened from the top bar. */
export const useDrawer = create<{ open: boolean }>(() => ({ open: false }));

export function MenuButton() {
  return (
    <IconButton label="Menu" className="-ml-1 size-8 md:hidden [&_svg]:size-4.5" onClick={() => useDrawer.setState({ open: true })}>
      <Menu />
    </IconButton>
  );
}

// Asking for a name (new group, rename): an in-app dialog, since Electron doesn't implement window.prompt().
type TextAsk = {
  title: string;
  label?: string;
  value: string;
  submitLabel: string;
  /** Does the work; may throw to show an error in the dialog. */
  onSubmit: (text: string) => Promise<void>;
};
const useTextAsk = create<{ ask: TextAsk | null }>(() => ({ ask: null }));

/** Opens a dialog asking for one line of text; `onSubmit` gets it (trimmed, not empty). */
export function askText(ask: TextAsk) {
  useTextAsk.setState({ ask });
}

/** Mounted once at the app's root. */
export function TextAskHost() {
  const ask = useTextAsk((s) => s.ask);
  const [text, setText] = useState("");
  const [shown, setShown] = useState<TextAsk | null>(null);
  if (ask !== shown) {
    setShown(ask);
    setText(ask?.value ?? "");
  }
  return (
    <FormDialog
      open={!!ask}
      onOpenChange={(o) => !o && useTextAsk.setState({ ask: null })}
      title={ask?.title ?? ""}
      submitLabel={ask?.submitLabel ?? "OK"}
      onSubmit={async () => {
        const v = text.trim();
        if (!v) throw new Error("Enter a name.");
        await ask?.onSubmit(v);
      }}
    >
      <label className="flex flex-col gap-1.5">
        {ask?.label && <span className="text-[12px] font-medium text-muted">{ask.label}</span>}
        <Input autoFocus value={text} maxLength={100} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
      </label>
    </FormDialog>
  );
}
