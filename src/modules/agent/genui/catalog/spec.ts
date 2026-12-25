/**
 * Single source of truth for Codev's built-in OpenUI component catalog.
 * Pure data (no JSX/React/Node imports) so both the React catalog and
 * `scripts/gen-ui-skill.mjs` consume the exact same signatures & descriptions.
 */

export interface SpecPropDef {
  name: string;
  type: string;
  optional?: boolean;
  bindable?: boolean;
  default?: unknown;
  description?: string;
}

export interface SpecComponentDef {
  name: string;
  group: "layout" | "content" | "charts" | "controls" | "drawing";
  description: string;
  props: readonly SpecPropDef[];
}

export interface SpecActionDef {
  name: string;
  description: string;
  params: readonly SpecPropDef[];
}

export const GENUI_ROOT = "Col";

export const GENUI_CUSTOM_ACTIONS: readonly SpecActionDef[] = [
  {
    name: "OpenFile",
    description: "在 Codev 工作台中打开指定文件路径（需在当前工作区允许范围内）",
    params: [{ name: "path", type: "string", description: "相对或绝对文件路径" }],
  },
  {
    name: "Copy",
    description: "复制文本到系统剪贴板并弹出轻提示",
    params: [{ name: "text", type: "string", description: "要复制的内容" }],
  },
];

