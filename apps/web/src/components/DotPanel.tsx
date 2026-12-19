import { useGT } from "gt-react";
import { ExternalLinkIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { ensureLocalApi } from "../localApi";
import { cn } from "../lib/utils";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { SidebarInset, SidebarMenuButton, useSidebar } from "./ui/sidebar";
import { Button } from "./ui/button";

const home = "https://chatgpt.com/dots";
const name = "ChatGPT Dot";

export function DotButton({ open, toggle }: { open: boolean; toggle: () => void }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuButton
      isActive={open}
      type="button"
      aria-pressed={open}
      onClick={() => {
        setOpenMobile(false);
        toggle();
      }}
      className="mt-1"
    >
      <span aria-hidden className="size-3 rounded-full bg-linear-to-br from-info to-primary" />
      {name}
    </SidebarMenuButton>
  );
}

export function DotPanel({ visible, close }: { visible: boolean; close: () => void }) {
  const gt = useGT();
  const [source, setSource] = useState(home);
  const [generation, setGeneration] = useState(0);
  const [origin, setOrigin] = useState(new URL(home).origin);
  const [failed, setFailed] = useState(false);
  const load = (url: string) => {
    setSource(url);
    setOrigin(new URL(home).origin);
    setFailed(false);
    setGeneration((value) => value + 1);
  };
  const reload = () => load(home);
  const external = () => void ensureLocalApi().shell.openExternal(home);
  const actions = [
    { label: gt`Reload`, icon: RotateCwIcon, run: reload },
    { label: gt`Open in browser`, icon: ExternalLinkIcon, run: external },
    { label: gt`Close`, icon: XIcon, run: close },
  ];
  return (
    <SidebarInset aria-label={name} className={cn("h-dvh overflow-hidden", !visible && "hidden!")}>
      <WorkspacePageHeader electron className="gap-1 border-b">
        <span className="truncate text-sm font-medium">{name}</span>
        <span className="mx-2 min-w-0 flex-1 truncate text-xs text-muted-foreground">{origin}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            load("https://chatgpt.com/auth/login?next=%2Fdots");
          }}
        >{gt`Sign in`}</Button>
        {actions.map(({ label, icon: Icon, run }) => (
          <SharedTooltipTrigger
            key={label}
            label={label}
            render={
              <Button
                aria-label={label}
                variant="ghost"
                size="icon-sm"

                onClick={run}
              >
                <Icon className="size-4" />
              </Button>
            }
          />
        ))}
      </WorkspacePageHeader>
      {failed ? (
        <div className="flex flex-1 items-center justify-center gap-2">
          <Button onClick={reload}>{gt`Retry`}</Button>
          <Button variant="outline" onClick={external}>{gt`Open in browser`}</Button>
        </div>
      ) : (
        <webview
          key={generation}
          className="flex min-h-0 flex-1"
          partition="persist:t3code-chatgpt-dot"
          src={source}
          {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
          ref={(node: HTMLElement | null) => {
            if (!node) return;
            const navigated = (event: Event) => {
              if ("url" in event && typeof event.url === "string")
                setOrigin(URL.parse(event.url)?.origin ?? "");
            };
            const fail = (event: Event) => {
              if ("isMainFrame" in event && !event.isMainFrame) return;
              if ("errorCode" in event && event.errorCode === -3) return;
              setFailed(true);
            };
            node.addEventListener("did-navigate", navigated);
            node.addEventListener("did-fail-load", fail);
            node.addEventListener("render-process-gone", fail);
            return () => {
              node.removeEventListener("did-navigate", navigated);
              node.removeEventListener("did-fail-load", fail);
              node.removeEventListener("render-process-gone", fail);
            };
          }}
        />
      )}
    </SidebarInset>
  );
}
