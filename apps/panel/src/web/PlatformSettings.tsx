import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Globe, Link2, RotateCcw, SlidersHorizontal, Trash2, Upload } from "lucide-react";
import {
  DEFAULT_BRANDING,
  LEGACY_DEFAULT_ACCENT_COLORS,
  type PlatformBrandingSettings,
  type SupportedLocale,
} from "../shared/platform-settings.js";
import { api, errorMessage } from "./api.js";
import { LocaleSelect, useI18n } from "./i18n.js";
import {
  ACCENT_PRESETS,
  applyAccentToRoot,
  cacheSystemAccent,
  findAccentPresetByHex,
  isHexColor,
  resolveAccentToken,
  useTheme,
} from "./theme.js";
import {
  ColorInput,
  Field,
  FieldGrid,
  FileDropzone,
  InlineActions,
  SegmentedControl,
  SettingsSection,
  TextArea,
  TextInput,
  ToggleRow,
} from "./ui/index.js";

const MAX_LOGO_BYTES = 512 * 1024;
const LOCAL_LOGO_PREFIX = "/api/v1/platform/logo";

function DefaultLogoFallback() {
  return (
    <svg width={24} height={24} viewBox="0 0 501 501" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M300.555 0.783691C411.012 0.783691 500.555 90.3268 500.555 200.784C500.555 311.241 411.012 400.784 300.555 400.784H100.555L129.844 371.494C175.119 326.219 236.526 300.784 300.555 300.784C355.783 300.784 400.555 256.012 400.555 200.784C400.555 145.555 355.783 100.784 300.555 100.784H200.555C145.326 100.784 100.555 145.555 100.555 200.784V400.784L0.554688 500.784V200.784C0.554688 90.3268 90.0977 0.783691 200.555 0.783691H300.555Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function PlatformSettings() {
  const id = useId();
  const client = useQueryClient();
  const { t } = useI18n();
  const { resolved } = useTheme();
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const query = useQuery({
    queryKey: ["platform-branding"],
    queryFn: ({ signal }) => api<PlatformBrandingSettings>("/platform/branding", { signal }),
  });

  const savedAccentRef = useRef<string>(query.data?.accentColor ?? DEFAULT_BRANDING.accentColor);
  const previewDirtyRef = useRef(false);

  const [draft, setDraft] = useState<PlatformBrandingSettings>(DEFAULT_BRANDING);
  const [logoMode, setLogoMode] = useState<"upload" | "url">("upload");
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoPreviewFailed, setLogoPreviewFailed] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (query.data && typeof query.data.brandName === "string") {
      const normalizedAccent = LEGACY_DEFAULT_ACCENT_COLORS.includes(query.data.accentColor.toLowerCase())
        ? DEFAULT_BRANDING.accentColor
        : query.data.accentColor;
      savedAccentRef.current = normalizedAccent;
      previewDirtyRef.current = false;
      setDraft({ ...DEFAULT_BRANDING, ...query.data, accentColor: normalizedAccent });
      if (query.data.logoUrl && /^https:\/\//i.test(query.data.logoUrl)) {
        setLogoMode("url");
      }
      setLogoPreviewFailed(false);
    }
  }, [query.data]);

  // Restore saved system accent if admin previews another accent and navigates away without saving
  useEffect(() => {
    return () => {
      if (previewDirtyRef.current) {
        applyAccentToRoot(resolveAccentToken(savedAccentRef.current));
      }
    };
  }, []);

  const save = useMutation({
    mutationFn: () =>
      api<PlatformBrandingSettings>("/settings/branding", {
        method: "PUT",
        body: {
          brandName: draft.brandName,
          accentColor: draft.accentColor,
          logoUrl: draft.logoUrl || null,
          defaultLocale: draft.defaultLocale,
          maintenanceMode: draft.maintenanceMode,
          maintenanceTitle: draft.maintenanceTitle,
          maintenanceMessage: draft.maintenanceMessage,
          customErrorTitle: draft.customErrorTitle,
          customErrorMessage: draft.customErrorMessage,
        },
      }),
    onSuccess: (updated) => {
      setSaved(true);
      savedAccentRef.current = updated.accentColor;
      previewDirtyRef.current = false;
      const token = resolveAccentToken(updated.accentColor);
      applyAccentToRoot(token);
      cacheSystemAccent(token);
      client.setQueryData(["platform-branding"], updated);
    },
  });

  const uploadLogo = useMutation({
    mutationFn: (file: File) =>
      api<PlatformBrandingSettings>("/settings/branding/logo", {
        method: "POST",
        binary: file,
      }),
    onSuccess: (updated) => {
      setLogoError(null);
      setLogoPreviewFailed(false);
      setDraft((prev) => ({ ...prev, logoUrl: updated.logoUrl }));
      client.setQueryData(["platform-branding"], updated);
    },
    onError: (error) => {
      setLogoError(errorMessage(error));
    },
  });

  const removeLogo = useMutation({
    mutationFn: () =>
      api<PlatformBrandingSettings>("/settings/branding/logo", {
        method: "DELETE",
      }),
    onSuccess: (updated) => {
      setLogoError(null);
      setLogoPreviewFailed(false);
      setDraft((prev) => ({ ...prev, logoUrl: null }));
      client.setQueryData(["platform-branding"], updated);
    },
    onError: (error) => {
      setLogoError(errorMessage(error));
    },
  });

  const handleSelectLogoFile = (file: File) => {
    setLogoError(null);
    if (file.size === 0) {
      setLogoError("Selected file is empty.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError("Logo file must be 512 KB or smaller.");
      return;
    }
    uploadLogo.mutate(file);
  };

  const handleRemoveLogo = () => {
    setLogoError(null);
    setLogoPreviewFailed(false);
    if (draft.logoUrl?.startsWith(LOCAL_LOGO_PREFIX)) {
      removeLogo.mutate();
    } else {
      setSaved(false);
      setDraft((prev) => ({ ...prev, logoUrl: null }));
    }
  };

  const matchedPreset = findAccentPresetByHex(draft.accentColor);
  const activePresetIndex = matchedPreset ? ACCENT_PRESETS.findIndex((p) => p.id === matchedPreset.id) : -1;
  const focusablePresetIndex = activePresetIndex >= 0 ? activePresetIndex : 0;
  const isDefaultAccent =
    draft.accentColor.toLowerCase() === DEFAULT_BRANDING.accentColor.toLowerCase() || matchedPreset?.id === "teal";

  const previewAccent = (hex: string) => {
    setSaved(false);
    setDraft((prev) => ({ ...prev, accentColor: hex }));
    if (isHexColor(hex)) {
      previewDirtyRef.current = true;
      applyAccentToRoot(resolveAccentToken(hex));
    }
  };

  const externalLogoUrl = draft.logoUrl && /^https:\/\//i.test(draft.logoUrl) ? draft.logoUrl : "";
  const logoPreviewNode =
    draft.logoUrl && !logoPreviewFailed ? (
      <img
        src={draft.logoUrl}
        alt="Panel logo preview"
        onError={() => setLogoPreviewFailed(true)}
      />
    ) : (
      <DefaultLogoFallback />
    );

  return (
    <SettingsSection
      ariaLabel="Branding, language and status pages"
      title={t("settings.branding", "Branding, language & status pages")}
      description="Customize instance branding, system-wide accent color, default UI language (EN / PL / 简体中文), and maintenance or custom error pages."
      icon={<SlidersHorizontal size={16} aria-hidden="true" />}
    >
      <form
        className="sv-settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          save.mutate();
        }}
      >
        <FieldGrid columns={2}>
          <Field htmlFor={`${id}-brand-name`} label="Panel brand name" required>
            <TextInput
              id={`${id}-brand-name`}
              value={draft.brandName}
              maxLength={60}
              required
              onChange={(e) => setDraft({ ...draft, brandName: e.target.value })}
            />
          </Field>

          <Field
            htmlFor={`${id}-locale`}
            label="Default language"
            labelIcon={<Globe size={14} />}
          >
            <LocaleSelect
              id={`${id}-locale`}
              ariaLabel="Default language"
              value={draft.defaultLocale}
              onChange={(next: SupportedLocale) => setDraft({ ...draft, defaultLocale: next })}
            />
          </Field>
        </FieldGrid>

        <div className="sv-settings-subsection">
          <div className="sv-appearance-head">
            <span className="sv-appearance-label">Panel logo</span>
            <SegmentedControl
              ariaLabel="Logo source"
              value={logoMode}
              onChange={(mode) => {
                setLogoMode(mode);
                setLogoError(null);
              }}
              options={[
                { value: "upload", label: "Upload file", icon: <Upload size={13} /> },
                { value: "url", label: "From URL", icon: <Link2 size={13} /> },
              ]}
            />
          </div>

          {logoMode === "upload" ? (
            <FileDropzone
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              label={draft.logoUrl?.startsWith(LOCAL_LOGO_PREFIX) ? "Custom logo uploaded" : "Drop a logo file here or upload from your device"}
              hint="PNG, SVG, WebP, JPG or GIF · up to 512 KB. Saved immediately for all users."
              buttonLabel={draft.logoUrl ? "Replace file" : "Choose file"}
              removeLabel="Remove"
              hasValue={Boolean(draft.logoUrl)}
              preview={logoPreviewNode}
              busy={uploadLogo.isPending || removeLogo.isPending}
              error={logoError}
              onSelectFile={handleSelectLogoFile}
              onRemove={handleRemoveLogo}
            />
          ) : (
            <Field
              htmlFor={`${id}-logo-url`}
              label="Logo image URL (https://)"
              description="Enter a direct HTTPS image URL (SVG, PNG, WebP) and click Save to apply."
              descriptionId={`${id}-logo-url-help`}
              error={
                logoPreviewFailed && externalLogoUrl
                  ? "Could not load an image from this URL. Check that it points directly to an image."
                  : undefined
              }
            >
              <div className="sv-ui-url-preview-row">
                <div className="sv-ui-dropzone-preview">{logoPreviewNode}</div>
                <TextInput
                  id={`${id}-logo-url`}
                  type="url"
                  value={externalLogoUrl}
                  placeholder="https://example.com/logo.svg"
                  aria-describedby={`${id}-logo-url-help`}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setSaved(false);
                    setLogoPreviewFailed(false);
                    setDraft({ ...draft, logoUrl: e.target.value || null });
                  }}
                />
                {draft.logoUrl ? (
                  <button
                    type="button"
                    className="button button-small"
                    onClick={handleRemoveLogo}
                    aria-label="Remove logo"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </Field>
          )}
        </div>

        <div className="sv-settings-subsection">
          <div className="sv-appearance-head">
            <span className="sv-appearance-label">System accent color</span>
            <InlineActions>
              <span className="sv-appearance-hint">Applies across the entire panel for all users</span>
              {!isDefaultAccent ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => previewAccent(DEFAULT_BRANDING.accentColor)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  Reset default
                </button>
              ) : null}
            </InlineActions>
          </div>

          <div className="sv-accent-grid" role="radiogroup" aria-label="System accent color presets">
            {ACCENT_PRESETS.map((preset, index) => {
              const selected = matchedPreset?.id === preset.id;
              const swatch = resolved === "dark" ? preset.dark : preset.light;
              const checkInk = resolved === "dark" ? preset.inkDark : preset.inkLight;
              return (
                <button
                  key={preset.id}
                  ref={(node) => {
                    radioRefs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={index === focusablePresetIndex ? 0 : -1}
                  className={`sv-accent-option ${selected ? "is-active" : ""}`}
                  onClick={() => previewAccent(preset.light)}
                  onKeyDown={(event) => {
                    let nextIndex: number | null = null;
                    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                      nextIndex = (index + 1) % ACCENT_PRESETS.length;
                    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                      nextIndex = (index - 1 + ACCENT_PRESETS.length) % ACCENT_PRESETS.length;
                    } else if (event.key === "Home") {
                      nextIndex = 0;
                    } else if (event.key === "End") {
                      nextIndex = ACCENT_PRESETS.length - 1;
                    }
                    if (nextIndex === null) return;
                    event.preventDefault();
                    const nextPreset = ACCENT_PRESETS[nextIndex]!;
                    previewAccent(nextPreset.light);
                    radioRefs.current[nextIndex]?.focus();
                  }}
                >
                  <span className="sv-accent-swatch" style={{ background: swatch, color: checkInk }} aria-hidden="true">
                    {selected ? <Check size={12} strokeWidth={2.75} /> : null}
                  </span>
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>

          <Field
            htmlFor={`${id}-accent-hex`}
            label="Custom hex accent"
            description="Select a preset above or enter any 6-digit hex color. Click Save to apply system-wide."
            descriptionId={`${id}-accent-help`}
          >
            <ColorInput
              id={`${id}-accent-hex`}
              value={draft.accentColor}
              swatchValue={isHexColor(draft.accentColor) ? draft.accentColor : DEFAULT_BRANDING.accentColor}
              pickerAriaLabel="Accent color picker"
              ariaDescribedBy={`${id}-accent-help`}
              pattern="^#[0-9a-fA-F]{6}$"
              onChange={previewAccent}
            />
          </Field>
        </div>

        <ToggleRow
          id={`${id}-maint-flag`}
          title="Global maintenance notice flag"
          description="Marks the platform as under scheduled maintenance for status pages and clients."
          checked={draft.maintenanceMode}
          onChange={(checked) => setDraft({ ...draft, maintenanceMode: checked })}
        />

        <FieldGrid columns={2}>
          <Field htmlFor={`${id}-maint-title`} label="Maintenance page title" required>
            <TextInput
              id={`${id}-maint-title`}
              value={draft.maintenanceTitle}
              maxLength={120}
              required
              onChange={(e) => setDraft({ ...draft, maintenanceTitle: e.target.value })}
            />
          </Field>
          <Field htmlFor={`${id}-err-title`} label="Error page title" required>
            <TextInput
              id={`${id}-err-title`}
              value={draft.customErrorTitle}
              maxLength={120}
              required
              onChange={(e) => setDraft({ ...draft, customErrorTitle: e.target.value })}
            />
          </Field>
        </FieldGrid>

        <FieldGrid columns={2}>
          <Field htmlFor={`${id}-maint-msg`} label="Maintenance message" required>
            <TextArea
              id={`${id}-maint-msg`}
              rows={3}
              value={draft.maintenanceMessage}
              maxLength={1000}
              required
              onChange={(e) => setDraft({ ...draft, maintenanceMessage: e.target.value })}
            />
          </Field>
          <Field htmlFor={`${id}-err-msg`} label="Custom error message" required>
            <TextArea
              id={`${id}-err-msg`}
              rows={3}
              value={draft.customErrorMessage}
              maxLength={1000}
              required
              onChange={(e) => setDraft({ ...draft, customErrorMessage: e.target.value })}
            />
          </Field>
        </FieldGrid>

        {save.error ? (
          <div className="error-notice" role="alert" style={{ margin: 0 }}>
            {errorMessage(save.error)}
          </div>
        ) : null}

        <div className="sv-ui-form-footer">
          <div className="sv-ui-form-footer-links">
            <a
              href="/api/v1/platform/status-page?mode=maintenance"
              target="_blank"
              rel="noreferrer"
              className="sv-ui-text-link"
            >
              Preview maintenance page <ArrowUpRight size={13} aria-hidden="true" />
            </a>
            <a
              href="/api/v1/platform/status-page?mode=error"
              target="_blank"
              rel="noreferrer"
              className="sv-ui-text-link"
            >
              Preview error page <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
          <div className="sv-ui-form-footer-actions">
            {saved ? (
              <span role="status" className="sv-ui-description mono">
                Saved
              </span>
            ) : null}
            <button type="submit" className="button button-primary" disabled={save.isPending}>
              {save.isPending ? "Saving..." : t("common.save", "Save")}
            </button>
          </div>
        </div>
      </form>
    </SettingsSection>
  );
}
