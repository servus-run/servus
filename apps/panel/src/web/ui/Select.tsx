import type { ReactNode, Ref, SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  ref?: Ref<HTMLSelectElement>;
  size?: "sm" | "md";
  mono?: boolean;
  invalid?: boolean;
  options?: readonly SelectOption[];
  wrapperClassName?: string;
  children?: ReactNode;
}

export function Select({
  ref,
  size = "md",
  mono = false,
  invalid,
  options,
  className,
  wrapperClassName,
  children,
  "aria-invalid": ariaInvalid,
  ...rest
}: SelectProps) {
  const selectClass = ["sv-ui-select", mono ? "is-mono" : "", className ?? ""].filter(Boolean).join(" ");
  const resolvedInvalid = ariaInvalid ?? (invalid ? true : undefined);

  return (
    <div className={wrapperClassName ? `sv-ui-select-wrap ${wrapperClassName}` : "sv-ui-select-wrap"}>
      <select
        ref={ref}
        className={selectClass}
        data-size={size}
        aria-invalid={resolvedInvalid}
        {...rest}
      >
        {options
          ? options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))
          : children}
      </select>
      <span className="sv-ui-select-chevron" aria-hidden="true">
        <ChevronDown size={15} />
      </span>
    </div>
  );
}
