import { afterEach, describe, expect, it, vi } from "vitest"
import { createAgentTaskSessionManager } from "./agentSession"
import type {
  AgentTaskEventObserver,
  AgentTaskEventSource,
  AgentTaskSessionManagerOptions,
} from "./agentSession"
import type { AgentTasksModule } from "./modules/agentTasks"
import type {
  AgentMessage,
  AgentMessageListOptions,
  AgentTask,
  AgentTaskEvent,
  Page,
} from "./types"

// Reported by the Crew app team on 0.3.9: older history cut inside a turn, a failed session that
// cannot be reopened, and sends that wait in silence while the network is down.

const TASK: AgentTask = {
  id: "task-1",
  appId: "app-1",
  agentId: null,
  userId: "user-1",
  title: "Task",
  agentType: "CLAUDE",
  reasoningEffort: null,
  scope: null,
  archived: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}

function row(id: string, sender: "USER" | "AGENT", type = "TEXT", extra = {}): AgentMessage {
  return { id, sender, type, content: id, createdAt: "2026-01-01T00:00:00Z", ...extra }
}

// The Copilot's `GET /tasks/{id}/messages` as Spring pages it: newest first, `size` 50 by default,
// `before` keeps only the rows recorded before that one.
function copilotMessages(rows: AgentMessage[]) {
  return vi.fn(async (_id: string, options: AgentMessageListOptions = {}) => {
    const size = options.size ?? 50
    const end =
      options.before === undefined ? rows.length : rows.findIndex((r) => r.id === options.before)
    const matching = rows.slice(0, end).reverse()
    const content = matching.slice(0, size)
    return {
      content,
      page: {
        size,
        totalElements: matching.length,
        totalPages: Math.ceil(matching.length / size),
        number: 0,
      },
    } satisfies Page<AgentMessage>
  })
}

function createTasks(overrides: Partial<AgentTasksModule> = {}) {
  return {
    list: vi.fn(async () => ({
      content: [],
      page: { size: 0, totalElements: 0, totalPages: 0, number: 0 },
    })),
    get: vi.fn(async () => TASK),
    create: vi.fn(async () => TASK),
    rename: vi.fn(async () => TASK),
    archive: vi.fn(async () => undefined),
    sendInput: vi.fn<AgentTasksModule["sendInput"]>(async () => undefined),
    listMessages: copilotMessages([]),
    ...overrides,
  } as AgentTasksModule & {
    get: ReturnType<typeof vi.fn<AgentTasksModule["get"]>>
    sendInput: ReturnType<typeof vi.fn<AgentTasksModule["sendInput"]>>
    listMessages: ReturnType<typeof vi.fn<AgentTasksModule["listMessages"]>>
  }
}

// The concrete SDK's stream. `offline` holds every open until the network is back, as a fetch on
// a network that dropped without the OS noticing does.
class FakeEventSource implements AgentTaskEventSource {
  readonly observers: AgentTaskEventObserver[] = []
  closed = 0
  private offline: Promise<void> | null = null
  private online: () => void = () => undefined

  goOffline(): void {
    this.offline = new Promise((resolve) => {
      this.online = resolve
    })
  }

  goOnline(): void {
    this.offline = null
    this.online()
  }

  readonly cursors: unknown[] = []

  async open(
    _taskId: string,
    observer: AgentTaskEventObserver,
    _signal?: AbortSignal,
    _transport?: unknown,
    historyCursor?: unknown,
  ) {
    const offline = this.offline
    if (offline) await offline
    this.observers.push(observer)
    this.cursors.push(historyCursor)
    let open = true
    return {
      close: () => {
        if (open) this.closed += 1
        open = false
      },
    }
  }

  emit(value: AgentTaskEvent): void {
    this.observers[this.observers.length - 1]?.onEvent(value)
  }

  disconnect(error?: unknown): void {
    this.observers[this.observers.length - 1]?.onDisconnect(error)
  }
}

function manager(
  tasks: AgentTasksModule,
  source: AgentTaskEventSource,
  extra: Partial<AgentTaskSessionManagerOptions> = {},
) {
  return createAgentTaskSessionManager({ tasks, eventSource: source, ...extra })
}

afterEach(() => {
  vi.useRealTimers()
})

describe("Crew 1: older history by whole turn", () => {
  // A turn as the Copilot records it with kinds=all: the question, then one row per piece
  // (reasoning, text before a tool, the tool) and the closing text with the turn's usage.
  function turn(name: string, pieces: number): AgentMessage[] {
    const kinds = ["REASONING", "TEXT", "TOOL_USE"]
    return [
      row(`${name}-q`, "USER"),
      ...Array.from({ length: pieces }, (_, index) =>
        row(`${name}-${index}`, "AGENT", kinds[index % kinds.length]),
      ),
      row(`${name}-end`, "AGENT", "TEXT", { usage: { inputTokens: 1, outputTokens: 1 } }),
    ]
  }
  const ids = (items: readonly { id: string }[]) => items.map((item) => item.id)

  it("reads an older page back to the start of the turn it cut", async () => {
    // The newest turn fills the first page of 50 exactly; the one before has 62 rows.
    const rows = [...turn("t1", 0), ...turn("t2", 60), ...turn("t3", 48)]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    expect(ids(session.history)[0]).toBe("t3-q")
    expect(session.hasOlder).toBe(true)

    // The 50 rows before t3-q are the last 50 of t2: its question and first 11 rows are left out.
    const older = await session.loadOlder()

    expect(ids(older)).toEqual(ids(turn("t2", 60)))
    expect(ids(session.history)[0]).toBe("t2-q")
    expect(session.hasOlder).toBe(true)
  })

  it("takes the page size of loadOlder and still ends at the start of a turn", async () => {
    const rows = [...turn("t1", 3), ...turn("t2", 48)]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    expect(ids(session.history)[0]).toBe("t2-q")

    const older = await session.loadOlder({ limit: 2 })

    expect(tasks.listMessages).toHaveBeenCalledWith(
      "task-1",
      expect.objectContaining({ before: "t2-q", size: 2 }),
    )
    expect(ids(older)).toEqual(ids(turn("t1", 3)))
    expect(session.hasOlder).toBe(false)
  })

  it("stops reading back when the Copilot ignores before", async () => {
    // A Copilot before mitra-copilot#549 answers the newest rows to every page asked.
    const rows = [...turn("t1", 0), ...turn("t2", 60)]
    const newest = copilotMessages(rows)
    const tasks = createTasks({ listMessages: vi.fn((id: string) => newest(id, {})) })
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    await session.loadOlder()

    // The open and the loadOlder each read one page and stop at the first read back.
    expect(tasks.listMessages).toHaveBeenCalledTimes(4)
  })

  it("stops reading back after 10 reads when the turn's start is further away", async () => {
    // 40 rows of a turn whose question is not recorded: 20 pages of 2 before the newest turn.
    const headless = Array.from({ length: 40 }, (_, index) => row(`h-${index}`, "AGENT"))
    const rows = [...headless, ...turn("t2", 48)]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const readsBefore = tasks.listMessages.mock.calls.length

    const older = await session.loadOlder({ limit: 2 })

    // The page itself plus at most 10 reads back to the turn's start.
    expect(tasks.listMessages.mock.calls.length - readsBefore).toBe(11)
    expect(ids(older)).toEqual(ids(headless.slice(-22)))
    expect(session.hasOlder).toBe(true)
  })
})

