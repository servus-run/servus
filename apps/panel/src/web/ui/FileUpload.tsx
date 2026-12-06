import { useId, useRef, useState, type ReactNode } from "react";
import { Trash2, Upload } from "lucide-react";

export interface FileDropzoneProps {
  accept?: string;
  label: string;
  inputAriaLabel?: string;
  hint?: string;
  buttonLabel?: string;
  removeLabel?: string;
  hasValue?: boolean;
  preview?: ReactNode;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onSelectFile: (file: File) => void;
  onRemove?: () => void;
  className?: string;
}

export function FileDropzone({
  accept,
  label,
  inputAriaLabel,
  hint,
  buttonLabel = "Upload file",
  removeLabel = "Remove",
  hasValue = false,
  preview,
  busy = false,
  disabled = false,
  error,
  onSelectFile,
  onRemove,
  className,
}: FileDropzoneProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = (file: File | undefined) => {
    if (!file || disabled || busy) return;
    onSelectFile(file);
  };

  return (
    <div className={className ? `sv-ui-dropzone-wrap ${className}` : "sv-ui-dropzone-wrap"}>
      <div
        className="sv-ui-dropzone"
        data-dragging={dragging ? "true" : undefined}
        data-disabled={disabled || busy ? "true" : undefined}
        onDragOver={(event) => {
          if (disabled || busy) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          handleFile(file);
        }}
      >
        {preview ? <div className="sv-ui-dropzone-preview">{preview}</div> : null}

        <div className="sv-ui-dropzone-copy">
          <strong>{label}</strong>
          {hint ? <span>{hint}</span> : null}
        </div>

        <div className="sv-ui-dropzone-actions">
          <input
            ref={inputRef}
            id={id}
            type="file"
            accept={accept}
            aria-label={inputAriaLabel ?? label}
            className="sr-only"
            disabled={disabled || busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              handleFile(file);
              event.target.value = "";
            }}
          />
          <button
            type="button"
            className="button button-small"
            disabled={disabled || busy}
            onClick={() => inputRef.current?.click()}
          >
            <Upload size={14} aria-hidden="true" />
            {busy ? "Uploading..." : buttonLabel}
          </button>
          {hasValue && onRemove ? (
            <button
              type="button"
              className="button button-small"
              disabled={disabled || busy}
              onClick={onRemove}
            >
              <Trash2 size={14} aria-hidden="true" />
              {removeLabel}
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <p className="sv-ui-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
