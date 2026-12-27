export type FileIconCategory =
  | "code"
  | "doc"
  | "config"
  | "lock"
  | "image"
  | "media"
  | "data"
  | "archive"
  | "file";

const LOCK_FILENAMES = new Set([
  "cargo.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pipfile.lock",
  "flake.lock",
  "composer.lock",
  "gemfile.lock",
  "podfile.lock",
  "mix.lock",
  "pubspec.lock",
  "go.sum",
  "shrinkwrap.json",
  "npm-shrinkwrap.json",
]);

const DOC_FILENAMES = new Set([
  "readme",
  "license",
  "licence",
  "copying",
  "changelog",
  "changes",
  "contributing",
  "code_of_conduct",
  "security",
  "notice",
  "authors",
  "todo",
]);

const CODE_FILENAMES = new Set([
  "makefile",
  "gnumakefile",
  "dockerfile",
  "containerfile",
  "justfile",
  "rakefile",
  "gemfile",
  "podfile",
  "vagrantfile",
  "procfile",
  "cmakelists.txt",
  "meson.build",
  "build",
  "build.bazel",
  "workspace",
]);

const CONFIG_FILENAMES = new Set([
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".gitkeep",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".ruby-version",
  ".tool-versions",
  ".prettierrc",
  ".prettierignore",
  ".eslintrc",
  ".eslintignore",
  ".stylelintrc",
  ".browserslistrc",
  ".dockerignore",
  ".env",
  ".env.example",
  ".env.local",
  ".env.development",
  ".env.production",
  ".env.test",
  "robots.txt",
]);

const CODE_EXTS = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "rs",
  "py",
  "pyi",
  "pyw",
  "go",
  "java",
  "kt",
  "kts",
  "scala",
  "c",
  "cc",
  "cpp",
  "cxx",
  "h",
  "hh",
  "hpp",
  "hxx",
  "cs",
  "fs",
  "fsx",
  "rb",
  "php",
  "swift",
  "m",
  "mm",
  "lua",
  "zig",
  "nim",
  "v",
  "dart",
  "ex",
  "exs",
  "erl",
  "hrl",
  "hs",
  "ml",
  "mli",
  "clj",
  "cljs",
  "r",
  "jl",
  "pl",
  "pm",
  "sol",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "xhtml",
  "css",
  "scss",
  "sass",
  "less",
  "styl",
  "sql",
  "graphql",
  "gql",
  "proto",
  "thrift",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "bat",
  "cmd",
  "awk",
  "sed",
  "nix",
  "tf",
  "tfvars",
  "hcl",
  "cmake",
  "gradle",
  "groovy",
  "oui",
]);

const DOC_EXTS = new Set([
  "md",
  "mdx",
  "markdown",
  "mdown",
  "txt",
  "rst",
  "adoc",
  "asciidoc",
  "org",
  "rtf",
  "pdf",
  "doc",
  "docx",
  "odt",
  "pages",
  "tex",
  "bib",
  "epub",
  "log",
]);

const CONFIG_EXTS = new Set([
  "json",
  "jsonc",
  "json5",
  "toml",
  "yaml",
  "yml",
  "xml",
  "plist",
  "ini",
  "cfg",
  "conf",
  "config",
  "env",
  "properties",
  "rc",
  "ignore",
  "npmrc",
  "editorconfig",
  "webmanifest",
  "csproj",
  "fsproj",
  "sln",
  "xcconfig",
  "entitlements",
]);

const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "icns",
  "bmp",
  "avif",
  "heic",
  "heif",
  "tif",
  "tiff",
  "psd",
  "ai",
  "eps",
  "fig",
]);

const MEDIA_EXTS = new Set([
  "mp4",
  "webm",
  "mov",
  "mkv",
  "avi",
  "m4v",
  "wmv",
  "flv",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "wma",
  "mid",
  "midi",
]);

