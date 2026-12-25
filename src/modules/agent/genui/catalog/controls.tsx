import { useEffect } from "react";
import { Button as UiButton } from "@/components/ui/button";
import { Checkbox as UiCheckbox } from "@/components/ui/checkbox";
import { Input as UiInput } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select as UiSelect,
  SelectContent,
  SelectItem as UiSelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider as UiSlider } from "@/components/ui/slider";
import { Switch as UiSwitch } from "@/components/ui/switch";
import type { ActionPlan, ElementNode } from "../core";
import {
  OpenUiContext,
  useOpenUi,
  useOpenUiField,
  useOpenUiFormScope,
} from "../renderer/OpenUiContext";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";

export const FormComponent: OpenUiComponentRenderer<{
  name?: string;
  submitButton?: unknown;
  fields?: unknown;
}> = ({ props, renderNode }) => {
  const formName = String(props.name ?? "form");
  const scopedCtx = useOpenUiFormScope(formName);
  return (
    <OpenUiContext.Provider value={scopedCtx}>
      <form
        className="flex w-full flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <div className="flex flex-col gap-1.5">{renderNode(props.fields)}</div>
        {props.submitButton != null && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {renderNode(props.submitButton)}
          </div>
        )}
      </form>
    </OpenUiContext.Provider>
  );
};

export const FormControlComponent: OpenUiComponentRenderer<{
  label?: string;
  input?: unknown;
  hint?: string;
}> = ({ props, renderNode }) => (
  <div className="flex w-full flex-col gap-0.5">
    {props.label && <Label className="text-[11px] text-foreground">{props.label}</Label>}
    {renderNode(props.input)}
    {props.hint && <span className="text-[10px] text-muted-foreground">{props.hint}</span>}
  </div>
);

export const ButtonComponent: OpenUiComponentRenderer<{
  label?: string;
  action?: ActionPlan;
  variant?: string;
}> = ({ props }) => {
  const { view, formName, triggerAction } = useOpenUi();
  const label = props.label == null ? "操作" : String(props.label);
  const v = props.variant;
  const variant =
    v === "secondary" || v === "outline" || v === "ghost" || v === "destructive" ? v : "default";
  return (
    <UiButton
      type="button"
      size="sm"
      variant={variant}
      disabled={view.isStreaming}
      className="h-[26px] rounded-md px-2.5 text-[11px]"
      onClick={() => triggerAction(label, formName, props.action)}
    >
      {label}
    </UiButton>
  );
};

export const InputComponent: OpenUiComponentRenderer<{
  name?: string;
  placeholder?: string;
  type?: string;
  rules?: unknown;
  value?: unknown;
}> = ({ props }) => {
  const { view, formName, formValidation } = useOpenUi();
  const name = String(props.name ?? "input");
  const field = useOpenUiField(name, props.value);
  const value = field.value == null ? "" : String(field.value);
  const error = formValidation.getFieldError(formName, name);

  useEffect(() => {
    if (!formName || !props.rules) return;
    return formValidation.register(
      formName,
      name,
      () => (field.isReactive ? field.value : view.getFieldValue(formName, name)),
      props.rules,
    );
  }, [formName, name, props.rules, formValidation, field.isReactive, field.value, view]);

  return (
    <div className="flex w-full flex-col gap-1">
      <UiInput
        type={props.type ?? "text"}
        placeholder={props.placeholder ?? ""}
        value={value}
        disabled={view.isStreaming}
        aria-invalid={Boolean(error)}
        className="h-7 rounded-md text-[11px]"
        onChange={(e) => {
          const next = props.type === "number" ? e.target.value : e.target.value;
          formValidation.clearFieldError(formName, name);
          if (field.isReactive) {
            field.setValue(next);
          } else {
            view.setFieldValue(formName, "input", name, next);
          }
        }}
      />
      {error && <span className="text-[11px] text-destructive">{error}</span>}
    </div>
  );
};

export const SelectItemComponent: OpenUiComponentRenderer<Record<string, unknown>> = () => null;

