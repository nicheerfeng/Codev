import { createGenUiLibrary, defineComponent, type Library } from "../core";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";
import {
  BarChartComponent,
  LineChartComponent,
  PieChartComponent,
  ScatterChartComponent,
  ScatterSeriesComponent,
  SeriesComponent,
  SliceComponent,
} from "./charts";
import {
  BadgeComponent,
  CalloutComponent,
  HeadingComponent,
  MetricComponent,
  ProgressComponent,
  TableComponent,
  TextComponent,
} from "./content";
import {
  ButtonComponent,
  CheckboxComponent,
  FormComponent,
  FormControlComponent,
  InputComponent,
  SelectComponent,
  SelectItemComponent,
  SliderComponent,
  SwitchComponent,
} from "./controls";
import { CanvasComponent, SvgComponent } from "./drawing";
import {
  CardComponent,
  CollapsibleComponent,
  ColComponent,
  DividerComponent,
  GridComponent,
  RowComponent,
  TabItemComponent,
  TabsComponent,
} from "./layout";
import {
  GENUI_COMPONENT_SPECS,
  GENUI_CUSTOM_ACTIONS,
  GENUI_ROOT,
} from "./spec";

const COMPONENT_RENDERERS: Record<string, OpenUiComponentRenderer<any>> = {
  Col: ColComponent,
  Row: RowComponent,
  Grid: GridComponent,
  Card: CardComponent,
  Tabs: TabsComponent,
  TabItem: TabItemComponent,
  Collapsible: CollapsibleComponent,
  Divider: DividerComponent,
  Heading: HeadingComponent,
  Text: TextComponent,
  Metric: MetricComponent,
  Badge: BadgeComponent,
  Callout: CalloutComponent,
  Progress: ProgressComponent,
  Table: TableComponent,
  Series: SeriesComponent,
  Slice: SliceComponent,
  ScatterSeries: ScatterSeriesComponent,
  BarChart: BarChartComponent,
  LineChart: LineChartComponent,
  PieChart: PieChartComponent,
  ScatterChart: ScatterChartComponent,
  Form: FormComponent,
  FormControl: FormControlComponent,
  Button: ButtonComponent,
  Input: InputComponent,
  Select: SelectComponent,
  SelectItem: SelectItemComponent,
  Slider: SliderComponent,
  Switch: SwitchComponent,
  Checkbox: CheckboxComponent,
  Svg: SvgComponent,
  Canvas: CanvasComponent,
};

export const codevUiLibrary: Library<OpenUiComponentRenderer<any>, string> = createGenUiLibrary({
  id: "codev-ui",
  root: GENUI_ROOT,
  components: GENUI_COMPONENT_SPECS.map((spec) => {
    const renderer = COMPONENT_RENDERERS[spec.name];
    if (!renderer) {
      throw new Error(`Missing OpenUI component renderer for "${spec.name}"`);
    }
    return defineComponent({
      name: spec.name,
      group: spec.group,
      description: spec.description,
      props: spec.props,
      component: renderer,
    });
  }),
  actions: GENUI_CUSTOM_ACTIONS,
});

export {
  GENUI_COMPONENT_SPECS,
  GENUI_CUSTOM_ACTIONS,
  GENUI_GROUP_LABELS,
  GENUI_ROOT,
} from "./spec";
export { buildCanvasSrcDoc, CANVAS_CSP, sanitizeCanvasData, sanitizeSvgMarkup } from "./drawing";
