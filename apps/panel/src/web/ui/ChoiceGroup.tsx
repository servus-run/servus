import type { ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  ariaLabel: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}

export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={className ? `sv-ui-segmented ${className}` : "sv-ui-segmented"}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            className="sv-ui-segmented-btn"
            aria-pressed={active}
            title={opt.title}
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
          >
            {opt.icon ? <span aria-hidden="true">{opt.icon}</span> : null}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface RadioCardOption<T extends string> {
  value: T;
  title: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export interface RadioCardGroupProps<T extends string> {
  name: string;
  value: T;
  options: readonly RadioCardOption<T>[];
  onChange: (value: T) => void;
  columns?: 1 | 2;
  disabled?: boolean;
  className?: string;
}

export function RadioCardGroup<T extends string>({
  name,
  value,
  options,
  onChange,
  columns = 1,
  disabled = false,
  className,
}: RadioCardGroupProps<T>) {
  return (
    <div
      className={className ? `sv-ui-radio-grid ${className}` : "sv-ui-radio-grid"}
      data-columns={columns}
    >
      {options.map((opt) => (
        <label key={opt.value} className="sv-ui-radio-card">
          <input
            type="radio"
            name={name}
            value={opt.value}
            checked={value === opt.value}
            disabled={disabled || opt.disabled}
            onChange={() => onChange(opt.value)}
          />
          <span className="sv-ui-radio-copy">
            <strong>{opt.title}</strong>
            {opt.description ? <small>{opt.description}</small> : null}
          </span>
        </label>
      ))}
    </div>
  );
}

export interface CheckboxTileProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function CheckboxTile({
  id,
  checked,
  onChange,
  label,
  description,
  disabled = false,
  className,
}: CheckboxTileProps) {
  return (
    <label className={className ? `sv-ui-checkbox-tile ${className}` : "sv-ui-checkbox-tile"}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="sv-ui-checkbox-copy">
        <span>{label}</span>
        {description ? <small>{description}</small> : null}
      </span>
    </label>
  );
}
