import { type FieldsetHTMLAttributes, type ReactNode } from "react";

export interface FieldProps {
  label: ReactNode;
  htmlFor?: string;
  labelIcon?: ReactNode;
  labelEnd?: ReactNode;
  required?: boolean;
  description?: ReactNode;
  descriptionId?: string;
  error?: ReactNode;
  errorId?: string;
  className?: string;
  children: ReactNode;
}

export function Field({
  label,
  htmlFor,
  labelIcon,
  labelEnd,
  required = false,
  description,
  descriptionId,
  error,
  errorId,
  className,
  children,
}: FieldProps) {
  return (
    <div className={className ? `sv-ui-field ${className}` : "sv-ui-field"}>
      <div className="sv-ui-field-label-row">
        <span className="sv-ui-label-group">
          <label className="sv-ui-label" htmlFor={htmlFor}>
            {labelIcon ? <span aria-hidden="true">{labelIcon}</span> : null}
            <span>{label}</span>
          </label>
          {required ? (
            <span className="sv-ui-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </span>
        {labelEnd ? <span className="sv-ui-label-end">{labelEnd}</span> : null}
      </div>
      {children}
      {description ? (
        <p id={descriptionId} className="sv-ui-description">
          {description}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="sv-ui-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function FieldGrid({
  columns = 2,
  className,
  children,
}: {
  columns?: 1 | 2 | 3;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={className ? `sv-ui-grid ${className}` : "sv-ui-grid"}
      data-columns={columns}
    >
      {children}
    </div>
  );
}

export interface FieldsetProps extends FieldsetHTMLAttributes<HTMLFieldSetElement> {
  legend: ReactNode;
  legendSrOnly?: boolean;
  variant?: "boxed" | "plain";
  children: ReactNode;
}

export function Fieldset({
  legend,
  legendSrOnly = false,
  variant = "boxed",
  className,
  children,
  ...rest
}: FieldsetProps) {
  return (
    <fieldset
      className={className ? `sv-ui-fieldset ${className}` : "sv-ui-fieldset"}
      data-variant={variant}
      {...rest}
    >
      <legend className={legendSrOnly ? "sr-only" : undefined}>{legend}</legend>
      {children}
    </fieldset>
  );
}

export function InlineActions({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `sv-ui-inline-actions ${className}` : "sv-ui-inline-actions"}>
      {children}
    </div>
  );
}