describe("Crew 2: reopening a failed session", () => {
  it("opens a working session in place of one that failed to open", async () => {
    const tasks = createTasks()
    tasks.get.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    const source = new FakeEventSource()
    const sessions = manager(tasks, source)
    const failed = sessions.session({ taskId: "task-1" })
    await vi.waitFor(() => expect(failed.status).toBe("error"))
    const oldListener = vi.fn()
    failed.on("statusChange", oldListener)

    // "Try again" on the Crew screen remounts the engine and asks for the session again.
    const reopened = sessions.session({ taskId: "task-1", reopen: true })

    expect(reopened).not.toBe(failed)
    expect(failed.status).toBe("closed")
    await vi.waitFor(() => expect(reopened.status).toBe("idle"))
    reopened.send("hello")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(oldListener).toHaveBeenCalledTimes(1)
    expect(oldListener).toHaveBeenCalledWith({ status: "closed" })
    // The same session comes back while it works; `reopen` replaces only a failed one.
    expect(sessions.session({ taskId: "task-1", reopen: true })).toBe(reopened)
  })

  it("keeps the stream it opens to send from a session whose live channel failed", async () => {
    const tasks = createTasks()
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const first = session.sendAndWait("first")
    const rejection = expect(first).rejects.toThrow("box is gone")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    vi.spyOn(source, "open").mockRejectedValueOnce(new Error("box is gone"))
    source.disconnect(new Error("network"))
    await rejection
    expect(session.status).toBe("error")
    const closedBefore = source.closed

    const second = session.sendAndWait("second")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    source.emit({ type: "stepFinish", payload: { reason: "endTurn" }, timestamp: 1 })

    expect(source.closed).toBe(closedBefore)
    await expect(second).resolves.toMatchObject({ reason: "endTurn" })
  })
})

describe("Crew 5: a send after the channel dropped with the chat idle", () => {
  it("leaves the channel closed, then reads what ran meanwhile before sending", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const loaded = vi.fn()
    session.on("historyLoaded", loaded)

    // The box retires the idle channel, and a turn runs without this screen (another tab).
    source.disconnect(new Error("idle retire"))
    rows.push(row("u2", "USER"), row("a2", "AGENT"))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(source.observers).toHaveLength(1)

    session.send("next")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())

    expect(source.observers).toHaveLength(2)
    expect(session.history.map((item) => item.id)).toEqual(["u1", "a1", "u2", "a2"])
    expect(loaded).toHaveBeenCalledOnce()
  })

  it("follows the turn the box still runs and sends the message into it", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const turnStarts = vi.fn()
    session.on("turnStart", turnStarts)
    source.disconnect(new Error("idle retire"))
    // Another tab started a turn; the box replays it when the channel opens.
    rows.push(row("u2", "USER"))
    const open = source.open.bind(source)
    vi.spyOn(source, "open").mockImplementationOnce(async (...args) => {
      const connection = await open(...args)
      args[1].onEvent({
        type: "stepStart",
        payload: { lifecycle: { turnId: "turn-2" } },
        timestamp: 1,
      })
      return connection
    })

    session.send("next")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())

    expect(session.status).toBe("streaming")
    expect(turnStarts).toHaveBeenCalledOnce()
    expect(session.history.map((item) => item.id)).toEqual(["u1", "a1", "u2"])
    expect(tasks.sendInput.mock.calls[0]?.[1]).toMatchObject({ type: "message", content: "next" })
  })

  it("reports a failed reread and still sends", async () => {
    const tasks = createTasks({ listMessages: copilotMessages([row("u1", "USER")]) })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const errors = vi.fn()
    session.on("error", errors)
    source.disconnect(new Error("idle retire"))
    tasks.listMessages.mockRejectedValueOnce(new TypeError("Failed to fetch"))

    session.send("next")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())

    expect(source.observers).toHaveLength(2)
    expect(errors).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining("Failed to reread") }),
    )
  })

  it("asks the reopened channel for the replay from where the reread history ends", async () => {
    const rows = [
      row("u1", "USER", "TEXT", { sequence: 1 }),
      row("a1", "AGENT", "TEXT", { sequence: 2 }),
    ]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    source.disconnect(new Error("idle retire"))
    rows.push(
      row("u2", "USER", "TEXT", { sequence: 3 }),
      row("a2", "AGENT", "TEXT", { sequence: 7 }),
    )

    session.send("next")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())

    expect(source.cursors).toEqual([{ sequence: 2 }, { sequence: 7 }])
  })

  it("rereads once for messages sent together", async () => {
    const tasks = createTasks({ listMessages: copilotMessages([row("u1", "USER")]) })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    source.disconnect(new Error("idle retire"))
    const readsBefore = tasks.listMessages.mock.calls.length

    session.send("one")
    session.send("two")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))

    // The reread, and the turn's own baseline read.
    expect(tasks.listMessages.mock.calls.length - readsBefore).toBe(2)
    expect(source.observers).toHaveLength(2)
  })
})

