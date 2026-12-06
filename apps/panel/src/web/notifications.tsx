import { Toaster, toast } from "@yusufceng1z/ding-react";
import { useTheme } from "./theme.js";

toast.configure({ sound: true });

export function PanelNotifications() {
  const { resolved } = useTheme();
  return <Toaster position="top-right" theme={resolved} />;
}

export function notifyProjectCreated() {
  toast.success("Project created.");
}

export function notifyServiceQueued() {
  toast.success("Service created. Deployment queued.");
}
