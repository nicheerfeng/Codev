import {
  DEFAULT_WORKSPACE_GROUP_ID,
  getRootGroupId,
  getVisibleWorkspaceGroups,
  type WorkspaceOrganization,
} from "./workspaceOrganization";

export const ROOT_COLORS = [
  // 第一梯队：中柔雅清透莫兰迪（冷暖交替）
  "#6d95e8", // 雾霾蓝
  "#d9a356", // 暖琥珀
  "#5cad90", // 鼠尾草绿
  "#9b87df", // 薰衣草紫
  "#55b1d4", // 天青蓝
  "#d97c97", // 珊瑚粉
  "#4fb3a4", // 薄荷青
  "#d8885c", // 柔杏橘
  "#b589d6", // 淡丁香
  "#89ab6a", // 橄榄青绿
  "#d27472", // 柔陶红
  "#6592bd", // 青石蓝
  // 第二梯队：柔雾微偏色莫兰迪（继续错峰，避开荧光与过暗色）
  "#c99c6b", // 燕麦金褐
  "#6aaea8", // 灰松石青
  "#c782b8", // 烟熏梅粉
  "#7ca87c", // 苔藓淡绿
  "#8296d6", // 矢车菊灰蓝
  "#cf8a79", // 肉桂粉橙
  "#68a6c4", // 浅冰湖蓝
  "#a8a05d", // 卡其橄榄
  "#9683c7", // 暮色藕紫
  "#5ca682", // 浅松针绿
  "#769eb0", // 雾岩青蓝
  "#cc7e89", // 干枯玫瑰
] as const;

/** 提取工作区根目录的最后一级名称。 */
export function rootBasename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

/** 按当前展示顺序排列工作区根目录，保证同组及相邻目录顺次取色不撞色。 */
export function getOrderedDisplayRoots(
  roots: string[],
  organization: WorkspaceOrganization,
): string[] {
  const visibleGroups = getVisibleWorkspaceGroups(organization);
  if (visibleGroups.length === 0) return roots;
  const grouped = new Map<string, string[]>(
    visibleGroups.map((group) => [group.id, []]),
  );
  for (const root of roots) {
    const owner = getRootGroupId(organization, root);
    const bucket = grouped.get(owner) ?? grouped.get(DEFAULT_WORKSPACE_GROUP_ID);
    bucket?.push(root);
  }
  return visibleGroups.flatMap((group) => grouped.get(group.id) ?? []);
}

/** 按当前展示顺序分配 24 色柔雅双梯队色谱，确保同组及相邻目录顺次取色不撞色。 */
export function rootColor(path: string, roots: string[]): string {
  const normalizedPath = path.replace(/\\/g, "/").toLowerCase();
  const index = roots.findIndex(
    (root) => root.replace(/\\/g, "/").toLowerCase() === normalizedPath,
  );
  return ROOT_COLORS[Math.max(0, index) % ROOT_COLORS.length];
}