describe("Crew 5: a drop while a turn runs", () => {
  // The box keeps every frame in its log and replays, on an open that asks for it, the frames
  // after the cursor; an open that asks for nothing goes on from now, as a box does. With
  // `replays` false the open is the Copilot's stream a declined box falls back to: no replay, and
  // no `stateSent` closing the box's state.
  function box(source: FakeEventSource, replays = true) {
    const log: AgentTaskEvent[] = []
    let connected = true
    // Taken out of T3's queue with no line in the log, as the box's state after a reopen shows.
    const unlogged = new Set<string>()
    let afterState: (() => void) | undefined
    const stillQueued = () => {
      const queued = new Map<string, AgentTaskEvent>()
      for (const frame of log) {
        const payload = frame.payload as Record<string, unknown>
        const lifecycle = payload.lifecycle as Record<string, unknown> | undefined
        const id = payload.clientMessageId ?? lifecycle?.clientMessageId
        if (typeof id !== "string") continue
        const inQueue =
          frame.type === "messageQueued" &&
          typeof payload.position === "number" &&
          payload.cancelled !== true
        if (inQueue) queued.set(id, frame)
        else if (["messageQueued", "stepStart", "steer"].includes(frame.type)) queued.delete(id)
      }
      for (const id of unlogged) queued.delete(id)
      return [...queued.values()]
    }
    const open = source.open.bind(source)
    vi.spyOn(source, "open").mockImplementation(async (...args) => {
      const connection = await open(...args)
      connected = true
      const cursor = replays ? (args[4] as { sequence: number } | undefined) : undefined
      if (cursor) {
        for (const frame of log) {
          if ((frame.sequence ?? 0) > cursor.sequence) args[1].onEvent(frame)
        }
      }
      if (!replays) return connection
      // After the replay the box sends its queue again, each line as it last said it.
      for (const frame of stillQueued()) args[1].onEvent(frame)
      args[1].onEvent({ type: "stateSent", payload: {}, timestamp: 1 })
      afterState?.()
      afterState = undefined
      return { ...connection, replays: cursor !== undefined }
    })
    return {
      leaveQueueUnlogged(id: string): void {
        unlogged.add(id)
      },
      // Frames the box sends past its state before the reopen resolves.
      onNextState(write: () => void): void {
        afterState = write
      },
      write(type: string, payload: Record<string, unknown>): void {
        const frame = { type, payload, timestamp: 1, sequence: log.length + 1 }
        log.push(frame)
        if (connected) source.emit(frame)
      },
      drop(error: Error): void {
        connected = false
        source.disconnect(error)
      },
    }
  }
  const turn = { lifecycle: { turnId: "turn-1" } }
  const queuedLine = (id: string, position: number) => ({
    position,
    text: id,
    clientMessageId: id,
    lifecycle: { turnId: `turn-${id}`, clientMessageId: id },
  })
  const closingRow = (text: string) =>
    row("a2", "AGENT", "TEXT", { content: text, usage: { inputTokens: 1, outputTokens: 1 } })

  it("reopens with the replay from the newest frame heard: no delta lost or repeated", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const deltas: string[] = []
    session.on("delta", ({ delta }) => deltas.push(delta))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello ", ...turn })
    live.drop(new Error("close 4409"))
    // Written while the channel is down: only the replay brings it.
    live.write("textDelta", { text: "brave ", ...turn })
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    live.write("textDelta", { text: "world", ...turn })
    rows.push(row("u2", "USER"), closingRow("Hello brave world"))
    live.write("stepFinish", { reason: "stop", ...turn })

    await expect(result).resolves.toMatchObject({ content: "Hello brave world", reason: "stop" })
    expect(source.cursors.at(-1)).toEqual({ sequence: 2 })
    expect(deltas).toEqual(["Hello ", "brave ", "world"])
  })

  it("reads the history once, not every second, once the channel is back with the replay", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    session.send("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello", ...turn })
    // The turn's baseline read lands right after the send.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const readsBeforeDrop = tasks.listMessages.mock.calls.length
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 2_500))

    expect(tasks.listMessages.mock.calls.length - readsBeforeDrop).toBe(1)
    expect(session.status).toBe("streaming")
    await session.close()
  })

  it("ends a turn stopped while the reconnect waits with the replayed interrupted terminal", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const errors = vi.fn()
    session.on("error", errors)

    const result = session.sendAndWait("long task")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Running", ...turn })
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    // The reopened channel is the session's once its open settles.
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A second drop in a row waits 1 s before reopening; the stop goes out meanwhile.
    live.drop(new Error("close 4409"))
    await session.cancel()
    expect(session.status).toBe("cancelled")
    // A stopped turn writes no closing row: only the terminal ends it.
    rows.push(row("u2", "USER"))
    live.write("stepFinish", {
      reason: "interrupted",
      lifecycle: { turnId: "turn-1", terminal: true, interruptTerminal: true },
    })

    await expect(result).resolves.toMatchObject({ content: "Running", reason: "interrupted" })
    expect(source.observers).toHaveLength(3)
    expect(errors).not.toHaveBeenCalled()
  })

  it("fails a queue command at once while the reconnect waits on a chat with no box", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const errors: string[] = []
    session.on("error", ({ error }) => errors.push(error))

    session.send("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The second drop in a row waits 1 s; the command does not wait for it.
    live.drop(new Error("close 4409"))
    session.steerQueueItem("q-1")
    await vi.waitFor(() =>
      expect(errors).toEqual([
        "Failed to steer the queued Agent message: The Agent queued-message.promote-to-steer was not sent: the box channel is not connected right now.",
      ]),
    )

    expect(source.observers).toHaveLength(2)
    expect(session.status).toBe("streaming")
    await session.close()
  })

  it("asks for the replay when a message sent while the reconnect waits reopens the channel", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    session.send("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello", ...turn })
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The second drop in a row waits 1 s; the message goes out before that.
    live.drop(new Error("close 4409"))
    session.send("more")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))

    expect(source.cursors.at(-1)).toEqual({ sequence: 2 })
    await session.close()
  })

  it("ends as interrupted a turn whose box is gone when the channel comes back", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("long task")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Running", ...turn })
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    // A new box behind the chat: its log is short of every frame heard.
    source.emit({ type: "hello", payload: { threadId: "thread-2", lastSequence: 0 }, timestamp: 1 })

    await expect(result).resolves.toMatchObject({ content: "Running", reason: "interrupted" })
    expect(session.status).toBe("idle")
  })

  it("keeps a stop waiting while the channel is down past the safety timeout, and ends it with the replayed terminal", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    vi.useFakeTimers()
    const errors = vi.fn()
    session.on("error", errors)

    const result = session.sendAndWait("long task")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Running", ...turn })
    // The network stays down longer than the stop's 10 s safety timeout.
    source.goOffline()
    live.drop(new Error("network"))
    await session.cancel()
    rows.push(row("u2", "USER"))
    live.write("stepFinish", {
      reason: "interrupted",
      lifecycle: { turnId: "turn-1", terminal: true, interruptTerminal: true },
    })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(session.status).toBe("cancelled")

    source.goOnline()
    await expect(result).resolves.toMatchObject({ content: "Running", reason: "interrupted" })
    expect(errors).not.toHaveBeenCalled()
  })

  it("ends the running turn, not a queued message's, when the box is gone", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("long task")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Running", ...turn })
    // Another client queued a message: its frame names the turn it will get.
    live.write("messageQueued", {
      text: "next",
      position: 1,
      lifecycle: { turnId: "turn-2", clientMessageId: "queued-1" },
    })
    expect(session.queue.map((item) => item.id)).toEqual(["queued-1"])
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    source.emit({ type: "hello", payload: { threadId: "thread-2", lastSequence: 0 }, timestamp: 1 })

    await expect(result).resolves.toMatchObject({ content: "Running", reason: "interrupted" })
    expect(session.queue.map((item) => item.id)).toEqual(["queued-1"])
  })

  it("ends a turn followed through the replay with what was heard, past a late row of the turn before", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello ", ...turn })
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The closing row of the turn before lands only now, and this turn's row not yet (dev,
    // 2026-12-01: the turn ended with the text of the one before).
    rows.push(row("late", "AGENT", "TEXT", { usage: { inputTokens: 1, outputTokens: 1 } }))
    live.write("textDelta", { text: "world", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })

    await expect(result).resolves.toMatchObject({ content: "Hello world", reason: "stop" })
  })

  it("ends from the history a turn that ended during the drop when the reopen has no replay", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source, false)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hel", ...turn })
    live.drop(new Error("close 4409"))
    // The turn ends while the channel is down, and the reopen takes no cursor.
    live.write("textDelta", { text: "lo", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })
    rows.push(row("u2", "USER"), closingRow("Hello"))

    await expect(result).resolves.toMatchObject({ content: "Hello" })
    expect(session.status).toBe("idle")
  })

  it("ends with what was heard a turn whose replay ends it before the reopen resolves", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello ", ...turn })
    // The rest and the end come in the replay, read before the open resolves (HTTP), and the
    // history has only a late row of the turn before.
    source.goOffline()
    live.drop(new Error("network"))
    live.write("textDelta", { text: "world", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })
    rows.push(row("late", "AGENT", "TEXT", { usage: { inputTokens: 1, outputTokens: 1 } }))
    source.goOnline()

    await expect(result).resolves.toMatchObject({ content: "Hello world", reason: "stop" })
  })

  it("keeps apart two turns a replay brings together before the reopen resolves", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const turnEnds: string[] = []
    session.on("turnEnd", ({ content }) => turnEnds.push(content))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello ", ...turn })
    source.goOffline()
    live.drop(new Error("network"))
    // In one replay: the end of this turn and the start of the next one, another client's.
    const next = { lifecycle: { turnId: "turn-2" } }
    live.write("textDelta", { text: "world", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })
    live.write("stepStart", next)
    live.write("textDelta", { text: "Next", ...next })
    source.goOnline()

    await expect(result).resolves.toMatchObject({ content: "Hello world", reason: "stop" })
    await vi.waitFor(() => expect(session.content).toBe("Next"))
    expect(session.status).toBe("streaming")
    expect(turnEnds).toEqual(["Hello world"])
  })

  it("reconnects again when the reopened stream ends before its open resolves", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Hello ", ...turn })
    // The next open replays and its stream ends before the open resolves, as HTTP can.
    const open = source.open.bind(source)
    vi.spyOn(source, "open").mockImplementationOnce(async (...args) => {
      const connection = await open(...args)
      args[1].onDisconnect(new Error("stream ended"))
      return connection
    })
    live.drop(new Error("close 4409"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(3), { timeout: 3_000 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    live.write("textDelta", { text: "world", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })

    await expect(result).resolves.toMatchObject({ content: "Hello world", reason: "stop" })
  })

  it("reconnects for the next turn when the stream drops while the replay ends one and starts another", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const turnEnds: string[] = []
    session.on("turnEnd", ({ content }) => turnEnds.push(content))

    const result = session.sendAndWait("long task")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("textDelta", { text: "Running", ...turn })
    const open = source.open.bind(source)
    vi.spyOn(source, "open").mockImplementationOnce(async (...args) => {
      const connection = await open(...args)
      args[1].onDisconnect(new Error("stream ended"))
      return connection
    })
    source.goOffline()
    live.drop(new Error("network"))
    // The replay stops this turn and starts the next, and the stream drops before the open
    // resolves.
    const next = { lifecycle: { turnId: "turn-2" } }
    live.write("stepFinish", {
      reason: "interrupted",
      lifecycle: { turnId: "turn-1", terminal: true, interruptTerminal: true },
    })
    live.write("stepStart", next)
    live.write("textDelta", { text: "Next ", ...next })
    source.goOnline()

    await expect(result).resolves.toMatchObject({ content: "Running", reason: "interrupted" })
    await vi.waitFor(() => expect(source.observers).toHaveLength(3))
    await new Promise((resolve) => setTimeout(resolve, 0))
    live.write("textDelta", { text: "turn", ...next })
    live.write("stepFinish", { reason: "stop", ...next })

    await vi.waitFor(() => expect(turnEnds).toEqual(["Running", "Next turn"]))
    expect(session.status).toBe("idle")
  })

  it("drops at the box's state, in the middle of the frames a reopen holds, what left the queue while deaf", async () => {
    const rows = [row("u1", "USER"), row("a1", "AGENT")]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const deltas: string[] = []
    session.on("delta", ({ delta }) => deltas.push(delta))

    const result = session.sendAndWait("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    live.write("stepStart", turn)
    live.write("messageQueued", queuedLine("q-1", 1))
    live.write("messageQueued", queuedLine("q-2", 2))
    expect(session.queue.map((item) => item.id)).toEqual(["q-1", "q-2"])
    const changes: string[][] = []
    session.on("queueChange", ({ queue }) => changes.push(queue.map((item) => item.id)))
    live.drop(new Error("close 4409"))
    live.leaveQueueUnlogged("q-1")
    // Held with the replay until the reopen says it replays, after the box's state.
    live.onNextState(() => live.write("textDelta", { text: "Back", ...turn }))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    await vi.waitFor(() => expect(deltas).toEqual(["Back"]))

    expect(session.queue.map((item) => item.id)).toEqual(["q-2"])
    expect(changes).toEqual([["q-2"]])
    rows.push(row("u2", "USER"), closingRow("Back"))
    live.write("stepFinish", { reason: "stop", ...turn })
    await expect(result).resolves.toMatchObject({ content: "Back", reason: "stop" })
  })

  it("drops at the box's state what left the queue while the channel redialed the running turn", async () => {
    const tasks = createTasks()
    const source = new FakeEventSource()
    box(source)
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const frame = (type: string, payload: Record<string, unknown>, sequence?: number) =>
      source.emit({ type, payload, timestamp: 1, ...(sequence ? { sequence } : {}) })

    session.send("hi")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    frame("stepStart", turn, 1)
    frame("messageQueued", queuedLine("q-1", 1), 2)
    frame("messageQueued", queuedLine("q-2", 2), 3)
    const changes: string[][] = []
    session.on("queueChange", ({ queue }) => changes.push(queue.map((item) => item.id)))
    // The channel's own redial, on the same connection for the session: q-1 ran meanwhile.
    frame("channelReconnecting", { attempt: 1, maxAttempts: 5, reason: "closed" })
    frame("hello", { threadId: "thread-1", lastSequence: 5 })
    frame("messageQueued", queuedLine("q-2", 1), 3)
    expect(changes).toEqual([])
    frame("stateSent", {})
    frame("channelConnected", { attempt: 1 })

    expect(session.queue.map((item) => item.id)).toEqual(["q-2"])
    expect(changes).toEqual([["q-2"]])
    expect(session.status).toBe("streaming")
  })

  it("goes through the turn a replay opens and closes while it opens, then idle, with the box's queue", async () => {
    const rows = [
      row("u1", "USER", "TEXT", { sequence: 1 }),
      row("a1", "AGENT", "TEXT", { sequence: 2 }),
    ]
    const tasks = createTasks({ listMessages: copilotMessages(rows) })
    const source = new FakeEventSource()
    const live = box(source)
    // Logged before this session opens: the history holds up to sequence 2.
    live.write("backgroundTasks", { tasks: [] })
    live.write("backgroundTasks", { tasks: [] })
    live.write("stepStart", turn)
    live.write("messageQueued", queuedLine("q-1", 1))
    live.write("textDelta", { text: "Done", ...turn })
    live.write("stepFinish", { reason: "stop", ...turn })
    const session = manager(tasks, source).session({ taskId: "task-1" })
    const events: string[] = []
    const queue = () => session.queue.map((item) => item.id).join(",")
    session.on("statusChange", ({ status }) => events.push(`${status}:${queue()}`))
    session.on("turnStart", () => events.push(`turnStart:${queue()}`))
    session.on("delta", ({ delta }) => events.push(`delta:${delta}`))
    session.on("turnEnd", ({ reason }) => events.push(`turnEnd:${reason}`))
    session.on("queueChange", () => events.push(`queueChange:${queue()}`))
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The replay ends the turn before the box's state is sent: its events go out in their order
    // once the state is in, so the queue is already there at `streaming`.
    expect(events).toEqual([
      "streaming:q-1",
      "turnStart:q-1",
      "queueChange:q-1",
      "delta:Done",
      "turnEnd:stop",
      "idle:q-1",
    ])
    expect(session.queue.map((item) => item.id)).toEqual(["q-1"])
    expect(source.cursors).toEqual([{ sequence: 2 }])
  })
})