export const GENUI_COMPONENT_SPECS: readonly SpecComponentDef[] = [
  // ── Layout ──
  {
    name: "Col",
    group: "layout",
    description: "垂直弹性容器（默认根节点 root）",
    props: [
      { name: "children", type: "Component[]" },
      { name: "gap", type: '"none" | "xs" | "sm" | "md" | "lg"', optional: true },
    ],
  },
  {
    name: "Row",
    group: "layout",
    description: "水平弹性容器",
    props: [
      { name: "children", type: "Component[]" },
      { name: "gap", type: '"none" | "xs" | "sm" | "md" | "lg"', optional: true },
      { name: "align", type: '"start" | "center" | "end" | "stretch"', optional: true },
      { name: "wrap", type: "boolean", optional: true },
    ],
  },
  {
    name: "Grid",
    group: "layout",
    description: "等宽网格布局（适合 KPI 指标卡、对比卡片）",
    props: [
      { name: "children", type: "Component[]" },
      { name: "cols", type: "number", optional: true },
      { name: "gap", type: '"xs" | "sm" | "md" | "lg"', optional: true },
    ],
  },
  {
    name: "Card",
    group: "layout",
    description: "圆角卡片容器，可选标题与副标题",
    props: [
      { name: "children", type: "Component[]" },
      { name: "title", type: "string", optional: true },
      { name: "subtitle", type: "string", optional: true },
    ],
  },
  {
    name: "Tabs",
    group: "layout",
    description: "选项卡容器，配合 TabItem 使用",
    props: [
      { name: "items", type: "TabItem[]" },
      { name: "defaultTab", type: "string", optional: true },
    ],
  },
  {
    name: "TabItem",
    group: "layout",
    description: "Tabs 的单个选项卡面板",
    props: [
      { name: "value", type: "string" },
      { name: "label", type: "string" },
      { name: "children", type: "Component[]" },
    ],
  },
  {
    name: "Collapsible",
    group: "layout",
    description: "可折叠区块",
    props: [
      { name: "title", type: "string" },
      { name: "children", type: "Component[]" },
      { name: "defaultOpen", type: "boolean", optional: true },
    ],
  },
  {
    name: "Divider",
    group: "layout",
    description: "分割线，可选居中文字标签",
    props: [{ name: "label", type: "string", optional: true }],
  },

  // ── Content ──
  {
    name: "Heading",
    group: "content",
    description: "标题文本（level: 1..4，默认 2）",
    props: [
      { name: "text", type: "string" },
      { name: "level", type: "number", optional: true },
    ],
  },
  {
    name: "Text",
    group: "content",
    description: "正文说明文字",
    props: [
      { name: "content", type: "string" },
      { name: "tone", type: '"default" | "muted" | "success" | "warning" | "danger"', optional: true },
      { name: "size", type: '"xs" | "sm" | "base"', optional: true },
    ],
  },
  {
    name: "Metric",
    group: "content",
    description: "KPI 关键指标卡",
    props: [
      { name: "label", type: "string" },
      { name: "value", type: "string | number" },
      { name: "delta", type: "string", optional: true },
      { name: "trend", type: '"up" | "down" | "flat"', optional: true },
    ],
  },
  {
    name: "Badge",
    group: "content",
    description: "状态标签徽章",
    props: [
      { name: "label", type: "string" },
      { name: "variant", type: '"default" | "secondary" | "outline" | "destructive"', optional: true },
    ],
  },
  {
    name: "Callout",
    group: "content",
    description: "提示/警告/成功/错误说明框",
    props: [
      { name: "title", type: "string" },
      { name: "content", type: "string", optional: true },
      { name: "tone", type: '"info" | "success" | "warning" | "danger"', optional: true },
    ],
  },
  {
    name: "Progress",
    group: "content",
    description: "进度条（默认 max=100）",
    props: [
      { name: "value", type: "number" },
      { name: "max", type: "number", optional: true },
      { name: "label", type: "string", optional: true },
    ],
  },
  {
    name: "Table",
    group: "content",
    description: "轻量数据表格（rows 为二维数组或对象数组）",
    props: [
      { name: "columns", type: "string[]" },
      { name: "rows", type: "any[][]" },
      { name: "caption", type: "string", optional: true },
    ],
  },

  // ── Charts (pure SVG) ──
  {
    name: "Series",
    group: "charts",
    description: "图表数据序列（用于 BarChart / LineChart）",
    props: [
      { name: "name", type: "string" },
      { name: "values", type: "number[]" },
      { name: "color", type: "string", optional: true },
    ],
  },
  {
    name: "Slice",
    group: "charts",
    description: "饼图/环形图分片（用于 PieChart）",
    props: [
      { name: "label", type: "string" },
      { name: "value", type: "number" },
      { name: "color", type: "string", optional: true },
    ],
  },
  {
    name: "BarChart",
    group: "charts",
    description: "纯 SVG 柱状图（支持分组、堆叠、横向）",
    props: [
      { name: "labels", type: "string[]" },
      { name: "series", type: "Series[]" },
      { name: "title", type: "string", optional: true },
      { name: "stacked", type: "boolean", optional: true },
      { name: "horizontal", type: "boolean", optional: true },
    ],
  },
  {
    name: "LineChart",
    group: "charts",
    description: "纯 SVG 折线图（支持面积填充与数据点）",
    props: [
      { name: "labels", type: "string[]" },
      { name: "series", type: "Series[]" },
      { name: "title", type: "string", optional: true },
      { name: "area", type: "boolean", optional: true },
      { name: "showDots", type: "boolean", optional: true },
    ],
  },
  {
    name: "PieChart",
    group: "charts",
    description: "纯 SVG 饼图 / 环形图",
    props: [
      { name: "items", type: "Slice[]" },
      { name: "title", type: "string", optional: true },
      { name: "donut", type: "boolean", optional: true },
    ],
  },
  {
    name: "ScatterSeries",
    group: "charts",
    description: "散点图数据序列（points 支持 [[x, y], [x, y, label]] 或 [{x, y, label?}]）",
    props: [
      { name: "name", type: "string" },
      { name: "points", type: "any[]" },
      { name: "color", type: "string", optional: true },
    ],
  },
  {
    name: "ScatterChart",
    group: "charts",
    description: "纯 SVG 散点图（多类别着色、自动坐标轴、原生悬停 tooltip）",
    props: [
      { name: "series", type: "ScatterSeries[]" },
      { name: "xLabel", type: "string", optional: true },
      { name: "yLabel", type: "string", optional: true },
      { name: "title", type: "string", optional: true },
    ],
  },

  // ── Controls & Forms ──
  {
    name: "Form",
    group: "controls",
    description: "表单容器，提交时自动校验字段并把表单状态随 @ToAssistant 传出",
    props: [
      { name: "name", type: "string" },
      { name: "submitButton", type: "Button" },
      { name: "fields", type: "Component[]" },
    ],
  },
  {
    name: "FormControl",
    group: "controls",
    description: "带标签与提示语的表单项包装器",
    props: [
      { name: "label", type: "string" },
      { name: "input", type: "Component" },
      { name: "hint", type: "string", optional: true },
    ],
  },
  {
    name: "Button",
    group: "controls",
    description: "可点击按钮；未指定 action 时默认发送 label 给助手",
    props: [
      { name: "label", type: "string" },
      { name: "action", type: "ActionExpression", optional: true },
      { name: "variant", type: '"default" | "secondary" | "outline" | "ghost" | "destructive"', optional: true },
    ],
  },
  {
    name: "Input",
    group: "controls",
    description: "文本输入框，支持 rules 校验对象与 $var 双向绑定",
    props: [
      { name: "name", type: "string" },
      { name: "placeholder", type: "string", optional: true },
      { name: "type", type: '"text" | "number" | "email" | "url" | "password"', optional: true },
      { name: "rules", type: "object", optional: true },
      { name: "value", type: "string | number", optional: true, bindable: true },
    ],
  },
  {
    name: "Select",
    group: "controls",
    description: "下拉选择器，配合 SelectItem 与 $var 双向绑定",
    props: [
      { name: "name", type: "string" },
      { name: "items", type: "SelectItem[]" },
      { name: "placeholder", type: "string", optional: true },
      { name: "rules", type: "object", optional: true },
      { name: "value", type: "string", optional: true, bindable: true },
    ],
  },
  {
    name: "SelectItem",
    group: "controls",
    description: "Select 的单个选项",
    props: [
      { name: "value", type: "string" },
      { name: "label", type: "string" },
    ],
  },
  {
    name: "Slider",
    group: "controls",
    description: "数值滑块，可绑定 $var 联动图表或 Canvas data",
    props: [
      { name: "name", type: "string" },
      { name: "min", type: "number", optional: true },
      { name: "max", type: "number", optional: true },
      { name: "step", type: "number", optional: true },
      { name: "value", type: "number", optional: true, bindable: true },
    ],
  },
  {
    name: "Switch",
    group: "controls",
    description: "布尔开关，可绑定 $var",
    props: [
      { name: "name", type: "string" },
      { name: "label", type: "string", optional: true },
      { name: "value", type: "boolean", optional: true, bindable: true },
    ],
  },
  {
    name: "Checkbox",
    group: "controls",
    description: "复选框，可绑定 $var",
    props: [
      { name: "name", type: "string" },
      { name: "label", type: "string", optional: true },
      { name: "value", type: "boolean", optional: true, bindable: true },
    ],
  },

  // ── Freeform Drawing Escape Hatches ──
  {
    name: "Svg",
    group: "drawing",
    description: "安全内联 SVG 画布（自动剥离 script/foreignObject/on*/javascript:）",
    props: [
      { name: "viewBox", type: "string" },
      { name: "markup", type: "string" },
      { name: "label", type: "string", optional: true },
      { name: "height", type: "number", optional: true },
    ],
  },
  {
    name: "Canvas",
    group: "drawing",
    description: "沙箱 HTML/CSS/JS/Canvas iframe（支持在线 https 资源、完整数组/对象 data + window.__CODEV_DATA__ + postMessage 与运行报错提示；流式期间显示占位）",
    props: [
      { name: "html", type: "string" },
      { name: "height", type: "number", optional: true },
      { name: "title", type: "string", optional: true },
      { name: "data", type: "object", optional: true },
    ],
  },
];

export const GENUI_GROUP_LABELS: Record<SpecComponentDef["group"], string> = {
  layout: "布局组件（Layout）",
  content: "内容与数据（Content）",
  charts: "轻量 SVG 图表（Charts）",
  controls: "交互与表单（Controls & Forms）",
  drawing: "自由绘制画布（Drawing）",
};
