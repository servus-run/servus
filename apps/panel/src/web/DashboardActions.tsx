import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MoreHorizontal } from "lucide-react";
import type { ComposeAction, ComposeWorkload } from "../shared/compose.js";
import type { Action, DomainConfig, Service } from "../shared/types.js";
import { api, errorMessage } from "./api.js";
import { applicationUrl } from "./application-url.js";
import { composePrimaryUrl } from "./compose-display.js";
import { FeatureModal } from "./feature-ui.js";
import { useI18n } from "./i18n.js";

type ServiceOperation = "start" | "stop" | "restart";
type ComposeOperation = "deploy" | "start" | "stop" | "restart";

const isPendingAction = (action: { status: string }) =>
  action.status === "queued" || action.status === "running";

function useActionMenuPopover() {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const enterOnOpen = useRef(false);
  const [open, setOpen] = useState(false);

  const popoverSupported = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
  const invokerSupported =
    typeof HTMLButtonElement !== "undefined" && "commandForElement" in HTMLButtonElement.prototype;
  const focusgroupSupported =
    typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;

  const items = () =>
    Array.from(menu.current?.querySelectorAll<HTMLElement>("a[href],button:not(:disabled)") ?? []);

  const position = () => {
    if (!menu.current || !trigger.current || (popoverSupported && CSS.supports("position-area: block-end"))) {
      return;
    }
    const button = trigger.current.getBoundingClientRect();
    const popup = menu.current.getBoundingClientRect();
    const gap = 6;
    const left = Math.max(8, Math.min(window.innerWidth - popup.width - 8, button.right - popup.width));
    const below = button.bottom + gap;
    const top =
      below + popup.height <= window.innerHeight - 8 ? below : Math.max(8, button.top - popup.height - gap);
    Object.assign(menu.current.style, { left: `${left}px`, top: `${top}px` });
  };

  const close = (restore = false) => {
    if (restore) trigger.current?.focus({ preventScroll: true });
    if (popoverSupported && menu.current?.matches(":popover-open")) menu.current.hidePopover();
    else if (!popoverSupported) setOpen(false);
  };

  useEffect(() => {
    const el = menu.current;
    if (!el || !popoverSupported) return;
    const toggle = (event: Event) => {
      const active = (event as ToggleEvent).newState === "open";
      setOpen(active);
      if (active) {
        requestAnimationFrame(() => {
          position();
          if (enterOnOpen.current) {
            enterOnOpen.current = false;
            items()[0]?.focus();
          }
        });
      }
    };
    el.addEventListener("toggle", toggle);
    return () => el.removeEventListener("toggle", toggle);
  }, [popoverSupported]);

  useEffect(() => {
    if (!open) return;
    if (!popoverSupported) {
      requestAnimationFrame(() => {
        position();
        if (enterOnOpen.current) {
          enterOnOpen.current = false;
          items()[0]?.focus();
        }
      });
    }
    const focus = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      ) {
        close();
      }
    };
    const pointer = (event: PointerEvent) => {
      if (
        !popoverSupported &&
        event.target instanceof Node &&
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      ) {
        close();
      }
    };
    const reposition = () => position();
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", pointer);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", pointer);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, popoverSupported]);

  const openFallback = () => {
    if (popoverSupported && menu.current) {
      if (menu.current.matches(":popover-open")) {
        menu.current.hidePopover();
      } else {
        try {
          menu.current.showPopover({ source: trigger.current ?? undefined });
        } catch {
          menu.current.showPopover();
        }
      }
    } else {
      setOpen((value) => !value);
    }
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (
      ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
      (!focusgroupSupported || event.key === "Home" || event.key === "End")
    ) {
      const values = items();
      const index = values.indexOf(document.activeElement as HTMLElement);
      if (!values.length) return;
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? values.length - 1
            : (index + (event.key === "ArrowUp" ? -1 : 1) + values.length) % values.length;
      event.preventDefault();
      values[next]?.focus();
    }
  };

  return {
    trigger,
    menu,
    open,
    popoverSupported,
    invokerSupported,
    enterOnOpen,
    close,
    openFallback,
    items,
    handleMenuKeyDown,
  };
}

