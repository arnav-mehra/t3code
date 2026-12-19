import { useGT } from "gt-react";
import { ExternalLinkIcon, Maximize2Icon, Minimize2Icon, RotateCwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { ensureLocalApi } from "../localApi";
import { cn } from "../lib/utils";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Button } from "./ui/button";

const home = "https://chatgpt.com/dots";
const name = "ChatGPT Dot";

export function DotButton({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={open}
      onClick={toggle}
      className={cn(
        "mx-2 flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-sm text-sidebar-foreground hover:bg-sidebar-row-hover",
        open && "bg-sidebar-row-hover",
      )}
    >
      <span aria-hidden className="size-3 rounded-full bg-linear-to-br from-info to-primary" />
      {name}
    </button>
  );
}

export function DotPanel({ visible, close }: { visible: boolean; close: () => void }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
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
    {
      label: expanded ? gt`Collapse ${{ name }}` : gt`Expand ${{ name }}`,
      icon: expanded ? Minimize2Icon : Maximize2Icon,
      run: () => setExpanded(!expanded),
    },
    {
      label: gt`Close`,
      icon: XIcon,
      run: () => {
        setExpanded(false);
        close();
      },
    },
  ];
  return (
    <aside
      aria-label={name}
      className={cn(
        "h-dvh min-w-0 shrink-0 flex-col border-l bg-background",
        expanded
          ? "fixed inset-0 z-40"
          : "w-2/5 max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:w-full",
        visible ? "flex" : "hidden",
      )}
    >
      <header
        className={cn(
          "drag-region flex h-12 shrink-0 items-center gap-1 border-b px-2",
          expanded ? "ps-24" : "ps-3 max-lg:ps-24",
        )}
      >
        <span className="truncate text-sm font-medium">{name}</span>
        <span className="mx-2 min-w-0 flex-1 truncate text-xs text-muted-foreground">{origin}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setExpanded(true);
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
      </header>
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
    </aside>
  );
}
