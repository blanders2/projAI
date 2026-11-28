import { Fragment, type ReactNode } from "react";

/** Plain text with fenced code blocks and `inline code`. */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g);
  return (
    <div className="leading-relaxed">
      {parts.map((p, i) => {
        const fence = /^```([^\n]*)\n([\s\S]*?)(?:```)?$/.exec(p);
        if (fence) {
          return (
            <pre key={i} className="my-2 overflow-x-auto rounded-md border border-line bg-panel px-3 py-2 font-mono text-[12px]">
              {fence[2]}
            </pre>
          );
        }
        return (
          <span key={i} className="whitespace-pre-wrap">
            {inlineCode(p)}
          </span>
        );
      })}
    </div>
  );
}

function inlineCode(text: string): ReactNode {
  return text.split(/(`[^`\n]+`)/g).map((t, i) =>
    t.startsWith("`") && t.endsWith("`") && t.length > 2 ? (
      <code key={i} className="rounded bg-raised px-1 py-px font-mono text-[0.9em]">
        {t.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{t}</Fragment>
    ),
  );
}
