import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import type { BuildConcurrencySettings as BuildConcurrencyData } from "../shared/workspace-extras.js";
import { api } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { Field, InlineActions, SettingsSection, StatusPill, TextInput } from "./ui/index.js";

export function BuildConcurrencySettings() {
  const id = useId();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["build-concurrency"],
    queryFn: () => api<BuildConcurrencyData>("/settings/build-concurrency"),
  });
  const [limitDraft, setLimitDraft] = useState("1");

  useEffect(() => {
    if (query.data) setLimitDraft(String(query.data.maxConcurrentBuilds));
  }, [query.data]);

  const save = useMutation({
    mutationFn: (maxConcurrentBuilds: number) =>
      api<BuildConcurrencyData>("/settings/build-concurrency", {
        method: "PUT",
        body: { maxConcurrentBuilds },
      }),
    onSuccess: (data) => {
      setLimitDraft(String(data.maxConcurrentBuilds));
      void client.invalidateQueries({ queryKey: ["build-concurrency"] });
    },
  });

  const parsedLimit = Math.min(8, Math.max(1, Number.parseInt(limitDraft, 10) || 1));

  return (
    <SettingsSection
      id="build-concurrency"
      headingId="build-concurrency-heading"
      title="Build concurrency"
      description="Limit how many deployments and source builds the worker executes simultaneously (1 to 8). Use 1 on small VPS instances to avoid CPU/RAM contention."
      icon={<Layers size={16} aria-hidden="true" />}
      actions={<StatusPill>Active jobs: {query.data?.activeJobs ?? 0}</StatusPill>}
    >
      <FeatureError error={query.error || save.error} />
      {query.isPending ? (
        <FeatureLoading label="Loading build concurrency" />
      ) : (
        <form
          className="sv-settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            setLimitDraft(String(parsedLimit));
            save.mutate(parsedLimit);
          }}
        >
          <Field
            htmlFor={`${id}-limit`}
            label="Maximum concurrent builds/deployments"
            description="Allowed range: 1 - 8 parallel worker slots."
            descriptionId={`${id}-limit-help`}
          >
            <div className="sv-concurrency-row">
              <TextInput
                id={`${id}-limit`}
                mono
                type="number"
                min={1}
                max={8}
                required
                aria-describedby={`${id}-limit-help`}
                disabled={save.isPending}
                value={limitDraft}
                onChange={(e) => {
                  setLimitDraft(e.target.value);
                  if (save.isSuccess || save.isError) save.reset();
                }}
                onBlur={() => setLimitDraft(String(parsedLimit))}
              />
              <InlineActions>
                <button type="submit" className="button button-primary" disabled={save.isPending}>
                  {save.isPending ? "Saving..." : save.isSuccess ? "Saved" : "Save concurrency limit"}
                </button>
              </InlineActions>
            </div>
          </Field>
        </form>
      )}
    </SettingsSection>
  );
}