describe("Crew 3: a send while the network is down", () => {
  it("says which messages are not delivered yet, and delivers each once when the network is back", async () => {
    vi.useFakeTimers()
    const tasks = createTasks()
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const delivery = vi.fn()
    session.on("delivery", delivery)
    const errors = vi.fn()
    session.on("error", errors)

    // The stream drops with the chat idle, and the network stays down.
    source.goOffline()
    source.disconnect(new Error("network"))
    const first = session.send("first")!
    const second = session.send("second")!
    await vi.advanceTimersByTimeAsync(19_999)
    expect(delivery).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(delivery.mock.calls).toEqual([
      [{ clientMessageId: first, state: "delayed" }],
      [{ clientMessageId: second, state: "delayed" }],
    ])
    expect(tasks.sendInput).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()

    source.goOnline()
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(0)
    expect(tasks.sendInput.mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({ content: "first", clientMessageId: first }),
      expect.objectContaining({ content: "second", clientMessageId: second }),
    ])
    expect(delivery.mock.calls.slice(2)).toEqual([
      [{ clientMessageId: first, state: "sent" }],
      [{ clientMessageId: second, state: "sent" }],
    ])
  })

  it("says a delayed message failed when the network answers with an error", async () => {
    const tasks = createTasks()
    const source = new FakeEventSource()
    const session = manager(tasks, source, { deliveryDelayMs: 20 }).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const delivery = vi.fn()
    session.on("delivery", delivery)
    source.goOffline()
    source.disconnect(new Error("network"))
    tasks.sendInput.mockRejectedValueOnce(new TypeError("Failed to fetch"))

    const id = session.send("lost")!
    await vi.waitFor(() =>
      expect(delivery).toHaveBeenCalledWith({ clientMessageId: id, state: "delayed" }),
    )
    source.goOnline()

    await vi.waitFor(() =>
      expect(delivery).toHaveBeenLastCalledWith({ clientMessageId: id, state: "failed" }),
    )
    expect(session.status).toBe("idle")
  })

  it("says nothing for a message delivered within the deadline", async () => {
    const tasks = createTasks()
    const source = new FakeEventSource()
    const session = manager(tasks, source, { deliveryDelayMs: 20 }).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const delivery = vi.fn()
    session.on("delivery", delivery)

    session.send("quick")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(delivery).not.toHaveBeenCalled()
  })
})

