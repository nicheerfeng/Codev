import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";

export type QuoteSnippet = {
  id: string;
  text: string;
  entryId?: string;
};

/** Formats one or more quoted transcript excerpts as clean Markdown blockquotes before the user prompt. */
export function formatQuotedPrompt(
  quotes: readonly QuoteSnippet[],
  body: string,
): string {
  const valid = quotes
    .map((q) => q.text.trim())
    .filter((t) => t.length > 0);
  if (valid.length === 0) return body;
  const blocks = valid.map((text) =>
    text
      .split(/\r?\n/u)
      .map((line) => (line.length > 0 ? `> ${line}` : ">"))
      .join("\n"),
  );
  const quoted = blocks.join("\n\n");
  const trimmedBody = body.trim();
  return trimmedBody ? `${quoted}\n\n${trimmedBody}` : quoted;
}

export function ComposerQuoteBar({
  quotes,
  onRemove,
}: {
  quotes: readonly QuoteSnippet[];
  onRemove: (id: string) => void;
}) {
  if (quotes.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1 px-2.5 pt-2"
      data-composer-quote-bar=""
    >
      {quotes.map((item) => {
        const preview = item.text.replace(/\s+/gu, " ").trim();
        return (
          <div
            key={item.id}
            title={item.text}
            className="flex items-start gap-1.5 rounded-md border border-border/60 bg-muted/45 px-2 py-1 text-[11px] leading-snug text-foreground/85"
          >
            <span className="mt-0.5 h-3 w-0.5 shrink-0 rounded-full bg-foreground/45" />
            <span className="min-w-0 flex-1 line-clamp-2 break-words">
              {preview}
            </span>
            <button
              type="button"
              aria-label="移除引用"
              title="移除引用"
              onClick={() => onRemove(item.id)}
              className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <HugeiconsIcon icon={Cancel01Icon} size={10} strokeWidth={2} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