export const SelectComponent: OpenUiComponentRenderer<{
  name?: string;
  items?: unknown;
  placeholder?: string;
  rules?: unknown;
  value?: unknown;
}> = ({ props }) => {
  const { view, formName, formValidation } = useOpenUi();
  const name = String(props.name ?? "select");
  const field = useOpenUiField(name, props.value);
  const current = field.value == null ? "" : String(field.value);
  const error = formValidation.getFieldError(formName, name);

  const items = (Array.isArray(props.items) ? props.items : [])
    .filter(
      (item): item is ElementNode =>
        typeof item === "object" &&
        item !== null &&
        (item as ElementNode).type === "element" &&
        (item as ElementNode).typeName === "SelectItem",
    )
    .map((node, idx) => ({
      value: String(node.props.value ?? `opt-${idx}`),
      label: String(node.props.label ?? node.props.value ?? `选项 ${idx + 1}`),
    }));

  useEffect(() => {
    if (!formName || !props.rules) return;
    return formValidation.register(
      formName,
      name,
      () => (field.isReactive ? field.value : view.getFieldValue(formName, name)),
      props.rules,
    );
  }, [formName, name, props.rules, formValidation, field.isReactive, field.value, view]);

  return (
    <div className="flex w-full flex-col gap-1">
      <UiSelect
        value={current}
        disabled={view.isStreaming}
        onValueChange={(next) => {
          formValidation.clearFieldError(formName, name);
          if (field.isReactive) field.setValue(next);
          else view.setFieldValue(formName, "select", name, next);
        }}
      >
        <SelectTrigger className="h-7 w-full rounded-md text-[11px]">
          <SelectValue placeholder={props.placeholder ?? "请选择"} />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <UiSelectItem key={item.value} value={item.value} className="text-[11px]">
              {item.label}
            </UiSelectItem>
          ))}
        </SelectContent>
      </UiSelect>
      {error && <span className="text-[11px] text-destructive">{error}</span>}
    </div>
  );
};

export const SliderComponent: OpenUiComponentRenderer<{
  name?: string;
  min?: number;
  max?: number;
  step?: number;
  value?: unknown;
}> = ({ props }) => {
  const { view, formName } = useOpenUi();
  const name = String(props.name ?? "slider");
  const field = useOpenUiField(name, props.value);
  const min = Number.isFinite(Number(props.min)) ? Number(props.min) : 0;
  const max = Number.isFinite(Number(props.max)) ? Number(props.max) : 100;
  const step = Number.isFinite(Number(props.step)) && Number(props.step) > 0 ? Number(props.step) : 1;
  const numVal = Number.isFinite(Number(field.value)) ? Number(field.value) : min;

  return (
    <div className="flex w-full items-center gap-3">
      <UiSlider
        min={min}
        max={max}
        step={step}
        value={[numVal]}
        disabled={view.isStreaming}
        className="flex-1"
        onValueChange={([next]) => {
          if (next == null) return;
          if (field.isReactive) field.setValue(next);
          else view.setFieldValue(formName, "slider", name, next);
        }}
      />
      <span className="min-w-9 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
        {numVal}
      </span>
    </div>
  );
};

export const SwitchComponent: OpenUiComponentRenderer<{
  name?: string;
  label?: string;
  value?: unknown;
}> = ({ props }) => {
  const { view, formName } = useOpenUi();
  const name = String(props.name ?? "switch");
  const field = useOpenUiField(name, props.value);
  const checked = Boolean(field.value);

  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-foreground">
      <UiSwitch
        size="sm"
        checked={checked}
        disabled={view.isStreaming}
        onCheckedChange={(next) => {
          if (field.isReactive) field.setValue(next);
          else view.setFieldValue(formName, "switch", name, next);
        }}
      />
      {props.label && <span>{props.label}</span>}
    </label>
  );
};

export const CheckboxComponent: OpenUiComponentRenderer<{
  name?: string;
  label?: string;
  value?: unknown;
}> = ({ props }) => {
  const { view, formName } = useOpenUi();
  const name = String(props.name ?? "checkbox");
  const field = useOpenUiField(name, props.value);
  const checked = Boolean(field.value);

  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-foreground">
      <UiCheckbox
        checked={checked}
        disabled={view.isStreaming}
        onCheckedChange={(state) => {
          const next = state === true;
          if (field.isReactive) field.setValue(next);
          else view.setFieldValue(formName, "checkbox", name, next);
        }}
      />
      {props.label && <span>{props.label}</span>}
    </label>
  );
};