describe("Crew 3b: a message held before the session", () => {
  // A layer that kept a message before it reached the session has told the screen its id
  // already: it goes out with that same id.
  it("sends with the id it was given and returns it", async () => {
    const tasks = createTasks()
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    expect(session.send("held", { clientMessageId: "held-1" })).toBe("held-1")

    await vi.waitFor(() =>
      expect(tasks.sendInput).toHaveBeenCalledWith("task-1", {
        type: "message",
        content: "held",
        clientMessageId: "held-1",
      }),
    )
  })

  it("sends a sendAndWait with the id it was given", async () => {
    const tasks = createTasks()
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    void session.sendAndWait("held", { clientMessageId: "held-2" }).catch(() => undefined)

    await vi.waitFor(() =>
      expect(tasks.sendInput).toHaveBeenCalledWith(
        "task-1",
        expect.objectContaining({ content: "held", clientMessageId: "held-2" }),
      ),
    )
    session.close()
  })

  it("sends a message behind a running turn with the id it was given", async () => {
    const tasks = createTasks()
    const session = manager(tasks, new FakeEventSource()).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    session.send("first")
    await vi.waitFor(() => expect(session.status).toBe("streaming"))

    expect(session.send("held", { clientMessageId: "held-3" })).toBe("held-3")

    await vi.waitFor(() =>
      expect(tasks.sendInput).toHaveBeenLastCalledWith(
        "task-1",
        expect.objectContaining({ content: "held", clientMessageId: "held-3" }),
      ),
    )
    session.close()
  })
})