const DATA_EXTS = new Set([
  "csv",
  "tsv",
  "parquet",
  "pq",
  "xls",
  "xlsx",
  "ods",
  "numbers",
  "db",
  "sqlite",
  "sqlite3",
  "duckdb",
  "arrow",
  "feather",
  "ndjson",
  "jsonl",
]);

const ARCHIVE_EXTS = new Set([
  "zip",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "zst",
  "lz4",
  "br",
  "wasm",
  "exe",
  "msi",
  "dll",
  "so",
  "dylib",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "apk",
  "ipa",
  "jar",
  "war",
  "whl",
  "bin",
  "iso",
]);

function basenameOf(raw: string): string {
  const clean = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return (idx >= 0 ? clean.slice(idx + 1) : clean).trim().toLowerCase();
}

function extensionOf(base: string): string {
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1);
}

/**
 * Classifies any filename into one of 9 quiet semantic categories
 * (no tool logos, no noisy brand clutter).
 */
export function resolveFileIconCategory(name: string): FileIconCategory {
  const base = basenameOf(name);
  if (!base) return "file";

  if (LOCK_FILENAMES.has(base) || base.endsWith(".lock")) return "lock";
  if (DOC_FILENAMES.has(base)) return "doc";
  if (CODE_FILENAMES.has(base)) return "code";
  if (
    CONFIG_FILENAMES.has(base) ||
    base.startsWith(".env.") ||
    base.endsWith("rc") ||
    base.endsWith("ignore")
  ) {
    return "config";
  }

  const ext = extensionOf(base);
  if (!ext) return "file";
  if (CODE_EXTS.has(ext)) return "code";
  if (DOC_EXTS.has(ext)) return "doc";
  if (CONFIG_EXTS.has(ext)) return "config";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (MEDIA_EXTS.has(ext)) return "media";
  if (DATA_EXTS.has(ext)) return "data";
  if (ARCHIVE_EXTS.has(ext)) return "archive";
  return "file";
}

export type MinimalIconGeometry = {
  paths: readonly string[];
  circles?: readonly { cx: number; cy: number; r: number; fill?: boolean }[];
};

/**
 * Restrained low-saturation Morandi accents per semantic category.
 * Light theme uses deeper muted ink for crisp contrast on white;
 * Dark & Frosted Glass (`html.dark`) use soft pastel Morandi ink.
 */
export const FILE_CATEGORY_TONE_CLASS: Record<FileIconCategory, string> = {
  code: "text-[#57789e] dark:text-[#8aa9c9]",
  doc: "text-[#588a78] dark:text-[#83b4a2]",
  config: "text-[#9a7c4f] dark:text-[#c6ab7e]",
  lock: "text-muted-foreground/75",
  image: "text-[#886fa0] dark:text-[#b29cc9]",
  media: "text-[#a26877] dark:text-[#c994a2]",
  data: "text-[#4f848c] dark:text-[#7db2b9]",
  archive: "text-[#9a6d56] dark:text-[#c0967f]",
  file: "text-muted-foreground",
};

/** Neutral Morandi hex fallback for legacy `<img>` data-URL callers. */
export const FILE_CATEGORY_DATA_URL_COLOR: Record<FileIconCategory, string> = {
  code: "#7a9bbd",
  doc: "#73a694",
  config: "#b89b6d",
  lock: "#868b96",
  image: "#a28ab9",
  media: "#b88291",
  data: "#6ca1a8",
  archive: "#b08670",
  file: "#8b909a",
};

const PAGE_OUTLINE =
  "M3.5 2.5A1 1 0 0 1 4.5 1.5h4.7L12.5 4.8v8.7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-11Z";
const PAGE_FOLD = "M9 1.7V4.5a.5.5 0 0 0 .5.5h2.8";

