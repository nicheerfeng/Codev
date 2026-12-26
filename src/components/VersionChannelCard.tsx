import { Button } from "@/components/ui/button";
import { openExternalUrl } from "@/lib/external-link";
import { useT } from "@/lib/i18n";
import { MarkdownLink } from "@/modules/markdown";
import { SettingCard } from "@/shared/ui-primitives";
import { Streamdown } from "streamdown";

export type VersionChannelState = {
  installed: string | null;
  detail: string | null;
  latest: string | null;
  name: string | null;
  publishedAt: string | null;
  notes: string | null;
  releaseUrl: string;
  checking: boolean;
  status: string;
  error: string;
};

export const EMPTY_VERSION_CHANNEL: VersionChannelState = {
  installed: null,
  detail: null,
  latest: null,
  name: null,
  publishedAt: null,
  notes: null,
  releaseUrl: "",
  checking: false,
  status: "",
  error: "",
};

const RELEASE_MD_COMPONENTS = {
  a: MarkdownLink,
};

const RELEASE_MD_CONTROLS = {
  code: { copy: false, download: false },
  table: false,
} as const;

function formatPublishedDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 紧凑单行版本状态条 + 底部常驻渲染的最近发行说明。 */
export function VersionChannelCard(props: {
  title: string;
  fallback: string;
  repoUrl: string;
  channel: VersionChannelState;
  onCheck: () => void;
  extraActions?: React.ReactNode;
  progressSection?: React.ReactNode;
}) {
  const t = useT();
  const message =
    props.channel.error ||
    props.channel.status ||
    (props.channel.latest
      ? `${t("GitHub latest")} ${props.channel.latest}`
      : "");
  const published = formatPublishedDate(props.channel.publishedAt);
  const versionLabel = props.channel.installed
    ? `v${props.channel.installed.replace(/^v/i, "")}`
    : props.fallback;
  const releaseTitle =
    props.channel.name ||
    (props.channel.latest
      ? `v${props.channel.latest.replace(/^v/i, "")}`
      : t("Recent updates"));

  return (
    <SettingCard>
      <div className="flex min-h-[42px] flex-col justify-center gap-2 px-3.5 py-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="shrink-0 text-[12.5px] font-medium text-foreground">
              {props.title}
            </span>
            <span className="shrink-0 font-mono text-xs text-foreground/85">
              {versionLabel}
            </span>
            {message ? (
              <span
                role={props.channel.error ? "alert" : undefined}
                title={message}
                className={`min-w-0 truncate text-[11px] ${
                  props.channel.error
                    ? "text-amber-500"
                    : "text-muted-foreground"
                }`}
              >
                · {message}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              className="h-7 rounded-md border-border/50 px-2.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
              onClick={() => void openExternalUrl(props.repoUrl)}
            >
              {t("Repository")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              className="h-7 rounded-md border-border/50 px-2.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
              onClick={() => void openExternalUrl(props.channel.releaseUrl)}
            >
              Release
            </Button>
            {props.extraActions}
            <Button
              size="xs"
              variant="outline"
              className="h-7 rounded-md border-border/55 px-2.5 text-[11px] font-normal"
              disabled={props.channel.checking}
              onClick={props.onCheck}
            >
              {props.channel.checking ? t("Checking…") : t("Check updates")}
            </Button>
          </div>
        </div>

        {props.progressSection}
      </div>

      {props.channel.notes ? (
        <div className="px-3.5 py-2.5">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="truncate text-[11.5px] font-medium text-foreground/90">
              {releaseTitle}
            </span>
            {published ? (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground/60">
                {published}
              </span>
            ) : null}
          </div>
          <div className="max-h-56 overflow-y-auto pr-1 text-[11.5px] leading-relaxed text-muted-foreground select-text [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&_a]:text-foreground/85 [&_a]:underline [&_a]:underline-offset-2 [&_code]:rounded [&_code]:bg-muted/70 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[10.5px] [&_h1]:mt-2 [&_h1]:mb-1 [&_h1]:text-xs [&_h1]:font-medium [&_h1]:text-foreground/90 [&_h2]:mt-2 [&_h2]:mb-1 [&_h2]:text-xs [&_h2]:font-medium [&_h2]:text-foreground/90 [&_h3]:mt-1.5 [&_h3]:mb-0.5 [&_h3]:text-[11.5px] [&_h3]:font-medium [&_h3]:text-foreground/85 [&_li]:my-0.5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
            <Streamdown
              mode="static"
              parseIncompleteMarkdown={false}
              controls={RELEASE_MD_CONTROLS}
              components={RELEASE_MD_COMPONENTS}
            >
              {props.channel.notes}
            </Streamdown>
          </div>
        </div>
      ) : null}
    </SettingCard>
  );
}