describe("a message whose request got no response before it left", () => {
  // Chrome on Mac after a VPN toggle (2026-12-09): `navigator.onLine` stuck false with the network
  // up, and the platform SDK, which kept every message out of the session while offline, never
  // sent one. The session now keeps the message itself when a step before it fails for lack of
  // network, and asks the concrete SDK's pace when to try again.
  const offline = () => new TypeError("Failed to fetch")

  function paced() {
    const waits: { resolve(again: boolean): void; signal: AbortSignal; taskId: string }[] = []
    const retry = vi.fn(
      (failure: { taskId: string; error: unknown }, signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          waits.push({ resolve, signal, taskId: failure.taskId })
        }),
    )
    const pace = vi.fn(() => retry)
    return { waits, retry, pace }
  }

  async function idle(
    tasks: ReturnType<typeof createTasks>,
    pace?: AgentTaskSessionManagerOptions["retryUnanswered"],
  ) {
    const source = new FakeEventSource()
    const session = manager(tasks, source, pace ? { retryUnanswered: pace } : {}).session({
      taskId: "task-1",
    })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    return { session, source }
  }

  it("keeps the message, tries again when the pace says so, and sends it once", async () => {
    const tasks = createTasks()
    const { waits, retry, pace } = paced()
    const { session } = await idle(tasks, pace)
    const errors = vi.fn()
    session.on("error", errors)
    // The read of the turn's baseline is the last step before the message leaves.
    tasks.listMessages.mockRejectedValueOnce(offline())

    const result = session.sendAndWait("hello", { clientMessageId: "m-1" })
    await vi.waitFor(() => expect(waits).toHaveLength(1))

    expect(waits[0]?.taskId).toBe("task-1")
    expect(retry.mock.calls[0]?.[0].error).toBeInstanceOf(TypeError)
    expect(tasks.sendInput).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(session.status).toBe("idle")

    waits[0]?.resolve(true)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(tasks.sendInput.mock.calls[0]?.[1]).toMatchObject({
      content: "hello",
      clientMessageId: "m-1",
    })
    expect(session.status).toBe("streaming")
    expect(pace).toHaveBeenCalledOnce()
    expect(errors).not.toHaveBeenCalled()
    session.close()
    await expect(result).rejects.toThrow("closed")
  })

  // The create has no idempotency key: asked again after a response that got lost, it would make
  // a second chat on the server.
  it("does not ask again a task creation that reached the server and lost its response", async () => {
    const tasks = createTasks()
    const created: AgentTask[] = []
    tasks.create = vi.fn<AgentTasksModule["create"]>(async () => {
      created.push(TASK)
      throw offline()
    })
    const { retry, pace } = paced()
    const session = manager(tasks, new FakeEventSource(), { retryUnanswered: pace }).session({
      create: true,
      agentType: "CLAUDE",
    })

    await expect(session.sendAndWait("hello")).rejects.toThrow("Failed to fetch")
    expect(tasks.create).toHaveBeenCalledOnce()
    expect(created).toHaveLength(1)
    expect(pace).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
    expect(tasks.sendInput).not.toHaveBeenCalled()
    expect(session.taskId).toBeNull()
    session.close()
  })

  it("rereads the history again instead of an error on every try", async () => {
    const tasks = createTasks({ listMessages: copilotMessages([row("u1", "USER")]) })
    const { waits, pace } = paced()
    const { session, source } = await idle(tasks, pace)
    const errors = vi.fn()
    session.on("error", errors)
    source.disconnect(new Error("idle retire"))
    tasks.listMessages.mockRejectedValueOnce(offline())

    session.send("next")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    expect(errors).not.toHaveBeenCalled()

    waits[0]?.resolve(true)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(source.observers).toHaveLength(2)
    expect(errors).not.toHaveBeenCalled()
    session.close()
  })

  it("keeps the order of a message sent while the first one waits", async () => {
    const tasks = createTasks()
    const { waits, pace } = paced()
    const { session } = await idle(tasks, pace)
    tasks.listMessages.mockRejectedValueOnce(offline())

    const first = session.send("first")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    const second = session.send("second")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasks.sendInput).not.toHaveBeenCalled()

    waits[0]?.resolve(true)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({ content: "first", clientMessageId: first }),
      expect.objectContaining({ content: "second", clientMessageId: second }),
    ])
    session.close()
  })

  it("sends nothing when the session closes during the wait, and says so to the waiter", async () => {
    const tasks = createTasks()
    const { waits, pace } = paced()
    const { session } = await idle(tasks, pace)
    tasks.listMessages.mockRejectedValueOnce(offline())

    const result = session.sendAndWait("hello")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    session.close()

    expect(waits[0]?.signal.aborted).toBe(true)
    waits[0]?.resolve(false)
    await expect(result).rejects.toThrow("never sent")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasks.sendInput).not.toHaveBeenCalled()
  })

  it("says never sent when the pace rejects on the close's abort", async () => {
    const tasks = createTasks()
    const pace = vi.fn(
      () => (_failure: { taskId: string; error: unknown }, signal: AbortSignal) =>
        new Promise<boolean>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        }),
    )
    const { session } = await idle(tasks, pace)
    tasks.listMessages.mockRejectedValueOnce(offline())

    const result = session.sendAndWait("hello")
    await vi.waitFor(() => expect(pace).toHaveBeenCalledOnce())
    session.close()

    await expect(result).rejects.toThrow("never sent")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasks.sendInput).not.toHaveBeenCalled()
  })

  it("says never sent to a message sent during a turn when the session closes in its wait", async () => {
    const tasks = createTasks()
    const { waits, pace } = paced()
    const { session, source } = await idle(tasks, pace)
    session.send("first")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(session.status).toBe("streaming")
    // The first drop reconnects at once; the second, right after, waits a second before it does,
    // and a message sent meanwhile opens the channel itself.
    source.disconnect(new Error("network"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    vi.spyOn(source, "open").mockRejectedValueOnce(offline())
    source.disconnect(new Error("network"))

    const second = session.sendAndWait("second")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    session.close()

    expect(waits[0]?.signal.aborted).toBe(true)
    await expect(second).rejects.toThrow("never sent")
    waits[0]?.resolve(false)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(tasks.sendInput).toHaveBeenCalledOnce()
  })

  it("fails the message as before when the pace gives up", async () => {
    const tasks = createTasks()
    const { waits, pace } = paced()
    const { session } = await idle(tasks, pace)
    const errors = vi.fn()
    session.on("error", errors)
    tasks.listMessages.mockRejectedValueOnce(offline())

    const result = session.sendAndWait("hello")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    waits[0]?.resolve(false)

    await expect(result).rejects.toThrow("Failed to fetch")
    expect(errors).toHaveBeenCalledWith({ error: "Failed to send Agent prompt: Failed to fetch" })
    expect(tasks.sendInput).not.toHaveBeenCalled()
    expect(session.status).toBe("idle")
    session.close()
  })

  it("does not keep a message the server answered with an error", async () => {
    const tasks = createTasks()
    const { retry, pace } = paced()
    const { session } = await idle(tasks, pace)
    tasks.listMessages.mockRejectedValueOnce(new Error("500 Internal Server Error"))

    await expect(session.sendAndWait("hello")).rejects.toThrow("500")
    expect(retry).not.toHaveBeenCalled()
    expect(tasks.sendInput).not.toHaveBeenCalled()
    session.close()
  })

  it("fails at the first such failure without a pace, as it always did", async () => {
    const tasks = createTasks()
    const { session } = await idle(tasks)
    tasks.listMessages.mockRejectedValueOnce(offline())

    await expect(session.sendAndWait("hello")).rejects.toThrow("Failed to fetch")
    expect(tasks.sendInput).not.toHaveBeenCalled()
    session.close()
  })

  it("keeps a message whose channel open got no response, and opens it again", async () => {
    const tasks = createTasks()
    const { waits, retry, pace } = paced()
    const { session, source } = await idle(tasks, pace)
    const errors = vi.fn()
    session.on("error", errors)
    source.disconnect(new Error("idle retire"))
    vi.spyOn(source, "open").mockRejectedValueOnce(offline())

    session.send("hello")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    expect(retry.mock.calls[0]?.[0].error).toBeInstanceOf(TypeError)
    expect(tasks.sendInput).not.toHaveBeenCalled()

    waits[0]?.resolve(true)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(source.open).toHaveBeenCalledTimes(2)
    expect(errors).not.toHaveBeenCalled()
    session.close()
  })

  it("keeps a message sent while a turn runs when the channel it reopens got no response", async () => {
    const tasks = createTasks()
    const { waits, retry, pace } = paced()
    const { session, source } = await idle(tasks, pace)
    const errors = vi.fn()
    session.on("error", errors)
    session.send("first")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(session.status).toBe("streaming")
    // The first drop reconnects at once; the second, right after, waits a second before it does,
    // and a message sent meanwhile opens the channel itself.
    source.disconnect(new Error("network"))
    await vi.waitFor(() => expect(source.observers).toHaveLength(2))
    vi.spyOn(source, "open").mockRejectedValueOnce(offline())
    source.disconnect(new Error("network"))

    const second = session.send("second")
    await vi.waitFor(() => expect(waits).toHaveLength(1))
    expect(retry.mock.calls[0]?.[0].error).toBeInstanceOf(TypeError)
    expect(tasks.sendInput).toHaveBeenCalledOnce()

    waits[0]?.resolve(true)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls[1]?.[1]).toMatchObject({
      content: "second",
      clientMessageId: second,
    })
    expect(errors).not.toHaveBeenCalled()
    session.close()
  })

  it("hands a message over once when the session closes while its channel opens", async () => {
    const tasks = createTasks()
    const { retry, pace } = paced()
    const { session, source } = await idle(tasks, pace)
    source.disconnect(new Error("idle retire"))
    let fail: (error: unknown) => void = () => undefined
    vi.spyOn(source, "open").mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }),
    )

    const result = session.sendAndWait("hello", { clientMessageId: "m-1" })
    await vi.waitFor(() => expect(source.open).toHaveBeenCalledOnce())
    session.close()
    fail(offline())

    await expect(result).rejects.toThrow("closed")
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(tasks.sendInput.mock.calls[0]?.[1]).toMatchObject({
      content: "hello",
      clientMessageId: "m-1",
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(pace).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
    expect(tasks.sendInput).toHaveBeenCalledOnce()
  })
})

