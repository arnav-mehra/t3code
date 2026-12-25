import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, T } from "gt-react";
import { ActivityIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { ThreadServersPanel } from "./ThreadServersPanel";

interface Props {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}
export function ThreadResourceInspector(props: Props) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const allowed = useEnvironmentScope(props.environmentId, AuthDiagnosticsReadScope);
  if (!allowed) return null;
  return (
    <>
      <SharedTooltipTrigger
        label={gt`Session resources`}
        render={
          <Button
            className="shrink-0 [-webkit-app-region:no-drag]"
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Session resources`}
            onClick={() => setOpen(true)}
          />
        }
      >
        <ActivityIcon />
      </SharedTooltipTrigger>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              <T>Session resources</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>{open && <InspectorBody {...props} />}</DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function InspectorBody({ environmentId, threadId }: Props) {
  const gt = useGT();
  const { data, isPending, refresh } = useEnvironmentQuery(
    serverEnvironment.threadResources({ environmentId, input: { threadId } }),
  );
  const signal = useAtomCommand(serverEnvironment.signalProcess, { reportFailure: false });
  const maintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const [pending, setPending] = useState<number | null>(null);
  const stop = async (pid: number, startTimeMs: number) => {
    if (pending !== null) return;
    setPending(pid);
    try {
      if (
        !(await ensureLocalApi().dialogs.confirm(
          gt`Stop process ${{ pid }}? This may interrupt the current task.`,
          { variant: "destructive" },
        ))
      ) {
        setPending(null);
        return;
      }
      const result = await signal({
        environmentId,
        input: { threadId, pid, startTimeMs, signal: "SIGINT" },
      });
      if (result._tag === "Failure" || !result.value.signaled)
        toastManager.add({ type: "error", title: gt`Could not stop process` });
      refresh();
    } catch {
      toastManager.add({ type: "error", title: gt`Could not stop process` });
    }
    setPending(null);
  };
  return (
    <div className="space-y-3 text-sm tabular-nums">
      <div className="flex items-center justify-between">
        {data ? (
          <span>
            <T>CPU</T> {data.cpuPercent == null ? "…" : data.cpuPercent + "%"} · <T>Memory</T>{" "}
            {data.memoryMiB + " MiB"} · <T>Processes</T> {data.processCount}
          </span>
        ) : isPending ? (
          "…"
        ) : (
          gt`Unavailable`
        )}
        <Button variant="ghost" size="icon-sm" aria-label={gt`Refresh`} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {data?.processes?.length ? (
        <div className="divide-y divide-border rounded-lg border">
          {data.processes.map((p) => (
            <div
              key={p.pid + "-" + p.startTimeMs}
              className="flex items-center gap-3 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{p.name}</div>
                <span className="text-muted-foreground">PID {p.pid}</span>
              </div>
              <span>{p.cpuPercent == null ? "…" : p.cpuPercent + "%"}</span>
              <span>{p.memoryMiB} MiB</span>
              <Button
                variant="outline"
                size="xs"
                disabled={!maintain || !p.canStop || pending !== null}
                onClick={() => void stop(p.pid, p.startTimeMs)}
              >
                {pending === p.pid ? "…" : gt`Stop`}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {data && data.processCount > (data.processes?.length ?? 0) && (
        <p className="text-xs text-muted-foreground">
          {data.processes?.length ?? 0} / {data.processCount}
        </p>
      )}
      <ThreadServersPanel environmentId={environmentId} threadId={threadId} />
    </div>
  );
}
