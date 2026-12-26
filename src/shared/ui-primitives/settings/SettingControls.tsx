import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import ViewIcon from "@hugeicons/core-free-icons/ViewIcon";
import ViewOffIcon from "@hugeicons/core-free-icons/ViewOffIcon";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState, type ReactNode } from "react";

export type SettingSegmentOption<T extends string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  title?: string;
};

/**
 * 统一分段选择器：外层微弱轨道，内部选中项无边框，仅靠柔和底色与字重区分状态。
 */
export function SettingSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  role,
  ariaLabel,
  className,
}: {
  options: ReadonlyArray<SettingSegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  role?: "tablist";
  ariaLabel?: string;
  className?: string;
}) {
  const isTablist = role === "tablist";
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/50 bg-muted/40 p-0.5",
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={isTablist ? "tab" : undefined}
            aria-selected={isTablist ? selected : undefined}
            aria-pressed={isTablist ? undefined : selected}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-[11px] transition-colors",
              selected
                ? "bg-accent font-medium text-accent-foreground shadow-xs"
                : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

export type SettingSelectOption<T extends string = string> = {
  value: T;
  label: ReactNode;
};

const SETTING_SELECT_WIDTHS = {
  default: "w-24",
  medium: "w-32",
  wide: "w-52",
} as const;

/**
 * 统一设置下拉选择器：高度、圆角、边框与字号由 settings-surface.css 单一来源控制。
 */
export function SettingSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  width = "default",
  disabled,
  ariaLabel,
  placeholder,
  className,
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<SettingSelectOption<T>>;
  width?: keyof typeof SETTING_SELECT_WIDTHS;
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onValueChange(next as T)}
    >
      <SelectTrigger
        size="sm"
        aria-label={ariaLabel}
        className={cn(SETTING_SELECT_WIDTHS[width], className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="text-[11px]"
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const SETTING_NUMBER_WIDTHS = {
  compact: "w-16",
  default: "w-24",
} as const;

/**
 * 统一设置数值输入框：内置 draft 状态支持自由清空重输，blur / Enter 时校验并 clamp。
 */
export function SettingNumberInput({
  id,
  value,
  onChange,
  min,
  max,
  step,
  integer = false,
  clamp,
  unit,
  width = "default",
  disabled,
  ariaLabel,
  className,
}: {
  id?: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  clamp?: (value: number) => number;
  unit?: string;
  width?: keyof typeof SETTING_NUMBER_WIDTHS;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const normalized = integer ? Math.round(parsed) : parsed;
    const next = clamp
      ? clamp(normalized)
      : Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, normalized));
    setDraft(String(next));
    if (next !== value) onChange(next);
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={ariaLabel}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        className={cn(
          SETTING_NUMBER_WIDTHS[width],
          "px-2 text-right text-[11px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
          className,
        )}
      />
      {unit && (
        <span className="text-[11px] text-muted-foreground">{unit}</span>
      )}
    </div>
  );
}

/**
 * 统一设置滑块：基于 shadcn Slider + 右侧等宽数值读数（≥11px）。
 */
export function SettingSlider({
  id,
  value,
  min,
  max,
  step = 1,
  disabled,
  formatValue,
  onChange,
  ariaLabel,
  className,
  trackClassName,
}: {
  id?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  formatValue?: (value: number) => string;
  onChange: (value: number) => void;
  ariaLabel?: string;
  className?: string;
  trackClassName?: string;
}) {
  return (
    <div className={cn("flex shrink-0 items-center gap-2", className)}>
      <Slider
        id={id}
        value={[value]}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={ariaLabel}
        className={cn("w-28", trackClassName)}
        onValueChange={([next]) => {
          if (next !== undefined) onChange(next);
        }}
      />
      <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
        {formatValue ? formatValue(value) : String(value)}
      </span>
    </div>
  );
}

/**
 * 统一密钥显隐输入框：支持非受控（内置切换）与受控（`show` + `onToggleShow`，用于懒加载密钥）。
 */
export function SettingSecretInput({
  id,
  value,
  onChange,
  placeholder,
  disabled,
  required,
  ariaLabel,
  toggleLabel,
  show,
  onToggleShow,
  className,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  ariaLabel?: string;
  toggleLabel?: string;
  show?: boolean;
  onToggleShow?: () => void;
  className?: string;
}) {
  const [internalShow, setInternalShow] = useState(false);
  const visible = show ?? internalShow;
  const toggle = () => {
    if (onToggleShow) onToggleShow();
    else setInternalShow((prev) => !prev);
  };
  const label = toggleLabel
    ? visible
      ? `隐藏 ${toggleLabel}`
      : `显示 ${toggleLabel}`
    : visible
      ? "隐藏密钥"
      : "显示密钥";

  return (
    <div className="relative min-w-0 flex-1">
      <Input
        id={id}
        type={visible ? "text" : "password"}
        autoComplete="off"
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cn("pr-8 font-mono text-[11px]", className)}
      />
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        disabled={disabled}
        aria-label={label}
        title={label}
        onClick={toggle}
        className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground/70 hover:bg-transparent hover:text-foreground"
      >
        <HugeiconsIcon icon={visible ? ViewOffIcon : ViewIcon} size={13} />
      </Button>
    </div>
  );
}