describe("Crew 4: the chat's history with the subagent's rows, counting only the chat's", () => {
  // The Copilot with mitra-copilot's `count=root`, `thread=root` and `parentToolId`. With
  // `count=root`, `size` counts only the chat's rows, and the page is every row from the oldest of
  // them to the newest. `copilotMessages` is the Copilot before it, which counts every row.
  function threadMessages(rows: AgentMessage[]) {
    return vi.fn(async (id: string, options: AgentMessageListOptions = {}) => {
      if (options.parentToolId !== undefined) {
        return copilotMessages(rows.filter((r) => r.parentToolId === options.parentToolId))(
          id,
          options,
        )
      }
      if (options.thread === "root") {
        return copilotMessages(rows.filter((r) => r.parentToolId === undefined))(id, options)
      }
      if (options.count !== "root") return copilotMessages(rows)(id, options)
      const size = options.size ?? 50
      const end =
        options.before === undefined ? rows.length : rows.findIndex((r) => r.id === options.before)
      const matching = rows.slice(0, end).reverse()
      const root = matching.filter((r) => r.parentToolId === undefined)
      const boundary = root.length > size ? matching.indexOf(root[size - 1]!) : matching.length - 1
      const content = matching.slice(0, boundary + 1)
      return {
        content,
        page: {
          size,
          // The page's rows and the chat's before them: never fewer than the rows on the page.
          totalElements: root.length - Math.min(size, root.length) + content.length,
          totalPages: Math.ceil(root.length / size),
          number: 0,
        },
      } satisfies Page<AgentMessage>
    })
  }
  const child = (id: string, toolId = "tool-1") =>
    row(id, "AGENT", "SUBAGENT_TEXT", { parentToolId: toolId })
  const spawnOf = (id: string, toolId: string) =>
    row(id, "AGENT", "TOOL_USE", { content: JSON.stringify({ name: "Task", toolId, input: {} }) })
  const resultOf = (id: string, toolId: string) =>
    row(id, "AGENT", "TOOL_USE", {
      content: JSON.stringify({ name: "Task", toolId, content: "done" }),
    })
  const agentRows = (name: string, count: number) =>
    Array.from({ length: count }, (_, index) => row(`${name}-${index}`, "AGENT"))
  // The turn of the Crew: a subagent of 50 rows, so the newest 50 rows are 47 of it and 3 of the
  // chat. With the turn before, the newest 50 rows of the chat start at that turn's message.
  const children = Array.from({ length: 50 }, (_, index) => child(`c${index}`))
  const turn = [
    row("q", "USER"),
    spawnOf("spawn", "tool-1"),
    ...children,
    resultOf("result", "tool-1"),
    row("summary", "AGENT"),
    row("end", "AGENT", "TEXT", { usage: { inputTokens: 1, outputTokens: 1 } }),
  ]
  const rows = [
    row("t0-q", "USER"),
    row("t0-0", "AGENT"),
    row("t1-q", "USER"),
    ...agentRows("t1", 44),
    ...turn,
  ]
  const ids = (items: readonly { id: string }[]) => items.map((item) => item.id)
  const newestChat = ids(rows.slice(2))

  async function open(listMessages: AgentTasksModule["listMessages"]) {
    const tasks = createTasks({ listMessages })
    const source = new FakeEventSource()
    const session = manager(tasks, source).session({ taskId: "task-1" })
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    return { session, source, tasks }
  }

  it("opens with 50 rows of the chat and the subagent's rows among them, when 47 of the newest 50 rows are the subagent's", async () => {
    const { session, tasks } = await open(threadMessages(rows))

    expect(tasks.listMessages).toHaveBeenCalledTimes(1)
    expect(tasks.listMessages).toHaveBeenCalledWith("task-1", {
      sort: "createdAt,desc",
      kinds: "all",
      include: "plan",
      count: "root",
    })
    expect(ids(session.history)).toEqual(newestChat)
    expect(
      session.history.filter((item) => item.kind === "tool" || item.parentToolId === undefined),
    ).toHaveLength(50)
    expect(session.history.find((item) => item.id === "c0")).toMatchObject({
      kind: "agent",
      parentToolId: "tool-1",
    })
    expect(session.hasOlder).toBe(true)
  })

  it("reopens the task with the same history", async () => {
    const listMessages = threadMessages(rows)
    const { session } = await open(listMessages)
    const first = session.history
    session.close()

    const { session: reopened } = await open(listMessages)

    expect(reopened).not.toBe(session)
    expect(reopened.history).toEqual(first)
    expect(ids(reopened.history)).toEqual(newestChat)
  })

  it("reads an older page of 50 rows of the chat with the subagent's 47 rows among them", async () => {
    const older = [
      row("tA-q", "USER"),
      spawnOf("tA-spawn", "tool-0"),
      ...Array.from({ length: 47 }, (_, index) => child(`d${index}`, "tool-0")),
      resultOf("tA-result", "tool-0"),
      ...agentRows("tA", 47),
    ]
    const thread = [row("tZ-q", "USER"), ...older, row("tB-q", "USER"), ...agentRows("tB", 49)]
    const { session } = await open(threadMessages(thread))
    expect(ids(session.history)[0]).toBe("tB-q")

    const added = await session.loadOlder({ limit: 50 })

    expect(ids(added)).toEqual(ids(older))
    expect(older.filter((item) => item.parentToolId === undefined)).toHaveLength(50)
    expect(added.find((item) => item.id === "d0")).toMatchObject({ parentToolId: "tool-0" })
    expect(session.hasOlder).toBe(true)
  })

  it("counts every row with a Copilot that ignores count=root, as 0.3.11 did", async () => {
    const { session } = await open(copilotMessages(rows))

    // The newest 50 rows, read back to the person's message of their turn.
    expect(ids(session.history)).toEqual(ids(turn))
    expect(session.hasOlder).toBe(true)
  })

  it("opens at the start of a turn longer than the page, with no subagent", async () => {
    const longTurn = (name: string, pieces: number) => [
      row(`${name}-q`, "USER"),
      ...agentRows(name, pieces),
    ]
    const { session } = await open(threadMessages([...longTurn("t1", 3), ...longTurn("t2", 60)]))

    expect(ids(session.history)[0]).toBe("t2-q")
    expect(session.history).toHaveLength(61)
    expect(session.hasOlder).toBe(true)
  })

  it("puts the subagent's live pieces in history under its tool call, and still emits them", async () => {
    const { session, source } = await open(threadMessages(rows))
    const subagentDelta = vi.fn()
    const subagentTool = vi.fn()
    session.on("subagentDelta", subagentDelta)
    session.on("subagentTool", subagentTool)

    const frame = (type: string, payload: Record<string, unknown>, sequence: number) =>
      source.emit({ type, payload: { parentToolId: "tool-1", ...payload }, timestamp: 1, sequence })
    frame("textDelta", { text: "more", itemId: "c-live" }, 60)
    frame("thinking", { text: "hmm", itemId: "r-live" }, 61)
    frame("toolCall", { name: "Read", toolId: "ct-1", itemId: "ct-1", input: {} }, 62)
    frame("approval", { requestId: "req-1", itemId: "ap-1" }, 63)

    expect(subagentDelta).toHaveBeenCalledTimes(2)
    expect(subagentTool).toHaveBeenCalledWith(expect.objectContaining({ toolId: "ct-1" }))
    expect(ids(session.history).slice(0, newestChat.length)).toEqual(newestChat)
    expect(session.history.slice(newestChat.length)).toMatchObject([
      { kind: "agent", text: "more", itemId: "c-live", parentToolId: "tool-1" },
      { kind: "reasoning", text: "hmm", itemId: "r-live", parentToolId: "tool-1" },
      { kind: "tool", tool: { toolId: "ct-1", parentToolId: "tool-1" } },
      { kind: "approval", itemId: "ap-1", parentToolId: "tool-1" },
    ])
  })

  it("reads a subagent's pieces in order, page by page", async () => {
    const { session, tasks } = await open(threadMessages(rows))

    const newest = await session.loadSubagent("tool-1", { limit: 20 })

    expect(tasks.listMessages).toHaveBeenLastCalledWith("task-1", {
      size: 20,
      sort: "createdAt,desc",
      kinds: "all",
      include: "plan",
      parentToolId: "tool-1",
    })
    expect(ids(newest.items)).toEqual(ids(children.slice(30)))
    expect(newest.items[0]).toMatchObject({ kind: "agent", parentToolId: "tool-1" })
    expect(newest).toMatchObject({ hasOlder: true, before: "c30" })

    const older = await session.loadSubagent("tool-1", { limit: 20, before: newest.before! })
    expect(ids(older.items)).toEqual(ids(children.slice(10, 30)))
    const oldest = await session.loadSubagent("tool-1", { limit: 20, before: older.before! })
    expect(ids(oldest.items)).toEqual(ids(children.slice(0, 10)))
    expect(oldest.hasOlder).toBe(false)
  })

  it("goes on from the oldest row read, past older pages that held only subagent rows", async () => {
    // Gandalf on #162: every loadOlder reads before the oldest row it brought, or a page of only a
    // subagent's rows reads the same rows again.
    const olderChildren = Array.from({ length: 30 }, (_, index) => child(`d${index}`, "tool-0"))
    const thread = [
      row("t1-q", "USER"),
      spawnOf("t1-spawn", "tool-0"),
      ...olderChildren,
      row("q2", "USER"),
      ...agentRows("a", 49),
    ]
    const { session } = await open(copilotMessages(thread))
    expect(ids(session.history)[0]).toBe("q2")

    // Before q2: 2 rows, then 10 reads of 2 back, all of the older subagent.
    const first = await session.loadOlder({ limit: 2 })
    expect(ids(first)).toEqual(ids(olderChildren.slice(8)))
    expect(session.hasOlder).toBe(true)

    const second = await session.loadOlder({ limit: 2 })
    expect(ids(second)).toEqual(["t1-q", "t1-spawn", ...ids(olderChildren.slice(0, 8))])
    expect(ids(session.history)).toEqual(ids(thread))
    expect(session.hasOlder).toBe(false)
  })

  it("keeps only the subagent's pieces from a Copilot that ignores parentToolId", async () => {
    const { session } = await open(copilotMessages(turn))

    const newest = await session.loadSubagent("tool-1", { limit: 20 })

    // The page is the newest 20 rows of every thread: the chat's 3 are left out.
    expect(ids(newest.items)).toEqual(ids(children.slice(33)))
    expect(newest).toMatchObject({ hasOlder: true, before: "c33" })
    const older = await session.loadSubagent("tool-1", { limit: 20, before: newest.before! })
    expect(ids(older.items)).toEqual(ids(children.slice(13, 33)))
  })
})
