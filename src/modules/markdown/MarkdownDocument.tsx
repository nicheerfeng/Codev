import { cn } from "@/lib/utils";
import { memo, type ComponentProps } from "react";
import { defaultRehypePlugins, Streamdown } from "streamdown";

// Remote components resolve relative paths against the authorized workspace.
// Raw HTML stays disabled and the sanitizer still runs before those components.
const markdownOnly = [defaultRehypePlugins.sanitize];

export const MarkdownDocument = memo(function MarkdownDocument({
  content,
  outlineCollapsed = false,
  components,
  skipHtml,
}: {
  content: string;
  outlineCollapsed?: boolean;
  components: ComponentProps<typeof Streamdown>["components"];
  skipHtml?: boolean;
}) {
  return (
    <Streamdown
      className={cn(
        "markdown-rendered select-text [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        outlineCollapsed &&
          "[&>:not(h1):not(h2):not(h3):not(h4):not(h5):not(h6)]:hidden",
      )}
      components={components}
      skipHtml={skipHtml}
      rehypePlugins={skipHtml ? markdownOnly : undefined}
      mode="static"
      parseIncompleteMarkdown={false}
      controls={{ code: { copy: true, download: false }, table: false }}
    >
      {content}
    </Streamdown>
  );
});
