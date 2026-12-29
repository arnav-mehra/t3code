# Maintenance, power, and diagnostics

Control how aggressively T3 Code runs background checks, keep your computer awake while agents work, inspect server health, and analyze local trace files.

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its thread.
- **Continue threads after restarts**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-threads-after-restarts)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).

## Agent processes and limits

In **Settings → Maintenance → Background activity**, macOS hosts have two independent cleanup options. Both are on by default.

- **Stop processes when closing chats** requests shutdown of verified agent commands when you settle, archive or delete a chat. This includes automatic settlement.
- **Stop idle development servers** requests shutdown of recognized servers after 30 idle minutes. T3 samples activity periodically and can miss short connections between samples.

Start a command with `T3_KEEP_ALIVE=1` to exempt it from these two checks. This does not keep its terminal or provider alive. T3 verifies cleanup after three seconds and flags surviving processes it can still see under **Diagnostics → Review leftovers**. It does not automatically force quit them.

Open **Session resources** next to the chat title to see CPU, memory and ports. Stopping a process requires maintenance access. The server checks the process identity and ownership again before sending an interrupt.

**Agent resource budgets** can refuse new turns when concurrent turn, CPU or memory limits are reached. Retry after usage drops. A delegated child can use its parent’s slot. Siblings still count. Resume and compaction skip admission checks. CPU and memory checks require macOS telemetry. Agent warnings alone never stop a process.

In **Settings → Threads**, **Automatic failover** defaults to asking. Choose whether to prefer another account with the same model or your configured fallback model for the next message. Sending may share chat history with the new provider. Automatic selection leaves your last manual pick intact. That pick takes precedence over the project default while available. **Subagent routing** lets you choose a different provider and model by role for delegated work.

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- Trace spans and CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- **OpenTelemetry export** (OTLP HTTP endpoints; see [Export diagnostics](./telemetry.md#export-diagnostics-to-your-own-opentelemetry-receiver))

On mobile, startup crashes from the last 7 days are recorded under **Settings → Diagnostics** for bug reports.

## Check one thread’s CPU and memory

Ask an agent in T3 Code to check its resource usage. The read-only `t3_resource_usage` tool samples the host and lists up to 25 processes belonging to the calling thread. Ask for a ten-second sample to see sustained load, or ask to sort by memory. The default is a one-second sample sorted by CPU.

For a process or thread, 100% CPU means one busy core. For the whole machine, 100% means all cores are busy. Memory is summed resident memory, so shared pages can count more than once. Peaks are the highest readings observed during the sample.

Shared agent runtimes and processes that leave the server’s process tree are excluded. Short-lived commands can finish between samples. A missing CPU reading means the tool couldn’t measure a change for that process.

## Inspect local trace files (`t3 trace`)

Summarize latency, rates, interrupts, and failures from the server's rotated trace files directly from the host terminal:

```sh
t3 trace summary                    # Top 25 busiest spans
t3 trace summary --since 30m        # Spans ended in the last 30 minutes
t3 trace summary --since 2h --limit 50
```

Pass `--base-dir <path>` (or set `T3CODE_HOME`) for a non-default data directory.