/** A per-service action menu; the lightweight details fallback works without Popover. */
export function DashboardActions({
  service,
  canWrite,
  ingressPort,
}: {
  service: Service;
  canWrite: boolean;
  ingressPort: number;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [notice, setNotice] = useState("");
  const [watch, setWatch] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const popover = useActionMenuPopover();

  const menuId = `service-actions-${service.id}`;
  const triggerId = `service-actions-trigger-${service.id}`;
  const status = useQuery({
    queryKey: ["service-actions", service.id],
    queryFn: () => api<Action[]>(`/services/${service.id}/actions`),
    enabled: popover.open || watch,
    refetchInterval: (query) =>
      (watch || popover.open) && query.state.data?.some(isPendingAction) ? 1500 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
  const changes = useQuery({
    queryKey: ["configuration-changes", service.id, service.revision, service.deployedRevision],
    queryFn: () =>
      api<{
        status: "not_deployed" | "unavailable" | "available";
        deployedPrimaryDomain?: DomainConfig | null;
        deployedDomains?: DomainConfig[];
      }>(`/services/${service.id}/configuration-changes`),
    enabled:
      popover.open && service.deployedRevision !== null && service.revision !== service.deployedRevision,
    placeholderData: keepPreviousData,
  });
  const action = useMutation({
    mutationFn: (operation: ServiceOperation) =>
      api<Action>(`/services/${service.id}/${operation}`, {
        method: "POST",
        body: {},
        idempotent: true,
      }),
    onSuccess: (result, operation) => {
      client.setQueryData<Action[]>(["service-actions", service.id], (old) => [
        result,
        ...(old ?? []).filter((item) => item.id !== result.id),
      ]);
      setWatch(true);
      setNotice(`${operation[0]!.toUpperCase() + operation.slice(1)} queued.`);
      void client.invalidateQueries({ queryKey: ["services", service.projectId] });
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const busy =
    action.isPending ||
    status.isPending ||
    status.isFetching ||
    status.isError ||
    !!status.data?.some(isPendingAction) ||
    service.state === "deploying" ||
    service.state === "pending";
  const domains = service.domains ?? [{ hostname: service.hostname, port: service.port, primary: true }];
  const savedPrimary = domains.find((item) => item.primary) ?? domains[0] ?? null;
  const savedAlreadyDeployed = Boolean(
    savedPrimary &&
      changes.data?.status === "available" &&
      changes.data.deployedDomains?.some(
        (d) => d.hostname === savedPrimary.hostname && (d.pathPrefix ?? "/") === (savedPrimary.pathPrefix ?? "/"),
      ),
  );
  const primary =
    service.deployedRevision === null
      ? null
      : service.revision !== service.deployedRevision
        ? savedAlreadyDeployed
          ? savedPrimary
          : changes.data?.status === "available"
            ? changes.data.deployedPrimaryDomain
            : savedPrimary
        : savedPrimary;
  const appUrl = service.kind && service.kind !== "app" ? null : applicationUrl(primary, ingressPort);

  const activate = (operation: ServiceOperation) => {
    if (busy) return;
    setNotice("");
    action.mutate(operation);
    popover.close(true);
  };
  const buttonProps = popover.popoverSupported
    ? ({ commandfor: menuId, command: "toggle-popover" } as Record<string, string>)
    : {};
  // Some Chromium builds expose focusGroup and move focus, but do not expose
  // inferred menu roles in the accessibility tree. Keep explicit roles there.
  const groupProps = { focusgroup: "menu nomemory", role: "menu" } as Record<string, string>;
  const itemRole = { role: "menuitem" };

  return (
    <>
      <div className="dashboard-action-area">
        <button
          ref={popover.trigger}
          id={triggerId}
          className="dashboard-action-trigger"
          type="button"
          aria-label={`Actions for ${service.name}`}
          aria-haspopup="menu"
          aria-expanded={popover.open}
          {...buttonProps}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            popover.enterOnOpen.current = event.detail === 0;
            if (!popover.popoverSupported || !popover.invokerSupported) {
              event.preventDefault();
              popover.openFallback();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (popover.open) popover.items()[0]?.focus();
              else {
                popover.enterOnOpen.current = true;
                popover.trigger.current?.click();
              }
            }
          }}
        >
          <MoreHorizontal size={19} aria-hidden="true" />
        </button>
        <div
          ref={popover.menu}
          id={menuId}
          className="dashboard-action-popover"
          {...(popover.popoverSupported ? { popover: "auto" } : { hidden: !popover.open })}
        >
          <div {...groupProps} aria-labelledby={triggerId} onKeyDown={popover.handleMenuKeyDown}>
            {appUrl ? (
              <a {...itemRole} href={appUrl} target="_blank" rel="noreferrer" onClick={() => popover.close(true)}>
                {t("common.openApp", "Open app")}
              </a>
            ) : null}
            <Link
              {...itemRole}
              to="/services/$serviceId"
              params={{ serviceId: service.id }}
              search={{ tab: "logs" }}
              onClick={() => popover.close()}
            >
              {t("dashboard.logs", "Logs")}
            </Link>
            <Link
              {...itemRole}
              to="/services/$serviceId"
              params={{ serviceId: service.id }}
              search={{ tab: "deployments" }}
              onClick={() => popover.close()}
            >
              {t("dashboard.deployments", "Deployments")}
            </Link>
            {service.lastError ? (
              <Link
                {...itemRole}
                to="/services/$serviceId"
                params={{ serviceId: service.id }}
                search={{ tab: "deployments" }}
                onClick={() => popover.close()}
              >
                {t("dashboard.errorDetails", "Error details")}
              </Link>
            ) : null}
            {canWrite ? (
              <>
                <hr />
                {service.state === "stopped" ? (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy || service.deployedRevision === null}
                    onClick={() => activate("start")}
                  >
                    {t("dashboard.start", "Start")}
                  </button>
                ) : (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy || service.deployedRevision === null}
                    onClick={() => activate("restart")}
                  >
                    {t("dashboard.restart", "Restart")}
                  </button>
                )}
                {service.state === "running" ? (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      popover.close(false);
                      setConfirmStop(true);
                    }}
                  >
                    {t("dashboard.stop", "Stop")}
                  </button>
                ) : null}
              </>
            ) : null}
            {canWrite && status.isError ? (
              <p>
                {t("actions.activeOpsUnavailable", "Could not check active operations.")}{" "}
                <button type="button" onClick={() => void status.refetch()}>
                  {t("common.tryAgain", "Try again")}
                </button>
              </p>
            ) : null}
          </div>
        </div>
      </div>
      {confirmStop ? (
        <FeatureModal
          title={`Stop ${service.name}?`}
          description="Stopping this service will take it offline until you start it again."
          onClose={() => setConfirmStop(false)}
          dismissible={!action.isPending}
        >
          <div className="sv-confirm-actions">
            <button
              type="button"
              className="button"
              autoFocus
              disabled={action.isPending}
              onClick={() => setConfirmStop(false)}
            >
              {t("common.cancel", "Cancel")}
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={action.isPending}
              onClick={() => {
                setConfirmStop(false);
                activate("stop");
              }}
            >
              {t("actions.stopService", "Stop service")}
            </button>
          </div>
        </FeatureModal>
      ) : null}
      <p className="dashboard-action-notice" role="status">
        {notice}
      </p>
    </>
  );
}