export const FOLDER_GEOMETRY: Record<"closed" | "open", MinimalIconGeometry> = {
  closed: {
    paths: [
      "M2 4.25A1.25 1.25 0 0 1 3.25 3h2.85c.4 0 .77.2 1 .53l.55.77c.18.25.47.4.78.4h4.32A1.25 1.25 0 0 1 14 5.95v5.8A1.25 1.25 0 0 1 12.75 13H3.25A1.25 1.25 0 0 1 2 11.75v-7.5Z",
    ],
  },
  open: {
    paths: [
      "M2 11.75V4.25A1.25 1.25 0 0 1 3.25 3h2.85c.4 0 .77.2 1 .53l.55.77c.18.25.47.4.78.4h3.57A1.25 1.25 0 0 1 13.25 5.95V7",
      "M2.05 12.05 3.2 7.8a1 1 0 0 1 .96-.75h9.54a.75.75 0 0 1 .72.95l-1.08 4.1a1.25 1.25 0 0 1-1.2.9H3.15a1.1 1.1 0 0 1-1.1-.95Z",
    ],
  },
};

export const FILE_GEOMETRY: Record<FileIconCategory, MinimalIconGeometry> = {
  /** Generic page with subtle folded corner */
  file: {
    paths: [PAGE_OUTLINE, PAGE_FOLD],
  },
  /** Code & markup: clean `< >` chevrons inside page */
  code: {
    paths: [
      PAGE_OUTLINE,
      "M6.7 7.1 5.1 8.7l1.6 1.6",
      "M9.3 7.1 10.9 8.7l-1.6 1.6",
    ],
  },
  /** Markdown & documents: clean horizontal text lines inside page */
  doc: {
    paths: [PAGE_OUTLINE, "M5.5 6.2h5", "M5.5 8.7h5", "M5.5 11.2h3.2"],
  },
  /** Configuration & structured manifests: crisp `{ }` braces */
  config: {
    paths: [
      "M5.75 3.25C4.65 3.25 4.25 3.85 4.25 4.9v1.65c0 .7-.45 1.2-1.15 1.45.7.25 1.15.75 1.15 1.45v1.65c0 1.05.4 1.65 1.5 1.65",
      "M10.25 3.25c1.1 0 1.5.6 1.5 1.65v1.65c0 .7.45 1.2 1.15 1.45-.7.25-1.15.75-1.15 1.45v1.65c0 1.05-.4 1.65-1.5 1.65",
    ],
  },
  /** Lockfiles: minimal padlock */
  lock: {
    paths: [
      "M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7",
      "M4.25 7h7.5a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z",
    ],
    circles: [{ cx: 8, cy: 10.25, r: 0.75, fill: true }],
  },
  /** Images & vector art: clean frame + hill + sun */
  image: {
    paths: [
      "M3 3.25A1.25 1.25 0 0 1 4.25 2h7.5A1.25 1.25 0 0 1 13 3.25v9.5A1.25 1.25 0 0 1 11.75 14h-7.5A1.25 1.25 0 0 1 3 12.75v-9.5Z",
      "M3.3 11.6 6.2 8.7l2.1 2.1 1.6-1.6 2.8 2.8",
    ],
    circles: [{ cx: 10.2, cy: 5.5, r: 0.9 }],
  },
  /** Video & audio: clean frame + play triangle */
  media: {
    paths: [
      "M2.5 4.25A1.25 1.25 0 0 1 3.75 3h8.5A1.25 1.25 0 0 1 13.5 4.25v7.5A1.25 1.25 0 0 1 12.25 13h-8.5A1.25 1.25 0 0 1 2.5 11.75v-7.5Z",
      "M6.75 6.1 10.1 8 6.75 9.9V6.1Z",
    ],
  },
  /** Tables, spreadsheets & databases: crisp 2×3 grid */
  data: {
    paths: [
      "M2.75 3.75A1 1 0 0 1 3.75 2.75h8.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8.5Z",
      "M2.75 6.25h10.5",
      "M2.75 9.75h10.5",
      "M6.75 6.25v7",
    ],
  },
  /** Archives & binaries: clean package box */
  archive: {
    paths: [
      "M3 5.25 8 2.5l5 2.75v5.5L8 13.5l-5-2.75v-5.5Z",
      "M3.2 5.35 8 8l4.8-2.65",
      "M8 8v5.4",
    ],
  },
};
