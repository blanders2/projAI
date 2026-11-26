import { VCS_INFO, type DirListing, type VcsKind } from "@projai/contracts";
import { ArrowUp, ChevronRight, Eye, EyeOff, Folder, FolderGit2, HardDrive, Home, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { call } from "./hub.ts";
import { cx, IconButton, Input } from "./ui.tsx";

/**
 * Browses folders on any computer (local or over ssh, via hostd). In "instance" mode it picks a checkout (git, or
 * another version control projAI knows): clicking one selects it, clicking any other folder opens it. In "folder" mode the folder you are in is the
 * selection, so you browse to it. The path bar accepts typed or pasted paths (Enter to go).
 */
export function FolderPicker({
  hostId,
  value,
  onChange,
  mode = "instance",
}: {
  hostId: string;
  value: string | null;
  onChange: (path: string | null) => void;
  mode?: "instance" | "folder";
}) {
  const picks = (e: { vcs: VcsKind | null }) => mode === "instance" && !!e.vcs;
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const request = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  const go = async (path: string | null) => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const l = await call("hosts.listDir", { hostId, path });
      if (id !== request.current) return;
      setListing(l);
      setPathInput(l.path);
      setFilter("");
      listRef.current?.scrollTo({ top: 0 });
      // Instance mode: landing in a checkout (e.g. typed its path) selects it. Folder mode: where you are is the choice.
      onChange(mode === "folder" ? (l.path && !l.vcs ? l.path : null) : l.vcs ? l.path : null);
    } catch (err) {
      if (id !== request.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  };

  // Start at the host's home folder whenever the host changes.
  useEffect(() => {
    setListing(null);
    onChange(null);
    void go(null);
  }, [hostId]);

  const entries = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (listing?.entries ?? []).filter((e) => (showHidden || !e.hidden) && (!f || e.name.toLowerCase().includes(f)));
  }, [listing, filter, showHidden]);

  const isDrives = listing?.path === "";
  const hiddenCount = listing?.entries.filter((e) => e.hidden).length ?? 0;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <IconButton label="Up one folder" disabled={!listing || listing.parent === null || loading} onClick={() => listing && void go(listing.parent)}>
          <ArrowUp />
        </IconButton>
        <IconButton label="Home folder" disabled={loading} onClick={() => void go(null)}>
          <Home />
        </IconButton>
        <Input
          value={isDrives ? "" : pathInput}
          placeholder={isDrives ? "This PC" : "Type or paste a path, then Enter"}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault(); // navigate instead of submitting the dialog
              void go(pathInput);
            }
          }}
          className="h-7 flex-1 font-mono text-[12px]"
          spellCheck={false}
        />
      </div>

      <div className="overflow-hidden rounded-md border border-line bg-bg">
        <div className="flex items-center gap-1 border-b border-line px-1.5 py-1">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const only = entries.length === 1 ? entries[0] : undefined;
                if (only) {
                  if (picks(only)) onChange(only.path);
                  else void go(only.path);
                }
              }
            }}
            placeholder="Filter folders…"
            className="h-6 flex-1 bg-transparent px-1 text-[12px] text-fg outline-none placeholder:text-faint"
          />
          {loading && <Loader2 className="size-3.5 animate-spin text-faint" />}
          {hiddenCount > 0 && (
            <IconButton label={showHidden ? `Hide ${hiddenCount} hidden folders` : `Show ${hiddenCount} hidden folders`} onClick={() => setShowHidden(!showHidden)}>
              {showHidden ? <EyeOff /> : <Eye />}
            </IconButton>
          )}
        </div>

        <div ref={listRef} className="h-[240px] overflow-y-auto py-1">
          {error && <p className="px-3 py-2 text-[12px] break-words text-bad">{error}</p>}
          {!error && listing && entries.length === 0 && (
            <p className="px-3 py-2 text-[12px] text-faint">{filter ? "No matching folders" : "No subfolders"}</p>
          )}
          {!error &&
            entries.map((e) => {
              const selected = value === e.path;
              return (
                <div
                  key={e.path}
                  role="button"
                  tabIndex={0}
                  onClick={() => (picks(e) ? onChange(e.path) : void go(e.path))}
                  onDoubleClick={() => void go(e.path)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      if (picks(e)) onChange(e.path);
                      else void go(e.path);
                    }
                  }}
                  className={cx(
                    "group flex h-7 cursor-default items-center gap-2 px-2.5 text-[12.5px] outline-none select-none",
                    selected ? "bg-accent/20 text-fg" : "hover:bg-raised focus-visible:bg-raised",
                    e.hidden && !selected && "text-muted",
                  )}
                >
                  {isDrives ? (
                    <HardDrive className="size-3.5 shrink-0 text-faint" />
                  ) : e.vcs ? (
                    <FolderGit2 className={cx("size-3.5 shrink-0", selected ? "text-accent" : "text-ok")} />
                  ) : (
                    <Folder className="size-3.5 shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{e.name}</span>
                  {e.vcs && <span className="rounded bg-raised px-1.5 text-[10.5px] text-muted">{e.vcs}</span>}
                  <IconButton
                    label={`Open ${e.name}`}
                    className={cx("size-5", !picks(e) && "invisible group-hover:visible")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void go(e.path);
                    }}
                  >
                    <ChevronRight />
                  </IconButton>
                </div>
              );
            })}
          {listing?.truncated && <p className="px-3 py-1.5 text-[11.5px] text-faint">Showing the first 2000 folders. Use the filter or type a path.</p>}
        </div>
      </div>

      <p className={cx("truncate font-mono text-[11.5px]", value ? "text-fg" : "text-faint")} title={value ?? undefined}>
        {value
          ? `Selected: ${value}`
          : mode === "folder"
            ? listing?.vcs
              ? `This is a ${VCS_INFO[listing.vcs].name} repository: add it as a repository instance instead.`
              : "Open the folder you want; the one you're in is selected."
            : "Click a repository checkout (green) to select it."}
      </p>
    </div>
  );
}
