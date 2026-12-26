export type RecommendedPiPlugin = {
  name: string;
  package: string;
  summary: string;
  repoUrl: string;
};

/** 可从 npm 安装的公开插件；不含本机 extensions 里的自研扩展。 */
export const RECOMMENDED_PI_PLUGINS: RecommendedPiPlugin[] = [
  {
    name: "MCP Adapter",
    package: "pi-mcp-adapter",
    summary: "给 Pi 接 MCP 服务，把外部工具接到对话里。",
    repoUrl: "https://github.com/nicobailon/pi-mcp-adapter",
  },
];

export function recommendedInstallSpec(packageName: string): string {
  return `npm:${packageName}`;
}

/** 已装清单或 settings.packages 是否覆盖该推荐包。 */
export function isRecommendedPluginInstalled(
  packageName: string,
  installed: { name?: string; spec?: string }[],
): boolean {
  const spec = recommendedInstallSpec(packageName).toLowerCase();
  const name = packageName.toLowerCase();
  return installed.some((item) => {
    const itemName = item.name?.replace(/\\/g, "/").toLowerCase();
    const itemSpec = item.spec?.trim().toLowerCase();
    return (
      itemName === name ||
      itemSpec === spec ||
      itemSpec === name ||
      itemSpec?.replace(/^npm:/, "") === name
    );
  });
}
