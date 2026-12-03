import {
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { Eye, EyeOff } from "lucide-react";

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  ref?: Ref<HTMLInputElement>;
  size?: "sm" | "md";
  mono?: boolean;
  invalid?: boolean;
  leadingIcon?: ReactNode;
  trailing?: ReactNode;
  wrapperClassName?: string;
}

export function TextInput({
  ref,
  size = "md",
  mono = false,
  invalid,
  leadingIcon,
  trailing,
  className,
  wrapperClassName,
  "aria-invalid": ariaInvalid,
  ...rest
}: TextInputProps) {
  const inputClass = ["sv-ui-input", mono ? "is-mono" : "", className ?? ""].filter(Boolean).join(" ");
  const resolvedInvalid = ariaInvalid ?? (invalid ? true : undefined);

  if (!leadingIcon && !trailing) {
    return (
      <input
        ref={ref}
        className={inputClass}
        data-size={size}
        aria-invalid={resolvedInvalid}
        {...rest}
      />
    );
  }

  return (
    <div
      className={wrapperClassName ? `sv-ui-input-wrap ${wrapperClassName}` : "sv-ui-input-wrap"}
      data-has-leading={leadingIcon ? "true" : undefined}
      data-has-trailing={trailing ? "true" : undefined}
    >
      {leadingIcon ? (
        <span className="sv-ui-input-leading" aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      <input
        ref={ref}
        className={inputClass}
        data-size={size}
        aria-invalid={resolvedInvalid}
        {...rest}
      />
      {trailing ? <span className="sv-ui-input-trailing">{trailing}</span> : null}
    </div>
  );
}

export interface PasswordInputProps extends Omit<TextInputProps, "type" | "trailing"> {
  toggleLabelShow?: string;
  toggleLabelHide?: string;
}

export function PasswordInput({
  toggleLabelShow = "Show password",
  toggleLabelHide = "Hide password",
  disabled,
  ...rest
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <TextInput
      {...rest}
      type={visible ? "text" : "password"}
      disabled={disabled}
      trailing={
        <button
          type="button"
          className="sv-ui-input-icon-btn"
          aria-pressed={visible}
          aria-label={visible ? toggleLabelHide : toggleLabelShow}
          disabled={disabled}
          onClick={() => setVisible((prev) => !prev)}
        >
          {visible ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
        </button>
      }
    />
  );
}

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
  mono?: boolean;
  invalid?: boolean;
}

export function TextArea({
  ref,
  mono = false,
  invalid,
  className,
  "aria-invalid": ariaInvalid,
  ...rest
}: TextAreaProps) {
  const areaClass = ["sv-ui-textarea", mono ? "is-mono" : "", className ?? ""].filter(Boolean).join(" ");
  const resolvedInvalid = ariaInvalid ?? (invalid ? true : undefined);

  return <textarea ref={ref} className={areaClass} aria-invalid={resolvedInvalid} {...rest} />;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface ColorInputProps {
  id?: string;
  value: string;
  swatchValue?: string;
  onChange: (hex: string) => void;
  pickerAriaLabel?: string;
  inputAriaLabel?: string;
  ariaDescribedBy?: string;
  placeholder?: string;
  pattern?: string;
  disabled?: boolean;
  className?: string;
}

export function ColorInput({
  id,
  value,
  swatchValue,
  onChange,
  pickerAriaLabel = "Color picker",
  inputAriaLabel,
  ariaDescribedBy,
  placeholder = "#235d67",
  pattern,
  disabled = false,
  className,
}: ColorInputProps) {
  const candidate = swatchValue ?? value;
  const safeSwatch = HEX_COLOR_RE.test(candidate) ? candidate : "#235d67";

  return (
    <div className={className ? `sv-ui-color-row ${className}` : "sv-ui-color-row"}>
      <input
        type="color"
        className="sv-ui-color-swatch"
        aria-label={pickerAriaLabel}
        value={safeSwatch}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      <TextInput
        id={id}
        mono
        value={value}
        maxLength={7}
        pattern={pattern}
        placeholder={placeholder}
        aria-label={inputAriaLabel}
        aria-describedby={ariaDescribedBy}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