/** Per-stack quick action menu for Compose cards on the Dashboard Overview. */
export function ComposeQuickActions({
  workload,
  canWrite,
  ingressPort,
}: {
  workload: ComposeWorkload;
  canWrite: boolean;
  ingressPort: number;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [notice, setNotice] = useState("");
  const [watch, setWatch] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const popover = useActionMenuPopover();

  const menuId = `compose-actions-${workload.id}`;
  const triggerId = `compose-actions-trigger-${workload.id}`;

  const status = useQuery({
    queryKey: ["compose-actions", workload.id],
    queryFn: ({ signal }) => api<ComposeAction[]>(`/compose/${workload.id}/actions`, { signal }),
    enabled: popover.open || watch,
    refetchInterval: (query) =>
      (watch || popover.open) && query.state.data?.some(isPendingAction) ? 1500 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });

  const action = useMutation({
    mutationFn: (operation: ComposeOperation) =>
      api<ComposeAction>(`/compose/${workload.id}/${operation}`, {
        method: "POST",
        idempotent: true,
      }),
    onSuccess: (result, operation) => {
      client.setQueryData<ComposeAction[]>(["compose-actions", workload.id], (old) => [
        result,
        ...(old ?? []).filter((item) => item.id !== result.id),
      ]);
      setWatch(true);
      setNotice(`${operation[0]!.toUpperCase() + operation.slice(1)} queued.`);
      void client.invalidateQueries({ queryKey: ["compose-project", workload.projectId] });
      void client.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (error) => setNotice(errorMessage(error)),
  });

  const busy =
    action.isPending ||
    status.isPending ||
    status.isFetching ||
    status.isError ||
    !!status.data?.some(isPendingAction) ||
    workload.state === "pending";
  const appUrl = composePrimaryUrl(workload, ingressPort);

  const activate = (operation: ComposeOperation) => {
    if (busy) return;
    setNotice("");
    action.mutate(operation);
    popover.close(true);
  };

  const buttonProps = popover.popoverSupported
    ? ({ commandfor: menuId, command: "toggle-popover" } as Record<string, string>)
    : {};
  const groupProps = { focusgroup: "menu nomemory", role: "menu" } as Record<string, string>;
  const itemRole = { role: "menuitem" };

  return (
    <>
      <div className="dashboard-action-area">
        <button
          ref={popover.trigger}
          id={triggerId}
          className="dashboard-action-trigger"
          type="button"
          aria-label={`Actions for ${workload.name}`}
          aria-haspopup="menu"
          aria-expanded={popover.open}
          {...buttonProps}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            popover.enterOnOpen.current = event.detail === 0;
            if (!popover.popoverSupported || !popover.invokerSupported) {
              event.preventDefault();
              popover.openFallback();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (popover.open) popover.items()[0]?.focus();
              else {
                popover.enterOnOpen.current = true;
                popover.trigger.current?.click();
              }
            }
          }}
        >
          <MoreHorizontal size={19} aria-hidden="true" />
        </button>
        <div
          ref={popover.menu}
          id={menuId}
          className="dashboard-action-popover"
          {...(popover.popoverSupported ? { popover: "auto" } : { hidden: !popover.open })}
        >
          <div {...groupProps} aria-labelledby={triggerId} onKeyDown={popover.handleMenuKeyDown}>
            {appUrl ? (
              <a {...itemRole} href={appUrl} target="_blank" rel="noreferrer" onClick={() => popover.close(true)}>
                {t("common.openApp", "Open app")}
              </a>
            ) : null}
            <Link
              {...itemRole}
              to="/projects/$projectId"
              params={{ projectId: workload.projectId }}
              search={{ tab: "compose", workload: workload.id }}
              onClick={() => popover.close()}
            >
              {t("actions.logsAndStack", "Logs & stack")}
            </Link>
            {canWrite ? (
              <>
                <hr />
                <button
                  {...itemRole}
                  type="button"
                  disabled={busy}
                  onClick={() => activate("deploy")}
                >
                  {t("dashboard.deploy", "Deploy")}
                </button>
                {workload.state === "stopped" ? (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy || workload.deployedRevision === null}
                    onClick={() => activate("start")}
                  >
                    {t("dashboard.start", "Start")}
                  </button>
                ) : (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy || workload.deployedRevision === null}
                    onClick={() => activate("restart")}
                  >
                    {t("dashboard.restart", "Restart")}
                  </button>
                )}
                {workload.state === "running" ? (
                  <button
                    {...itemRole}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      popover.close(false);
                      setConfirmStop(true);
                    }}
                  >
                    {t("dashboard.stop", "Stop")}
                  </button>
                ) : null}
              </>
            ) : null}
            {canWrite && status.isError ? (
              <p>
                {t("actions.activeOpsUnavailable", "Could not check active operations.")}{" "}
                <button type="button" onClick={() => void status.refetch()}>
                  {t("common.tryAgain", "Try again")}
                </button>
              </p>
            ) : null}
          </div>
        </div>
      </div>
      {confirmStop ? (
        <FeatureModal
          title={`Stop ${workload.name}?`}
          description="Stopping this Compose workload will stop all of its containers until you start it again."
          onClose={() => setConfirmStop(false)}
          dismissible={!action.isPending}
        >
          <div className="sv-confirm-actions">
            <button
              type="button"
              className="button"
              autoFocus
              disabled={action.isPending}
              onClick={() => setConfirmStop(false)}
            >
              {t("common.cancel", "Cancel")}
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={action.isPending}
              onClick={() => {
                setConfirmStop(false);
                activate("stop");
              }}
            >
              {t("actions.stopWorkload", "Stop workload")}
            </button>
          </div>
        </FeatureModal>
      ) : null}
      <p className="dashboard-action-notice" role="status">
        {notice}
      </p>
    </>
  );
}
