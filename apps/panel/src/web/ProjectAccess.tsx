import { useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, ShieldCheck, UserRound } from "lucide-react";
import type { Project, User } from "../shared/types.js";
import { api } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import { SideDrawer } from "./SideDrawer.js";
import { ConfirmDialog, EmptyState, Field, Select, SettingsSection } from "./ui/index.js";

type Member = { userId: string; email: string; role: "editor" | "viewer" };
type AccessUpdate = { projectId: string; id: string; role?: Member["role"] };

export function ProjectAccess() {
  const id = useId();
  const client = useQueryClient();
  const firstField = useRef<HTMLSelectElement>(null);
  const [projectChoice, setProjectChoice] = useState("");
  const [draft, setDraft] = useState<{ member?: Member; userId: string; role: Member["role"] } | null>(null);
  const [pendingRemove, setPendingRemove] = useState<Member | null>(null);

  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api<Project[]>("/projects") });
  const users = useQuery({ queryKey: ["users"], queryFn: () => api<{ users: User[] }>("/users") });
  const project = projects.data?.find((item) => item.id === projectChoice) ?? projects.data?.[0];
  const projectId = project?.id ?? "";

  const members = useQuery({
    queryKey: ["project-members", projectId],
    queryFn: () => api<{ members: Member[] }>(`/projects/${encodeURIComponent(projectId)}/members`),
    enabled: !!projectId,
  });

  const eligible =
    users.data?.users.filter(
      (user) => user.role === "member" && !members.data?.members.some((member) => member.userId === user.id),
    ) ?? [];

  const update = useMutation({
    mutationFn: ({ projectId: target, id: memberId, role }: AccessUpdate) =>
      api(
        `/projects/${encodeURIComponent(target)}/members/${encodeURIComponent(memberId)}`,
        role ? { method: "PUT", body: { role } } : { method: "DELETE" },
      ),
    onSuccess: (_result, variables) => {
      setDraft(null);
      setPendingRemove(null);
      void client.invalidateQueries({ queryKey: ["project-members", variables.projectId] });
    },
  });

  function close() {
    update.reset();
    setDraft(null);
  }

  const title = draft?.member ? "Edit project access" : "Grant project access";
  const loading = projects.isPending || users.isPending || (!!projectId && members.isPending);

  return (
    <SettingsSection
      id="project-access"
      headingId="project-access-heading"
      title="Project access"
      description="Manage which workspace members can use each project."
      icon={<ShieldCheck size={16} aria-hidden="true" />}
      actions={
        <button
          type="button"
          className="button button-primary"
          disabled={loading || !project || !eligible.length || !!members.error || update.isPending}
          onClick={() => {
            update.reset();
            setDraft({ userId: eligible[0]?.id ?? "", role: "viewer" });
          }}
        >
          <Plus size={16} aria-hidden="true" />
          Grant access
        </button>
      }
    >
      <div className="sv-settings-form">
        <FeatureError error={projects.error || users.error || members.error || (draft ? null : update.error)} />

        {project ? (
          <div className="settings-project-picker">
            <Field htmlFor={`${id}-project`} label="Project">
              <Select
                id={`${id}-project`}
                value={projectId}
                disabled={update.isPending}
                onChange={(event) => {
                  setProjectChoice(event.target.value);
                  update.reset();
                }}
                options={projects.data?.map((item) => ({ value: item.id, label: item.name })) ?? []}
              />
            </Field>
          </div>
        ) : null}

        {loading ? (
          <FeatureLoading label="Loading access settings" />
        ) : projects.error || members.error ? null : !project ? (
          <EmptyState
            icon={<UserRound size={20} />}
            title="No projects yet"
            description="Create a project to manage its access."
          />
        ) : members.data?.members.length ? (
          <ul className="settings-list" aria-label="Current members">
            {members.data.members.map((member) => (
              <li className="settings-list-item" key={member.userId}>
                <span className="settings-list-icon">
                  <UserRound size={16} aria-hidden="true" />
                </span>
                <div className="settings-list-copy">
                  <strong>{member.email}</strong>
                  <span className="capitalize">{member.role}</span>
                </div>
                <div className="settings-list-actions">
                  <button
                    type="button"
                    className="button button-small"
                    disabled={update.isPending}
                    aria-label={`Edit access for ${member.email}`}
                    onClick={() => {
                      update.reset();
                      setDraft({ member, userId: member.userId, role: member.role });
                    }}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="button button-small button-danger"
                    disabled={update.isPending}
                    aria-label={`Remove ${member.email} from this project`}
                    onClick={() => {
                      update.reset();
                      setPendingRemove(member);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={<UserRound size={20} />}
            title="No members assigned"
            description={
              eligible.length
                ? "Grant access to a workspace member for this project."
                : "There are no workspace members available to add. Instance administrators already have access."
            }
          />
        )}
      </div>

      {draft && project ? (
        <SideDrawer
          size="sm"
          icon={<UserRound size={17} />}
          title={title}
          description={`Manage member permissions for ${project.name}.`}
          dismissible={!update.isPending}
          onClose={close}
        >
          <form
            className="sv-side-drawer-form"
            aria-label={title}
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.userId && !update.isPending) {
                update.mutate({ projectId, id: draft.userId, role: draft.role });
              }
            }}
          >
            <div className="sv-side-drawer-body">
              <fieldset className="settings-form-fields" disabled={update.isPending}>
                {draft.member ? (
                  <p className="settings-form-note">{draft.member.email}</p>
                ) : (
                  <Field htmlFor={`${id}-member`} label="Member" required>
                    <Select
                      ref={firstField}
                      id={`${id}-member`}
                      autoFocus
                      required
                      value={draft.userId}
                      onChange={(event) => setDraft({ ...draft, userId: event.target.value })}
                      options={eligible.map((user) => ({ value: user.id, label: user.email }))}
                    />
                  </Field>
                )}
                <Field htmlFor={`${id}-role`} label="Role">
                  <Select
                    ref={draft.member ? firstField : undefined}
                    id={`${id}-role`}
                    autoFocus={Boolean(draft.member)}
                    value={draft.role}
                    onChange={(event) =>
                      setDraft({ ...draft, role: event.target.value === "editor" ? "editor" : "viewer" })
                    }
                    options={[
                      { value: "viewer", label: "Viewer" },
                      { value: "editor", label: "Editor" },
                    ]}
                  />
                </Field>
              </fieldset>
              <FeatureError error={update.error} />
            </div>
            <div className="sv-side-drawer-footer">
              <div className="sv-side-drawer-footer-actions">
                <button className="button" type="button" disabled={update.isPending} onClick={close}>
                  Cancel
                </button>
                <button className="button button-primary" type="submit" disabled={!draft.userId || update.isPending}>
                  {update.isPending ? "Saving access..." : "Save access"}
                </button>
              </div>
            </div>
          </form>
        </SideDrawer>
      ) : null}

      <ConfirmDialog
        open={Boolean(pendingRemove)}
        title="Remove project member"
        description={
          pendingRemove
            ? `Revoke ${pendingRemove.email}'s access to ${project?.name ?? "this project"}?`
            : ""
        }
        confirmLabel="Remove member"
        variant="danger"
        busy={update.isPending}
        onConfirm={() => {
          if (pendingRemove && projectId) {
            update.mutate({ projectId, id: pendingRemove.userId });
          }
        }}
        onClose={() => setPendingRemove(null)}
      />
    </SettingsSection>
  );
}
