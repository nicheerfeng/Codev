import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const PDF_ASSET_DIRS = ["cmaps", "standard_fonts", "wasm", "iccs", "web/images"];
const EXCLUDED_WASM = new Set([
  "openjpeg_nowasm_fallback.js",
  "jbig2_nowasm_fallback.js",
  "quickjs-eval.wasm",
  "quickjs-eval.js",
]);
const ALLOWED_CMAP =
  /^(Adobe-(GB1|CNS1)|Uni(GB|CNS)|GBK2K|GB|GBK|GBKp|GBpc|GBT|GBTpc|B5|B5pc|CNS|CNS1|CNS2|ETen|ETenms|ETHK|HKdla|HKdlb|HKgccs|HKm314|HKm471|HKscs)-/;
const ALLOWED_WEB_IMAGE = /^annotation-.*\.svg$/;

function isAllowedPdfAsset(prefix: string, name: string): boolean {
  if (prefix === "wasm") return !EXCLUDED_WASM.has(name);
  if (prefix === "cmaps") return name === "LICENSE" || ALLOWED_CMAP.test(name);
  if (prefix === "web/images") return ALLOWED_WEB_IMAGE.test(name);
  return true;
}

/** 将 PDF.js 的运行时静态资源复制到审核窗口可访问的统一目录。 */
export function pdfAssets(): Plugin {
  const source = path.resolve(
    import.meta.dirname,
    "../node_modules/pdfjs-dist",
  );
  return {
    name: "codev-pdf-assets",
    configureServer(server) {
      server.middlewares.use("/pdf-assets", (request, response, next) => {
        const relative = decodeURIComponent(
          new URL(request.url ?? "/", "http://localhost").pathname,
        ).replace(/^\/+/, "");
        const matchedDir = PDF_ASSET_DIRS.find(
          (asset) => relative === asset || relative.startsWith(`${asset}/`),
        );
        if (!matchedDir) {
          next();
          return;
        }
        const name = path.posix.basename(relative);
        if (!isAllowedPdfAsset(matchedDir, name)) {
          next();
          return;
        }
        const target = path.resolve(source, relative);
        if (!target.startsWith(`${source}${path.sep}`) || !fs.existsSync(target)) {
          next();
          return;
        }
        response.setHeader("Cache-Control", "no-cache");
        fs.createReadStream(target).pipe(response);
      });
    },
    generateBundle() {
      const emitDirectory = (
        directory: string,
        prefix: string,
        assetDir: string,
      ) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          const file = path.join(directory, entry.name);
          const target = `${prefix}/${entry.name}`;
          if (entry.isDirectory()) emitDirectory(file, target, assetDir);
          else if (!isAllowedPdfAsset(assetDir, entry.name)) continue;
          else
            this.emitFile({
              type: "asset",
              fileName: target,
              source: fs.readFileSync(file),
            });
        }
      };
      for (const asset of PDF_ASSET_DIRS) {
        emitDirectory(
          path.resolve(source, asset),
          `pdf-assets/${asset}`,
          asset,
        );
      }
    },
  };
}
