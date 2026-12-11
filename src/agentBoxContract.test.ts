import { readFileSync } from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { AgentWebSocketConstructor } from "./agentChannel"
import { createAgentTaskSessionManager, toAgentTimelineItem } from "./agentSession"
import type { AgentTasksModule } from "./modules/agentTasks"
import type { AgentTaskEventSource } from "./agentSession"
import type { AgentTask, Page } from "./types"

// Frames the new box (agent-box-sidecar in mitra-sandbox) logs for a closed turn, copied from its
// `test/fixtures/contract/`. The same rows are what the box replays to a client, so the session
// has to read them into the same turn the box closed.
interface LoggedFrame {
  type: string
  payload: Record<string, unknown>
  sequence: number
  timestamp: number
}

function loggedTurn(name: string): LoggedFrame[] {
  const fixture = JSON.parse(
    readFileSync(new URL(`./fixtures/agent-box-contract/${name}`, import.meta.url), "utf8"),
  ) as { requests: { body: { events: LoggedFrame[] } }[] }
  return fixture.requests.flatMap((request) => request.body.events)
}

class BoxSocket {
  static instances: BoxSocket[] = []
  readyState = 0
  readonly sent: Record<string, unknown>[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor(readonly url: string) {
    BoxSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.()
    })
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    this.readyState = 3
  }

  // The fixture names the messages `cm-1`, `cm-2`; the session names its own: the Nth one sent.
  play(frames: LoggedFrame[]): void {
    for (const frame of frames) {
      const lifecycle = frame.payload.lifecycle as Record<string, unknown> | undefined
      const fixtureId = lifecycle?.clientMessageId
      let payload = frame.payload
      if (typeof fixtureId === "string") {
        const sent = this.sent[Number(fixtureId.replace("cm-", "")) - 1]
        payload = {
          ...payload,
          lifecycle: { ...lifecycle, clientMessageId: sent?.clientMessageId },
        }
      }
      this.onmessage?.({ data: JSON.stringify({ ...frame, payload }) })
    }
  }
}

const TASK: AgentTask = {
  id: "task-1",
  appId: "app-1",
  agentId: "agent-1",
  userId: "user-1",
  title: "Task",
  agentType: "CLAUDE",
  reasoningEffort: null,
  scope: null,
  archived: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}

const EMPTY: Page<never> = {
  content: [],
  page: { size: 0, totalElements: 0, totalPages: 0, number: 0 },
}

function openSession(workspaceId?: string | number) {
  const tasks = {
    list: vi.fn(async () => EMPTY),
    get: vi.fn(async () => TASK),
    create: vi.fn(async () => TASK),
    rename: vi.fn(async () => TASK),
    archive: vi.fn(async () => undefined),
    sendInput: vi.fn<AgentTasksModule["sendInput"]>(async () => undefined),
    listMessages: vi.fn(async () => EMPTY),
    channel: vi.fn(async () => ({
      wsUrl: "wss://3773-box1.e2b.app/api/mitra/chat/ws?grant=g",
      lastSequence: 0,
    })),
  }
  const manager = createAgentTaskSessionManager({
    tasks,
    eventSource: { open: async () => ({ close: () => undefined }) },
    directChannel: {
      apiUrl: "https://api.mitralab.ai",
      WebSocket: BoxSocket as unknown as AgentWebSocketConstructor,
    },
  })
  const session = manager.session({
    create: true,
    agentType: "CLAUDE",
    agentId: "agent-1",
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  })
  return { session, tasks }
}

afterEach(() => {
  BoxSocket.instances = []
})

describe("Agent box contract fixtures", () => {
  it("reads a logged turn with a tool into one turn, with its text, tool and usage", async () => {
    const { session, tasks } = openSession()
    const tools: string[] = []
    session.on("tool", (tool) => tools.push(`${tool.phase}:${tool.tool}`))

    const result = session.sendAndWait("List the files")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    BoxSocket.instances.at(-1)!.play(loggedTurn("turn-simple.channel-events.json"))

    await expect(result).resolves.toMatchObject({
      content: "Let me look.\n\nTwo files.",
      reason: "stop",
      usage: {
        inputTokens: 1000,
        outputTokens: 80,
        cacheReadTokens: 200,
        model: "fake-model",
        durationMs: 2500,
      },
    })
    expect(tools).toEqual(["call:command_execution", "result:command_execution"])
    expect(tasks.sendInput).not.toHaveBeenCalled()
    expect(session.status).toBe("idle")
  })

  it("reads a logged steer as one turn that answers both messages", async () => {
    const { session } = openSession()
    const turnEnds = vi.fn()
    session.on("turnEnd", turnEnds)

    const first = session.sendAndWait("Tell a story")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    const frames = loggedTurn("turn-steer.channel-events.json")
    socket.play(frames.slice(0, 2))
    await vi.waitFor(() => expect(session.status).toBe("streaming"))

    const steer = session.sendAndWait("Make it short")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    socket.play(frames.slice(2))

    const [firstResult, steerResult] = await Promise.all([first, steer])
    expect(steerResult).toBe(firstResult)
    expect(firstResult.reason).toBe("stop")
    expect(firstResult.content).toBe("Once upon a time, the end.")
    expect(turnEnds).toHaveBeenCalledOnce()
  })
})
// Frames as the sidecar sends them for T3's subagents (mitra-sandbox feat/agent-box,
// template/agent-box-sidecar).
function frame(
  socket: BoxSocket,
  type: string,
  payload: Record<string, unknown>,
  sequence?: number,
) {
  socket.onmessage?.({
    data: JSON.stringify({ type, payload, timestamp: 1, ...(sequence ? { sequence } : {}) }),
  })
}

function idOf(sent: Record<string, unknown> | undefined): string {
  return sent?.clientMessageId as string
}

async function runningTurn() {
  const opened = openSession()
  const first = opened.session.sendAndWait("List 40 animals")
  await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
  const socket = BoxSocket.instances.at(-1)!
  frame(
    socket,
    "stepStart",
    { lifecycle: { turnId: "turn-1", clientMessageId: idOf(socket.sent[0]) } },
    1,
  )
  await vi.waitFor(() => expect(opened.session.status).toBe("streaming"))
  return { ...opened, first, socket }
}

describe("Agent box steer marker", () => {
  // The sidecar admits a steer with `messageQueued` (`position: null`) and, once T3 delivered it
  // to the running turn, marks the point with a `steer` frame: no `stepStart`, one turn.
  it("answers a steered message with the running turn and reports where it went in", async () => {
    const { session, first, socket } = await runningTurn()
    const seen: string[] = []
    session.on("steered", ({ text, messageId }) => seen.push(`steered:${messageId}:${text}`))
    session.on("delta", ({ delta }) => seen.push(`delta:${delta}`))
    const turnEnds = vi.fn()
    session.on("turnEnd", turnEnds)

    frame(socket, "textDelta", { text: "Lions", lifecycle: { turnId: "turn-1" } })
    const steer = session.sendAndWait("Also birds", { mode: "steer" })
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ type: "message", mode: "steer" })
    frame(socket, "messageQueued", {
      position: null,
      runId: null,
      lifecycle: { turnId: "turn-1", clientMessageId: idOf(socket.sent[1]) },
    })
    frame(
      socket,
      "steer",
      {
        messageId: "msg-2",
        text: "Also birds",
        turnId: "turn-1b",
        activityId: "act-1b",
        turnSequence: 2,
        lifecycle: {
          turnId: "turn-1",
          activityId: "act-1",
          turnSequence: 1,
          clientMessageId: idOf(socket.sent[1]),
        },
      },
      2,
    )
    frame(socket, "textDelta", { text: " and birds", lifecycle: { turnId: "turn-1" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 3)

    const [firstResult, steerResult] = await Promise.all([first, steer])
    expect(steerResult).toBe(firstResult)
    expect(firstResult.content).toBe("Lions and birds")
    expect(turnEnds).toHaveBeenCalledOnce()
    expect(seen).toEqual(["delta:Lions", "steered:msg-2:Also birds", "delta: and birds"])
    expect(session.status).toBe("idle")
  })

  it("follows a turn another client opened once the box steers this session's message into it", async () => {
    const { session } = openSession()
    const result = session.sendAndWait("Join in")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    // Another tab's turn is running: its frames before the steer are not this message's answer.
    frame(socket, "textDelta", { text: "Other tab text", lifecycle: { turnId: "turn-x" } })
    frame(socket, "messageQueued", {
      position: null,
      lifecycle: { turnId: "turn-x", clientMessageId: idOf(socket.sent[0]) },
    })
    frame(
      socket,
      "steer",
      {
        messageId: "msg-9",
        text: "Join in",
        lifecycle: { turnId: "turn-x", clientMessageId: idOf(socket.sent[0]) },
      },
      5,
    )
    frame(socket, "textDelta", { text: "Joined", lifecycle: { turnId: "turn-x" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-x" } }, 6)
    await expect(result).resolves.toMatchObject({ content: "Joined", reason: "stop" })
  })
})

describe("Agent box queue and steer, as T3's composer", () => {
  it("queues a message on purpose, and it enters the history when its own turn starts", async () => {
    const { session, first, socket } = await runningTurn()
    const id = session.send("Also cats", { mode: "queue" })!
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ type: "message", mode: "queue", clientMessageId: id })
    frame(
      socket,
      "messageQueued",
      {
        position: 1,
        runId: "run-2",
        text: "Also cats",
        lifecycle: { turnId: "turn-2", clientMessageId: id },
      },
      2,
    )
    await vi.waitFor(() => expect(session.queue.map((item) => item.id)).toEqual([id]))
    const questions = () =>
      session.history.flatMap((item) => (item.kind === "user" ? [item.text] : []))
    expect(questions()).not.toContain("Also cats")
    frame(
      socket,
      "stepFinish",
      { reason: "stop", lifecycle: { turnId: "turn-1", terminal: true } },
      3,
    )
    await expect(first).resolves.toMatchObject({ reason: "stop" })
    frame(
      socket,
      "stepStart",
      { text: "Also cats", lifecycle: { turnId: "turn-2", clientMessageId: id } },
      4,
    )
    await vi.waitFor(() => expect(session.queue).toEqual([]))
    expect(questions()).toEqual(["List 40 animals", "Also cats"])
    session.close()
  })

  it("shows the question as the person wrote it, not the recovered context the box ran it with", async () => {
    const { session, socket } = await runningTurn()
    frame(
      socket,
      "stepFinish",
      { reason: "stop", lifecycle: { turnId: "turn-1", terminal: true } },
      2,
    )
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const id = session.send("Again")!
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    frame(
      socket,
      "stepStart",
      {
        text: ["[Contexto recuperado]", "earlier messages", "", "Again"].join(
          String.fromCharCode(10),
        ),
        lifecycle: { turnId: "turn-2", clientMessageId: id },
      },
      3,
    )
    await vi.waitFor(() =>
      expect(session.history.flatMap((item) => (item.kind === "user" ? [item.text] : []))).toEqual([
        "List 40 animals",
        "Again",
      ]),
    )
    session.close()
  })

  it("steers a message on purpose, sends one with no mode for T3 to decide by default, and moves a queued one into the running turn with T3's own promote", async () => {
    const { session, first, socket } = await runningTurn()
    session.send("Now", { mode: "steer" })
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ type: "message", mode: "steer" })
    const queued = session.send("Later", { mode: "queue" })!
    await vi.waitFor(() => expect(socket.sent).toHaveLength(3))
    session.steerQueueItem(queued)
    await vi.waitFor(() => expect(socket.sent).toHaveLength(4))
    expect(socket.sent[3]).toEqual({
      type: "queued-message.promote-to-steer",
      clientMessageId: queued,
    })
    session.resumeQueue()
    await vi.waitFor(() => expect(socket.sent).toHaveLength(5))
    expect(socket.sent[4]).toEqual({ type: "queue.resume" })
    session.send("Whatever")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(6))
    expect(socket.sent[5]).not.toHaveProperty("mode")
    session.close()
    await expect(first).rejects.toThrow("Agent task session is closed.")
  })

  it("holds the provider's background work as T3's roster last stood", async () => {
    const { session, first, socket } = await runningTurn()
    const seen: unknown[] = []
    session.on("backgroundTasks", ({ tasks }) => seen.push(tasks))
    const roster = [{ taskId: "bg-1", kind: "command", description: "npm run build" }]
    frame(socket, "backgroundTasks", { tasks: roster }, 2)
    await vi.waitFor(() => expect(session.backgroundTasks).toEqual(roster))
    frame(socket, "backgroundTasks", { tasks: [] }, 3)
    await vi.waitFor(() => expect(session.backgroundTasks).toEqual([]))
    expect(seen).toEqual([roster, []])
    session.close()
    await expect(first).rejects.toThrow("Agent task session is closed.")
  })

  it("passes background work that ended as T3's notification, event and history item", async () => {
    const { session, first, socket } = await runningTurn()
    const seen: unknown[] = []
    session.on("notification", (notification) => seen.push(notification))
    const payload = {
      itemId: "n-1",
      source: { kind: "command" },
      outcome: "failed",
      summary: 'Command "npm run build" failed (exit 1)',
      lifecycle: { turnId: "turn-1" },
    }
    frame(socket, "notification", payload, 2)
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]).toEqual({ ...payload, sequence: 2, turnId: "turn-1" })
    expect(session.history.filter((item) => item.kind === "notification")).toEqual([
      expect.objectContaining({ kind: "notification", payload, itemId: "n-1", sequence: 2 }),
    ])
    session.close()
    await expect(first).rejects.toThrow("Agent task session is closed.")
  })

  it("passes the turn's list of steps as T3's plan, each update replacing its history item in place", async () => {
    const { session, first, socket } = await runningTurn()
    const seen: unknown[] = []
    session.on("plan", (plan) => seen.push(plan))
    const list = {
      itemId: "p-1",
      planId: "plan-1",
      status: "completed",
      lifecycle: { turnId: "turn-1" },
    }
    const started = {
      ...list,
      explanation: "Two steps",
      steps: [
        { id: "step-1", text: "Read the schema", status: "running" },
        { id: "step-2", text: "Write the migration", status: "pending" },
      ],
    }
    const advanced = {
      ...list,
      steps: [
        { id: "step-1", text: "Read the schema", status: "completed", durationMs: 1200 },
        { id: "step-2", text: "Write the migration", status: "running" },
      ],
    }
    frame(socket, "plan", started, 2)
    frame(
      socket,
      "textDelta",
      { text: "Reading", itemId: "a-1", lifecycle: { turnId: "turn-1" } },
      3,
    )
    frame(socket, "plan", advanced, 4)
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    expect(seen[1]).toEqual({ ...advanced, sequence: 4, turnId: "turn-1" })
    const plans = session.history.filter((item) => item.kind === "plan")
    expect(plans).toEqual([
      expect.objectContaining({
        kind: "plan",
        payload: advanced,
        planId: "plan-1",
        steps: advanced.steps,
        status: "completed",
        itemId: "p-1",
        sequence: 2,
        lastSequence: 4,
      }),
    ])
    expect(plans[0]).not.toHaveProperty("explanation")
    expect(session.history.map((item) => item.kind).slice(-2)).toEqual(["plan", "agent"])
    session.close()
    await expect(first).rejects.toThrow("Agent task session is closed.")
  })

  it("gives the notification item the event's fields on top, the same live and from the Copilot's row", async () => {
    const { session, first, socket } = await runningTurn()
    const seen: Record<string, unknown>[] = []
    session.on("notification", (notification) => seen.push(notification))
    const payload = {
      itemId: "n-2",
      source: { kind: "background_task", work: "subagent" },
      // An outcome the SDK does not know passes as it came.
      outcome: "timed_out",
      summary: 'Subagent "Count the lions" timed out',
      detail: { exitCode: 124 },
      lifecycle: { turnId: "turn-1" },
    }
    frame(socket, "notification", payload, 2)
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    const live = session.history.find((item) => item.kind === "notification")
    const reloaded = toAgentTimelineItem({
      id: "n",
      sender: "AGENT",
      type: "NOTIFICATION",
      content: JSON.stringify(payload),
      createdAt: "2026-01-01T00:00:01Z",
      sequence: 2,
      itemId: "n-2",
    })
    const event = seen[0]!
    const onTop = {
      source: event.source,
      outcome: "timed_out",
      summary: event.summary,
      detail: event.detail,
    }
    expect(live).toEqual(expect.objectContaining({ ...onTop, payload, itemId: event.itemId }))
    expect(reloaded).toEqual(expect.objectContaining({ ...onTop, payload, itemId: event.itemId }))
    session.close()
    await expect(first).rejects.toThrow("Agent task session is closed.")
  })
})

describe("Agent box late steer", () => {
  it("answers a message sent while a late steer waits for its turn with its own turn", async () => {
    const { session, first, socket } = await runningTurn()
    const late = session.sendAndWait("Also say MANGO", { mode: "steer" })
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ type: "message", mode: "steer" })
    // The turn ends before the provider takes the steer: the box gives it a turn of its own.
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 2)
    await first
    expect(session.status).toBe("idle")

    const next = session.sendAndWait("Say KIWI")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(3))
    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-2", clientMessageId: idOf(socket.sent[1]) } },
      3,
    )
    frame(socket, "textDelta", { text: "MANGO", lifecycle: { turnId: "turn-2" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 4)
    await expect(late).resolves.toMatchObject({ content: "MANGO" })

    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-3", clientMessageId: idOf(socket.sent[2]) } },
      5,
    )
    frame(socket, "textDelta", { text: "KIWI", lifecycle: { turnId: "turn-3" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-3" } }, 6)
    await expect(next).resolves.toMatchObject({ content: "KIWI" })
  })
})

describe("Agent box subagents", () => {
  it("reports a subagent apart from the chat's turn and keeps its thread in delta, content and tool as 0.2.13 did", async () => {
    const { session, first, socket } = await runningTurn()
    const updates: unknown[] = []
    const childText: string[] = []
    const childTools: string[] = []
    const chatTools: string[] = []
    const deltas: string[] = []
    const turnEnds = vi.fn()
    session.on("subagent", (subagent) => updates.push(subagent))
    session.on("subagentDelta", ({ parentToolId, delta }) =>
      childText.push(`${parentToolId}:${delta}`),
    )
    session.on("subagentTool", (tool) =>
      childTools.push(`${tool.parentToolId}:${tool.phase}:${tool.tool}`),
    )
    session.on("tool", (tool) =>
      chatTools.push(`${tool.parentToolId ?? "chat"}:${tool.phase}:${tool.tool}`),
    )
    session.on("delta", ({ delta, kind }) => deltas.push(`${kind}:${delta}`))
    session.on("turnEnd", turnEnds)

    frame(
      socket,
      "toolCall",
      {
        name: "Task",
        toolId: "tool-9",
        input: { prompt: "Count birds" },
        lifecycle: { turnId: "turn-1" },
      },
      2,
    )
    frame(
      socket,
      "subagentUpdate",
      {
        toolId: "tool-9",
        subagentId: "sub-1",
        status: "running",
        progress: "Counting",
        startedAt: "2026-10-19T12:00:00.000Z",
        endedAt: null,
        childThreadId: "thread-child",
      },
      3,
    )
    // T3 can name no status on an update; the sidecar then sends it as null.
    frame(socket, "subagentUpdate", {
      toolId: "tool-9",
      subagentId: "sub-1",
      status: null,
      progress: "Halfway",
      childThreadId: "thread-child",
    })
    expect(session.subagents[0]).toMatchObject({ status: "running", progress: "Halfway" })
    frame(socket, "stepStart", { parentToolId: "tool-9", lifecycle: { turnId: "child-turn" } }, 4)
    frame(socket, "textDelta", {
      parentToolId: "tool-9",
      text: "Three birds",
      lifecycle: { turnId: "child-turn" },
    })
    frame(
      socket,
      "toolCall",
      { parentToolId: "tool-9", name: "Read", toolId: "tool-c1", input: {} },
      5,
    )
    frame(
      socket,
      "toolResult",
      { parentToolId: "tool-9", name: "Read", toolId: "tool-c1", content: "ok" },
      6,
    )
    frame(
      socket,
      "stepFinish",
      { parentToolId: "tool-9", reason: "stop", lifecycle: { turnId: "child-turn" } },
      7,
    )
    expect(session.status).toBe("streaming")
    expect(turnEnds).not.toHaveBeenCalled()

    session.stopSubagent("sub-1")
    expect(socket.sent.at(-1)).toEqual({ type: "subagent.stop", subagentId: "sub-1" })
    frame(
      socket,
      "subagentUpdate",
      {
        toolId: "tool-9",
        subagentId: "sub-1",
        status: "cancelled",
        startedAt: 1_760_875_200_000,
        endedAt: 1_760_875_260_000,
        childThreadId: "thread-child",
      },
      8,
    )
    frame(
      socket,
      "toolResult",
      { name: "Task", toolId: "tool-9", content: "stopped", lifecycle: { turnId: "turn-1" } },
      9,
    )
    frame(socket, "textDelta", { text: "Done.", lifecycle: { turnId: "turn-1" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 10)

    // The old events carry the child thread as 0.2.13 showed it; the new ones tell it apart.
    await expect(first).resolves.toMatchObject({ content: "Three birdsDone." })
    expect(deltas).toEqual(["text:Three birds", "text:Done."])
    expect(chatTools).toEqual([
      "chat:call:Task",
      "tool-9:call:Read",
      "tool-9:result:Read",
      "chat:result:Task",
    ])
    expect(childText).toEqual(["tool-9:Three birds"])
    expect(childTools).toEqual(["tool-9:call:Read", "tool-9:result:Read"])
    expect(updates[0]).toEqual({
      subagentId: "sub-1",
      toolId: "tool-9",
      status: "running",
      progress: "Counting",
      startedAt: Date.parse("2026-10-19T12:00:00.000Z"),
      childThreadId: "thread-child",
      sequence: 3,
    })
    expect(session.subagents).toEqual([
      {
        subagentId: "sub-1",
        toolId: "tool-9",
        status: "cancelled",
        startedAt: 1_760_875_200_000,
        endedAt: 1_760_875_260_000,
        childThreadId: "thread-child",
      },
    ])
  })

  it("does not take a subagent's stepStart as the box admitting the chat's message", async () => {
    const { session } = openSession()
    const accepted = vi.fn()
    session.on("accepted", accepted)
    const result = session.sendAndWait("Count birds")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    frame(socket, "stepStart", { parentToolId: "tool-9", lifecycle: { turnId: "child-turn" } }, 1)
    await Promise.resolve()
    expect(accepted).not.toHaveBeenCalled()

    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-1", clientMessageId: idOf(socket.sent[0]) } },
      2,
    )
    await vi.waitFor(() => expect(accepted).toHaveBeenCalledOnce())
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 3)
    await expect(result).resolves.toMatchObject({ reason: "stop" })
  })
})

describe("Agent box message id", () => {
  it("returns from send the clientMessageId each message goes out with", async () => {
    const { session } = openSession()
    const opening = session.send("List 40 animals")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    expect(opening).toBe(idOf(socket.sent[0]))
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-1", clientMessageId: opening } }, 1)
    await vi.waitFor(() => expect(session.status).toBe("streaming"))

    const steer = session.send("Also birds")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(steer).toBe(idOf(socket.sent[1]))
    expect(steer).not.toBe(opening)
    expect(session.send("   ")).toBeUndefined()
  })
})

describe("Agent box piece identity", () => {
  it("carries the sequence, item, turn and owner each frame names on the events it already emits", async () => {
    const { session, socket } = await runningTurn()
    const seen: unknown[] = []
    session.on("delta", (delta) => seen.push(["delta", delta]))
    session.on("tool", (tool) => seen.push(["tool", tool]))
    session.on("steered", (steered) => seen.push(["steered", steered]))
    session.on("turnEnd", ({ sequence, turnId }) => seen.push(["turnEnd", { sequence, turnId }]))

    const steerId = session.send("Also birds")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    const owner = { lifecycle: { turnId: "turn-1" } }
    frame(socket, "textDelta", { text: "Lions", itemId: "item-a", ...owner }, 2)
    frame(
      socket,
      "toolCall",
      { name: "subagent", title: "Count the lions", toolId: "tool-9", itemId: "tool-9", ...owner },
      3,
    )
    frame(
      socket,
      "textDelta",
      { text: "Three", itemId: "item-c", parentToolId: "tool-9", lifecycle: { turnId: "child" } },
      4,
    )
    frame(
      socket,
      "steer",
      {
        messageId: "msg-2",
        text: "Also birds",
        turnId: "turn-2",
        lifecycle: { turnId: "turn-1", clientMessageId: steerId },
      },
      5,
    )
    frame(socket, "stepFinish", { reason: "stop", ...owner }, 6)

    expect(seen).toEqual([
      ["delta", { delta: "Lions", kind: "text", sequence: 2, itemId: "item-a", turnId: "turn-1" }],
      [
        "tool",
        {
          tool: "subagent",
          title: "Count the lions",
          phase: "call",
          timestamp: 1,
          sequence: 3,
          itemId: "tool-9",
          turnId: "turn-1",
          toolId: "tool-9",
        },
      ],
      [
        "delta",
        {
          delta: "Three",
          kind: "text",
          parentToolId: "tool-9",
          sequence: 4,
          itemId: "item-c",
          turnId: "child",
        },
      ],
      [
        "steered",
        {
          text: "Also birds",
          messageId: "msg-2",
          turnId: "turn-2",
          sequence: 5,
          clientMessageId: steerId,
        },
      ],
      ["turnEnd", { sequence: 6, turnId: "turn-1" }],
    ])
  })

  // The box keeps 0.2.13's `"\n\n"` between two text items in `text`, and sends the item's own
  // piece in `itemDelta` (FRAMES-CONTRACT 3): both reach `delta` as they came.
  it("exposes the item's own piece next to the text 0.2.13 joined items with", async () => {
    const { session, first, socket } = await runningTurn()
    const deltas: unknown[] = []
    const subagentDeltas: unknown[] = []
    session.on("delta", ({ delta, itemDelta, itemId }) => deltas.push({ delta, itemDelta, itemId }))
    session.on("subagentDelta", ({ delta, itemDelta }) => subagentDeltas.push({ delta, itemDelta }))
    const owner = { lifecycle: { turnId: "turn-1" } }
    frame(socket, "textDelta", { text: "First.", itemDelta: "First.", itemId: "a1", ...owner }, 2)
    frame(socket, "textDelta", { text: "\n\nNext.", itemDelta: "Next.", itemId: "a2", ...owner }, 3)
    frame(
      socket,
      "textDelta",
      { text: "\n\nSub", itemDelta: "Sub", itemId: "c2", parentToolId: "tool-9" },
      4,
    )
    frame(socket, "stepFinish", { reason: "stop", ...owner }, 5)
    expect(deltas).toEqual([
      { delta: "First.", itemDelta: "First.", itemId: "a1" },
      { delta: "\n\nNext.", itemDelta: "Next.", itemId: "a2" },
      { delta: "\n\nSub", itemDelta: "Sub", itemId: "c2" },
    ])
    expect(subagentDeltas).toEqual([{ delta: "\n\nSub", itemDelta: "Sub" }])
    // `content` stays the text 0.2.13 built.
    await expect(first).resolves.toMatchObject({ content: "First.\n\nNext.\n\nSub" })
  })

  it("leaves the fields out of an event whose frame did not carry them, as an older box sends", async () => {
    const { session, socket } = await runningTurn()
    const seen: unknown[] = []
    session.on("delta", (delta) => seen.push(delta))
    session.on("steered", (steered) => seen.push(steered))
    frame(socket, "textDelta", { text: "Lions" })
    frame(socket, "steer", { messageId: "msg-2", text: "Also birds" })
    expect(seen).toEqual([
      { delta: "Lions", kind: "text" },
      { text: "Also birds", messageId: "msg-2" },
    ])
  })
})

describe("Agent box late subagent result", () => {
  it("emits a result that comes after its turn ended as that tool's result, touching no turn", async () => {
    const { session, first, socket } = await runningTurn()
    frame(
      socket,
      "toolCall",
      { name: "Task", toolId: "tool-9", lifecycle: { turnId: "turn-1" } },
      2,
    )
    frame(socket, "textDelta", { text: "Started it", lifecycle: { turnId: "turn-1" } }, 3)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 4)
    await first
    const seen: string[] = []
    session.on("tool", (tool) => seen.push(`${tool.phase}:${tool.toolId}:${tool.sequence}`))
    session.on("turnStart", () => seen.push("turnStart"))
    session.on("statusChange", ({ status }) => seen.push(status))
    const raw: string[] = []
    session.on("raw", ({ type }) => raw.push(type))

    frame(
      socket,
      "toolResult",
      {
        name: "Task",
        toolId: "tool-9",
        content: "Three birds",
        lifecycle: { turnId: "turn-1", terminal: false },
      },
      5,
    )
    expect(seen).toEqual(["result:tool-9:5"])
    expect(session.status).toBe("idle")
    expect(session.content).toBe("Started it")

    // The result opened no turn on the channel either: a drop now is an idle chat, not redialed.
    socket.onclose?.({ code: 1000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(raw).not.toContain("channelReconnecting")
  })

  it("emits a late result while another turn runs without ending or feeding that turn", async () => {
    const { session, first, socket } = await runningTurn()
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 2)
    await first
    const next = session.sendAndWait("Next")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-2", clientMessageId: idOf(socket.sent[1]) } },
      3,
    )
    frame(socket, "textDelta", { text: "Answer", lifecycle: { turnId: "turn-2" } }, 4)
    const tools: string[] = []
    session.on("tool", (tool) => tools.push(`${tool.phase}:${tool.toolId}:${tool.turnId}`))
    frame(
      socket,
      "toolResult",
      {
        name: "Task",
        toolId: "tool-9",
        content: "late",
        lifecycle: { turnId: "turn-1", terminal: false },
      },
      5,
    )
    expect(tools).toEqual(["result:tool-9:turn-1"])
    expect(session.status).toBe("streaming")
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 6)
    await expect(next).resolves.toMatchObject({ content: "Answer", turnId: "turn-2" })
  })
})

describe("Agent box queue", () => {
  function queued(
    socket: BoxSocket,
    clientMessageId: string,
    turnId: string,
    position: number | null,
    sequence: number,
    extra: Record<string, unknown> = {},
  ) {
    frame(
      socket,
      "messageQueued",
      { position, runId: `run-${turnId}`, lifecycle: { turnId, clientMessageId }, ...extra },
      sequence,
    )
  }

  it("mirrors T3's queue from messageQueued and drops a message once a turn takes it", async () => {
    const { session, socket } = await runningTurn()
    const changes: string[][] = []
    session.on("queueChange", ({ queue }) =>
      changes.push(queue.map((item) => `${item.text}@${item.position}`)),
    )
    const second = session.send("Second")!
    const third = session.send("Third")!
    await vi.waitFor(() => expect(socket.sent).toHaveLength(3))
    // The admission names no position: the message is not in T3's queue.
    queued(socket, second, "turn-2", null, 2)
    expect(session.queue).toEqual([])

    queued(socket, second, "turn-2", 1, 3, { text: "Second", queueHeld: false })
    queued(socket, third, "turn-3", 2, 4, { text: "Third" })
    expect(session.queue).toEqual([
      {
        id: second,
        text: "Second",
        createdAt: 1,
        position: 1,
        queueHeld: false,
        sequence: 3,
        turnId: "turn-2",
      },
      { id: third, text: "Third", createdAt: 1, position: 2, sequence: 4, turnId: "turn-3" },
    ])

    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 5)
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: second } }, 6)
    queued(socket, third, "turn-3", 1, 7, { text: "Third" })
    frame(
      socket,
      "steer",
      { messageId: "m-3", text: "Third", lifecycle: { turnId: "turn-2", clientMessageId: third } },
      8,
    )
    expect(session.queue).toEqual([])
    expect(changes).toEqual([["Second@1"], ["Second@1", "Third@2"], ["Third@2"], ["Third@1"], []])
  })

  it("takes a message out with queued-run.cancel and leaves the running turn alone when it ends", async () => {
    const { session, first, socket } = await runningTurn()
    const errors: string[] = []
    session.on("error", ({ error }) => errors.push(error))
    const waiting = session.sendAndWait("Later")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    const id = idOf(socket.sent[1])
    queued(socket, id, "turn-2", 1, 2, { text: "Later" })

    session.removeQueueItem(id)
    expect(socket.sent.at(-1)).toEqual({ type: "queued-run.cancel", clientMessageId: id })
    // T3 drops the run before it started: the box ends it with a terminal of its own.
    frame(
      socket,
      "error",
      {
        message: "The message was dropped before it ran",
        lifecycle: { turnId: "turn-2", terminal: true, sessionIdle: true },
      },
      3,
    )
    await expect(waiting).rejects.toThrow("The message was dropped before it ran")
    expect(session.queue).toEqual([])
    expect(session.status).toBe("streaming")
    expect(errors).toEqual(["The message was dropped before it ran"])

    frame(socket, "textDelta", { text: "Still here", lifecycle: { turnId: "turn-1" } }, 4)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 5)
    await expect(first).resolves.toMatchObject({ content: "Still here" })
    // The session is not left waiting for a turn the cancelled message would have had.
    const next = session.sendAndWait("Next")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(4))
    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-3", clientMessageId: idOf(socket.sent[3]) } },
      6,
    )
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-3" } }, 7)
    await expect(next).resolves.toMatchObject({ reason: "stop" })
  })

  // The box takes a cancelled message out of the queue with a `messageQueued` of no position and
  // `cancelled: true`, and no terminal: the running turn goes on.
  it("takes a cancelled message out of the queue and rejects only its own sendAndWait", async () => {
    const { session, first, socket } = await runningTurn()
    const errors: string[] = []
    session.on("error", ({ error }) => errors.push(error))
    const waiting = session.sendAndWait("Later")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    const id = idOf(socket.sent[1])
    queued(socket, id, "turn-4", 1, 2, { text: "Later", clientMessageId: id })
    session.removeQueueItem(id)
    queued(socket, id, "turn-4", null, 3, { cancelled: true, clientMessageId: id })
    await expect(waiting).rejects.toThrow("The queued Agent message was cancelled.")
    expect(session.queue).toEqual([])
    expect(session.status).toBe("streaming")
    expect(errors).toEqual([])
    frame(socket, "textDelta", { text: "Still here", lifecycle: { turnId: "turn-1" } }, 4)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 5)
    await expect(first).resolves.toMatchObject({ content: "Still here", reason: "stop" })
  })

  // The opening message of this session, queued behind a turn another client opened.
  it("keeps the turn when the box refuses a cancel of the opening message in the queue", async () => {
    const { session } = openSession()
    const errors: string[] = []
    session.on("error", ({ code, error }) => errors.push(`${code}:${error}`))
    const answer = session.sendAndWait("Count birds")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    const id = idOf(socket.sent[0])
    queued(socket, id, "turn-2", 1, 2, { text: "Count birds", clientMessageId: id })
    expect(session.queue.map((item) => item.id)).toEqual([id])

    session.removeQueueItem(id)
    frame(socket, "error", {
      code: "INVALID_MESSAGE",
      message: "The message is already running",
      command: "queued-run.cancel",
      clientMessageId: id,
    })
    expect(errors).toEqual(["INVALID_MESSAGE:The message is already running"])
    expect(session.status).toBe("streaming")
    expect(session.queue.map((item) => item.id)).toEqual([id])

    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: id } }, 3)
    frame(socket, "textDelta", { text: "Seven", lifecycle: { turnId: "turn-2" } }, 4)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 5)
    await expect(answer).resolves.toMatchObject({ content: "Seven", reason: "stop" })
  })

  // As in T3: cancelling a queued run only takes it out, the next queued run goes on, and nothing
  // else ends. Here every message is this session's, queued behind a turn another client opened.
  it("takes only the opening message out when it is cancelled and follows the next queued one", async () => {
    const { session } = openSession()
    const ends: string[] = []
    session.on("turnEnd", ({ content }) => ends.push(content))
    const opening = session.sendAndWait("Count birds")
    const second = session.sendAndWait("Count cats")
    const third = session.sendAndWait("Count dogs")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(3))
    const socket = BoxSocket.instances.at(-1)!
    const [a, b, c] = socket.sent.map(idOf)
    frame(socket, "textDelta", { text: "Other tab", lifecycle: { turnId: "turn-1" } }, 1)
    queued(socket, a!, "turn-2", 1, 2, { text: "Count birds", clientMessageId: a })
    queued(socket, b!, "turn-3", 2, 3, { text: "Count cats", clientMessageId: b })
    queued(socket, c!, "turn-4", 3, 4, { text: "Count dogs", clientMessageId: c })

    session.removeQueueItem(a!)
    queued(socket, a!, "turn-2", null, 5, { cancelled: true, clientMessageId: a })
    await expect(opening).rejects.toThrow("The queued Agent message was cancelled.")
    expect(session.queue.map((item) => item.id)).toEqual([b, c])
    expect(session.status).toBe("streaming")
    expect(ends).toEqual([])

    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 6)
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-3", clientMessageId: b } }, 7)
    frame(socket, "textDelta", { text: "Four cats", lifecycle: { turnId: "turn-3" } }, 8)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-3" } }, 9)
    await expect(second).resolves.toMatchObject({ content: "Four cats", turnId: "turn-3" })
    expect(ends).toEqual(["Four cats"])
    expect(session.queue.map((item) => item.id)).toEqual([c])

    frame(socket, "stepStart", { lifecycle: { turnId: "turn-4", clientMessageId: c } }, 10)
    frame(socket, "textDelta", { text: "Two dogs", lifecycle: { turnId: "turn-4" } }, 11)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-4" } }, 12)
    await expect(third).resolves.toMatchObject({ content: "Two dogs", turnId: "turn-4" })
    expect(ends).toEqual(["Four cats", "Two dogs"])
  })

  it("goes back to idle, with no turn end, when the cancelled opening message was all it waited for", async () => {
    const { session } = openSession()
    const ends = vi.fn()
    session.on("turnEnd", ends)
    const answer = session.sendAndWait("Count birds")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    const id = idOf(socket.sent[0])
    queued(socket, id, "turn-2", 1, 2, { text: "Count birds", clientMessageId: id })
    queued(socket, id, "turn-2", null, 3, { cancelled: true, clientMessageId: id })
    await expect(answer).rejects.toThrow("The queued Agent message was cancelled.")
    expect(session.queue).toEqual([])
    expect(session.status).toBe("idle")
    expect(ends).not.toHaveBeenCalled()
  })

  // After a replay the box sends the current queue and subagents again, each a copy of the line
  // that said it last, with that line's sequence (FRAMES-CONTRACT 7): state, not new steps.
  it("takes the state the box repeats after a replay as what it already holds", async () => {
    const { session, socket } = await runningTurn()
    const queueChanges = vi.fn()
    const subagents = vi.fn()
    session.on("queueChange", queueChanges)
    session.on("subagent", subagents)
    const update = { toolId: "tool-9", subagentId: "sub-1", status: "running" }
    queued(socket, "other-1", "turn-8", 1, 2, { text: "Queued" })
    frame(socket, "subagentUpdate", update, 3)
    frame(socket, "replayComplete", { lastSequence: 3 })
    queued(socket, "other-1", "turn-8", 1, 2, { text: "Queued" })
    frame(socket, "subagentUpdate", update, 3)

    expect(queueChanges).toHaveBeenCalledOnce()
    expect(subagents).toHaveBeenCalledOnce()
    expect(session.queue.map((item) => item.id)).toEqual(["other-1"])
    expect(session.subagents).toHaveLength(1)
  })

  it("edits with queued-run.edit and clears with one cancel per queued message", async () => {
    const { session, socket } = await runningTurn()
    queued(socket, "other-1", "turn-8", 1, 2, { text: "From another tab" })
    queued(socket, "other-2", "turn-9", 2, 3, { text: "Also queued" })

    // The box refuses a command for a message it cannot take out (not in T3's queue yet, or
    // running): the refusal goes to this client only and the message stays.
    session.removeQueueItem("other-2")
    frame(socket, "error", {
      code: "INVALID_MESSAGE",
      message: "The message is not in the queue",
      command: "queued-run.cancel",
      clientMessageId: "other-2",
    })
    expect(session.queue.map((item) => item.id)).toEqual(["other-1", "other-2"])
    expect(session.status).toBe("streaming")

    session.editQueueItem("other-1", "Edited")
    expect(socket.sent.at(-1)).toEqual({
      type: "queued-run.edit",
      clientMessageId: "other-1",
      text: "Edited",
    })
    queued(socket, "other-1", "turn-8", 1, 4, { text: "Edited" })
    expect(session.queue.map((item) => item.text)).toEqual(["Edited", "Also queued"])

    session.clearQueue()
    expect(socket.sent.slice(-2)).toEqual([
      { type: "queued-run.cancel", clientMessageId: "other-1" },
      { type: "queued-run.cancel", clientMessageId: "other-2" },
    ])
  })
})

// The box ends what it sends a connection (hello, replay, queue and subagents) with `stateSent`,
// a frame of its own to this client, out of its log (mitra-sandbox).
describe("Agent box state on open", () => {
  function openExisting(
    channel: AgentTasksModule["channel"] = undefined,
    eventSource: AgentTaskEventSource = { open: async () => ({ close: () => undefined }) },
  ) {
    const tasks = {
      list: vi.fn(async () => EMPTY),
      get: vi.fn(async () => TASK),
      create: vi.fn(async () => TASK),
      rename: vi.fn(async () => TASK),
      archive: vi.fn(async () => undefined),
      sendInput: vi.fn<AgentTasksModule["sendInput"]>(async () => undefined),
      listMessages: vi.fn(async () => EMPTY),
      channel:
        channel ??
        vi.fn(async () => ({
          wsUrl: "wss://3773-box1.e2b.app/api/mitra/chat/ws?grant=g",
          lastSequence: 0,
        })),
    }
    const manager = createAgentTaskSessionManager({
      tasks,
      eventSource,
      directChannel: {
        apiUrl: "https://api.mitralab.ai",
        WebSocket: BoxSocket as unknown as AgentWebSocketConstructor,
      },
    })
    const session = manager.session({ taskId: "task-1" })
    const statuses: string[] = []
    const raw: string[] = []
    session.on("statusChange", ({ status }) => statuses.push(status))
    session.on("raw", (event) => raw.push(event.type))
    return { session, tasks, statuses, raw }
  }

  function queued(socket: BoxSocket, id: string, position: number, sequence: number) {
    frame(
      socket,
      "messageQueued",
      { position, text: id, clientMessageId: id, lifecycle: { turnId: `turn-${id}` } },
      sequence,
    )
  }

  async function openedSocket(count = 1): Promise<BoxSocket> {
    await vi.waitFor(() => expect(BoxSocket.instances[count - 1]?.readyState).toBe(1))
    return BoxSocket.instances[count - 1]!
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it("goes idle with the queue and the subagents the box holds, once its state is sent", async () => {
    const { session, statuses, raw } = openExisting()
    let atIdle: { queue: string[]; subagents: number } | undefined
    session.on("statusChange", ({ status }) => {
      if (status === "idle") {
        atIdle = {
          queue: session.queue.map((item) => item.id),
          subagents: session.subagents.length,
        }
      }
    })
    const socket = await openedSocket()
    frame(socket, "hello", { threadId: "thread-1", lastSequence: 3 })
    queued(socket, "q-1", 1, 1)
    queued(socket, "q-2", 2, 2)
    frame(socket, "subagentUpdate", { toolId: "tool-9", subagentId: "sub-1", status: "running" }, 3)
    await Promise.resolve()
    expect(session.status).toBe("opening")

    frame(socket, "stateSent", {})
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    expect(atIdle).toEqual({ queue: ["q-1", "q-2"], subagents: 1 })
    expect(statuses).toEqual(["idle"])
    expect(raw).not.toContain("stateSent")
    session.close()
  })

  it("holds a send made while it opens until the box's state is sent", async () => {
    const { session } = openExisting()
    session.send("hi")
    const socket = await openedSocket()
    frame(socket, "hello", { threadId: "thread-1", lastSequence: 0 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(socket.sent).toEqual([])

    frame(socket, "stateSent", {})
    await vi.waitFor(() => expect(socket.sent).toHaveLength(1))
    session.close()
  })

  // The box sends a running turn's `stepStart` before the queue (Crew, dev: 2 of 3 opens showed
  // `streaming` with an empty queue).
  function runningTurnState(socket: BoxSocket) {
    frame(socket, "hello", { threadId: "thread-1", lastSequence: 3 })
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-1", clientMessageId: "other" } }, 1)
    queued(socket, "q-1", 1, 2)
    queued(socket, "q-2", 2, 3)
  }

  function seen(session: ReturnType<typeof openExisting>["session"]) {
    const events: string[] = []
    const queue = () => session.queue.map((item) => item.id).join(",")
    session.on("statusChange", ({ status }) => events.push(`${status}:${queue()}`))
    session.on("turnStart", () => events.push(`turnStart:${queue()}`))
    return events
  }

  it("goes streaming with a running turn only with the queue the box sent after its stepStart", async () => {
    const { session } = openExisting()
    const events = seen(session)
    const socket = await openedSocket()
    runningTurnState(socket)
    await Promise.resolve()
    expect(events).toEqual([])

    frame(socket, "stateSent", {})
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events).toEqual(["streaming:q-1,q-2", "turnStart:q-1,q-2"])
    expect(session.status).toBe("streaming")
    session.close()
  })

  it("goes streaming with the queue after the short wait when the box never says its state is sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session } = openExisting()
    const events = seen(session)
    for (let i = 0; i < 10 && BoxSocket.instances[0]?.readyState !== 1; i += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    runningTurnState(BoxSocket.instances[0]!)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(events).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(["streaming:q-1,q-2", "turnStart:q-1,q-2"])
    session.close()
  })

  it("emits nothing of a running turn held for the box's state once the session closes", async () => {
    const { session, statuses } = openExisting()
    const events = seen(session)
    const socket = await openedSocket()
    runningTurnState(socket)
    session.close()
    frame(socket, "stateSent", {})
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The close's own status goes out; the held `streaming` and `turnStart` never do.
    expect(events).toEqual(["closed:q-1,q-2"])
    expect(statuses).toEqual(["closed"])
  })

  it("tells a message sent during an open whose channel never answers that it is delayed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session } = openExisting(vi.fn(() => new Promise<never>(() => undefined)))
    const deliveries: string[] = []
    session.on("delivery", ({ state }) => deliveries.push(state))
    await vi.advanceTimersByTimeAsync(0)
    session.send("Hello")
    await vi.advanceTimersByTimeAsync(20_000)

    expect(session.status).toBe("opening")
    expect(deliveries).toEqual(["delayed"])
    session.close()
  })

  it("tells a declined channel while the stream it falls back to is still opening", async () => {
    const { session, raw } = openExisting(
      vi.fn(async () => null),
      { open: () => new Promise<never>(() => undefined) },
    )
    await vi.waitFor(() => expect(raw).toEqual(["channelDeclined"]))
    expect(session.status).toBe("opening")
    session.close()
  })

  it("lets out what it held before the error of an open that fails, then the error", async () => {
    const failing: AgentTaskEventSource = {
      open: async (_taskId, observer) => {
        observer.onEvent({
          type: "stepStart",
          payload: { lifecycle: { turnId: "turn-1" } },
          timestamp: 1,
          sequence: 1,
        })
        throw new Error("stream refused")
      },
    }
    const { session, raw } = openExisting(
      vi.fn(async () => null),
      failing,
    )
    const events: string[] = []
    session.on("statusChange", ({ status }) => events.push(`status:${status}`))
    session.on("turnStart", () => events.push("turnStart"))
    session.on("error", ({ error }) => events.push(`error:${error}`))
    session.on("raw", (event) => events.push(`raw:${event.type}`))
    await vi.waitFor(() => expect(session.status).toBe("error"))

    expect(events).toEqual([
      // A declined channel is told when it happens; what the stream said waits for the open.
      "raw:channelDeclined",
      "raw:stepStart",
      "status:streaming",
      "turnStart",
      "error:Failed to open Agent task: stream refused",
      "status:error",
    ])
    expect(raw).toEqual(["channelDeclined", "stepStart"])
  })

  it("goes idle as before after a short wait when the box never says its state is sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session, statuses } = openExisting()
    for (let i = 0; i < 10 && BoxSocket.instances[0]?.readyState !== 1; i += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    const socket = BoxSocket.instances[0]!
    frame(socket, "hello", { threadId: "thread-1", lastSequence: 0 })
    queued(socket, "q-1", 1, 1)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(session.status).toBe("opening")

    await vi.advanceTimersByTimeAsync(1)
    expect(session.status).toBe("idle")
    expect(statuses).toEqual(["idle"])
    expect(session.queue.map((item) => item.id)).toEqual(["q-1"])
    session.close()
  })

  it("does not wait on the Copilot's stream, which never sends the box's state", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session, raw } = openExisting(vi.fn(async () => null))
    for (let i = 0; i < 10 && session.status === "opening"; i += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(session.status).toBe("idle")
    expect(raw).toEqual(["channelDeclined"])
    expect(BoxSocket.instances).toHaveLength(0)
    session.close()
  })

  it("leaves nothing waiting when the session closes before the box's state", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session, statuses } = openExisting()
    for (let i = 0; i < 10 && BoxSocket.instances[0]?.readyState !== 1; i += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(session.status).toBe("opening")
    session.close()
    await vi.advanceTimersByTimeAsync(0)

    expect(vi.getTimerCount()).toBe(0)
    expect(statuses).toEqual(["closed"])
  })

  it("leaves nothing waiting when the box drops before its state", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { session, statuses } = openExisting()
    for (let i = 0; i < 10 && BoxSocket.instances[0]?.readyState !== 1; i += 1) {
      await vi.advanceTimersByTimeAsync(0)
    }
    BoxSocket.instances[0]!.onclose?.({ code: 1000 })
    await vi.advanceTimersByTimeAsync(0)

    expect(session.status).toBe("idle")
    expect(statuses).toEqual(["idle"])
    expect(vi.getTimerCount()).toBe(0)
    session.close()
  })

  it("drops on a reopen what left the queue while the channel was down, once the box's state is sent", async () => {
    const { session, raw } = openExisting()
    const first = await openedSocket()
    frame(first, "hello", { threadId: "thread-1", lastSequence: 0 })
    queued(first, "q-1", 1, 1)
    queued(first, "q-2", 2, 2)
    frame(first, "stateSent", {})
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    // The box retires the idle channel: nothing hears it until the next message.
    first.onclose?.({ code: 1000 })
    const changes: string[][] = []
    session.on("queueChange", ({ queue }) => changes.push(queue.map((item) => item.id)))

    session.send("Next")
    const second = await openedSocket(2)
    // The message is not held for the box's state.
    await vi.waitFor(() => expect(second.sent).toHaveLength(1))
    frame(second, "hello", { threadId: "thread-1", lastSequence: 4 })
    // q-1 ran while nobody listened; q-2 is still queued, said again with its old sequence.
    queued(second, "q-2", 1, 2)
    expect(changes).toEqual([])
    frame(second, "stateSent", {})

    expect(session.queue.map((item) => item.id)).toEqual(["q-2"])
    expect(changes).toEqual([["q-2"]])
    frame(second, "stateSent", {})
    expect(changes).toHaveLength(1)
    expect(raw).not.toContain("stateSent")
    session.close()
  })

  it("keeps the queue as it is on a reopen when the box never says its state is sent", async () => {
    const { session } = openExisting()
    const first = await openedSocket()
    queued(first, "q-1", 1, 1)
    frame(first, "stateSent", {})
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    first.onclose?.({ code: 1000 })

    session.send("Next")
    const second = await openedSocket(2)
    await vi.waitFor(() => expect(second.sent).toHaveLength(1))
    frame(second, "hello", { threadId: "thread-1", lastSequence: 4 })
    expect(session.queue.map((item) => item.id)).toEqual(["q-1"])
    session.close()
  })
})

// The box admits a message through the Copilot with a frame of its own and no workspace
// (agent-box-sidecar), so only the Copilot can bind one: a workspace the chat is not known to be
// bound to goes over POST /inputs, and the socket carries the rest.
describe("Agent workspace on the box channel", () => {
  function stepStart(socket: BoxSocket, sent: Record<string, unknown> | undefined, n: number) {
    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: `turn-${n}`, clientMessageId: idOf(sent) } },
      n * 10,
    )
  }

  function stepFinish(socket: BoxSocket, n: number) {
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: `turn-${n}` } }, n * 10 + 1)
  }

  it("keeps the socket for the workspace the chat was created with", async () => {
    const { session, tasks } = openSession(42)
    session.send("List the files", { agentType: "CODEX", workspaceId: "42" })
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))

    expect(tasks.create).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 42 }))
    const sent = BoxSocket.instances.at(-1)!.sent[0]
    expect(sent).toMatchObject({ type: "message", content: "List the files", agentType: "CODEX" })
    expect(sent).not.toHaveProperty("workspaceId")
    expect(tasks.sendInput).not.toHaveBeenCalled()
  })

  it("sends a padded workspace over the Copilot, which refuses it with 400", async () => {
    const { session, tasks } = openSession(42)
    const socket = await idleSocket(session)
    tasks.sendInput.mockRejectedValueOnce(
      Object.assign(new Error("Invalid workspace"), { status: 400, code: "INVALID_WORKSPACE_ID" }),
    )

    await expect(session.sendAndWait("padded", { workspaceId: " 42" })).rejects.toThrow(
      "Invalid workspace",
    )
    expect(tasks.sendInput).toHaveBeenCalledOnce()
    expect(tasks.sendInput.mock.calls[0]?.[1]).toMatchObject({
      content: "padded",
      workspaceId: " 42",
    })
    expect(socket.sent).toHaveLength(1)
  })

  it.each([
    [400, "INVALID_WORKSPACE_ID"],
    [403, "WORKSPACE_ACCESS_DENIED"],
    [409, "WORKSPACE_MISMATCH"],
  ])("does not remember a workspace the Copilot refused with %i", async (status, code) => {
    const { session, tasks } = openSession()
    tasks.sendInput.mockRejectedValueOnce(Object.assign(new Error("Refused"), { status, code }))
    const errors: unknown[] = []
    session.on("error", (error) => errors.push(error))

    await expect(session.sendAndWait("first", { workspaceId: 42 })).rejects.toThrow("Refused")
    expect(errors).not.toHaveLength(0)

    // Nothing waits for an echo after the refusal, so a plain message takes the socket again.
    const plain = session.sendAndWait("plain")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    expect(socket.sent[0]).toMatchObject({ type: "message", content: "plain" })
    expect(tasks.sendInput).toHaveBeenCalledOnce()
    stepStart(socket, socket.sent[0], 1)
    stepFinish(socket, 1)
    await plain

    void session.sendAndWait("again", { workspaceId: 42 }).catch(() => undefined)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls[1]?.[1]).toMatchObject({ content: "again", workspaceId: 42 })
    expect(socket.sent).toHaveLength(1)
  })

  it("keeps the same workspace on the Copilot until the box echoes the message that bound it", async () => {
    // The Copilot answers 202 once it listed the message, before the box took it: a second one on
    // the socket could pass it.
    const { session, tasks } = openSession()
    const first = session.sendAndWait("first")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    stepStart(socket, socket.sent[0], 1)
    stepFinish(socket, 1)
    await first

    const bind = session.sendAndWait("bind", { workspaceId: 42 })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(tasks.sendInput.mock.calls[0]).toEqual([
      "task-1",
      { type: "message", content: "bind", workspaceId: 42, clientMessageId: expect.any(String) },
    ])
    session.send("before the echo", { mode: "queue", workspaceId: 42 })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls[1]?.[1]).toMatchObject({
      content: "before the echo",
      workspaceId: 42,
    })
    expect(socket.sent).toHaveLength(1)

    const bindId = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    const nextId = (tasks.sendInput.mock.calls[1]![1] as Record<string, unknown>).clientMessageId
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: bindId } }, 20)
    frame(
      socket,
      "messageQueued",
      {
        position: 1,
        text: "before the echo",
        lifecycle: { turnId: "turn-3", clientMessageId: nextId },
      },
      21,
    )
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 22)
    await bind
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-3", clientMessageId: nextId } }, 23)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-3" } }, 24)
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    session.send("after the echo", { workspaceId: 42 })
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ content: "after the echo" })
    expect(socket.sent[1]).not.toHaveProperty("workspaceId")
    expect(tasks.sendInput).toHaveBeenCalledTimes(2)
  })

  it("waits for the box's own stepStart for a message sent to bind its workspace", async () => {
    const { session, tasks } = openSession()
    const first = session.sendAndWait("first")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    stepStart(socket, socket.sent[0], 1)
    stepFinish(socket, 1)
    await first

    let settled = false
    const mine = session.sendAndWait("mine", { workspaceId: 42 }).finally(() => {
      settled = true
    })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    const id = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    // Another tab's turn starts first: the HTTP 200 and its stepStart answer none of this message.
    frame(
      socket,
      "stepStart",
      { lifecycle: { turnId: "turn-x", clientMessageId: "other-tab" } },
      20,
    )
    frame(socket, "textDelta", { text: "Other", lifecycle: { turnId: "turn-x" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-x" } }, 21)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)

    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: id } }, 30)
    frame(socket, "textDelta", { text: "Mine", lifecycle: { turnId: "turn-2" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 31)
    await expect(mine).resolves.toMatchObject({ content: "Mine", reason: "stop" })
  })

  it("steers a message with a new workspace through the Copilot and follows the box's steer", async () => {
    const { session, tasks, first, socket } = await runningTurn()
    const steer = session.sendAndWait("Also birds", { agentType: "CODEX", workspaceId: "42" })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    // The Copilot restarts the live session for another model, so the model is dropped.
    expect(tasks.sendInput.mock.calls[0]).toEqual([
      "task-1",
      {
        type: "message",
        content: "Also birds",
        workspaceId: "42",
        clientMessageId: expect.any(String),
      },
    ])
    expect(socket.sent).toHaveLength(1)
    const id = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    frame(socket, "messageQueued", {
      position: null,
      lifecycle: { turnId: "turn-1", clientMessageId: id },
    })
    frame(
      socket,
      "steer",
      {
        messageId: "msg-2",
        text: "Also birds",
        lifecycle: { turnId: "turn-1", clientMessageId: id },
      },
      2,
    )
    frame(socket, "textDelta", { text: "Birds", lifecycle: { turnId: "turn-1" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 3)

    const [firstResult, steerResult] = await Promise.all([first, steer])
    expect(steerResult).toBe(firstResult)
    expect(firstResult.content).toBe("Birds")
  })

  it("gives a queued message with a new workspace its own turn, not the running one", async () => {
    const { session, tasks, first, socket } = await runningTurn()
    let settled = false
    const queued = session
      .sendAndWait("Also cats", { mode: "queue", workspaceId: 42 })
      .finally(() => {
        settled = true
      })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    const body = tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>
    expect(body).toMatchObject({ content: "Also cats", mode: "queue", workspaceId: 42 })
    const id = body.clientMessageId
    frame(
      socket,
      "messageQueued",
      { position: 1, text: "Also cats", lifecycle: { turnId: "turn-2", clientMessageId: id } },
      2,
    )
    frame(socket, "textDelta", { text: "Lions", lifecycle: { turnId: "turn-1" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 3)
    await expect(first).resolves.toMatchObject({ content: "Lions" })
    expect(settled).toBe(false)

    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: id } }, 4)
    frame(socket, "textDelta", { text: "Cats", lifecycle: { turnId: "turn-2" } })
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 5)
    await expect(queued).resolves.toMatchObject({ content: "Cats", reason: "stop" })
  })

  it("sends the first workspace of a session opened by task id through the Copilot once", async () => {
    const tasks = {
      list: vi.fn(async () => EMPTY),
      get: vi.fn(async () => TASK),
      create: vi.fn(async () => TASK),
      rename: vi.fn(async () => TASK),
      archive: vi.fn(async () => undefined),
      sendInput: vi.fn<AgentTasksModule["sendInput"]>(async () => undefined),
      listMessages: vi.fn(async () => EMPTY),
      channel: vi.fn(async () => ({
        wsUrl: "wss://3773-box1.e2b.app/api/mitra/chat/ws?grant=g",
        lastSequence: 0,
      })),
    }
    const manager = createAgentTaskSessionManager({
      tasks,
      eventSource: { open: async () => ({ close: () => undefined }) },
      directChannel: {
        apiUrl: "https://api.mitralab.ai",
        WebSocket: BoxSocket as unknown as AgentWebSocketConstructor,
      },
    })
    const session = manager.session({ taskId: "task-1" })
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.readyState).toBe(1))
    const socket = BoxSocket.instances.at(-1)!
    frame(socket, "stateSent", {})
    await vi.waitFor(() => expect(session.status).toBe("idle"))
    const messages = () => socket.sent.filter((sent) => sent.type === "message")

    const bound = session.sendAndWait("bind", { workspaceId: 42 })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    expect(tasks.sendInput.mock.calls[0]?.[1]).toMatchObject({ content: "bind", workspaceId: 42 })
    expect(messages()).toHaveLength(0)
    const id = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-1", clientMessageId: id } }, 10)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-1" } }, 11)
    await bound

    session.send("again", { workspaceId: 42 })
    await vi.waitFor(() => expect(messages()).toHaveLength(1))
    expect(messages()[0]).not.toHaveProperty("workspaceId")
    expect(tasks.sendInput).toHaveBeenCalledOnce()
  })

  async function idleSocket(session: ReturnType<typeof openSession>["session"]) {
    const first = session.sendAndWait("first")
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))
    const socket = BoxSocket.instances.at(-1)!
    stepStart(socket, socket.sent[0], 1)
    stepFinish(socket, 1)
    await first
    return socket
  }

  it("sends every message through the Copilot while a bind still waits for the box", async () => {
    const { session, tasks } = openSession()
    const socket = await idleSocket(session)

    const bind = session.sendAndWait("bind", { workspaceId: 42 })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    session.send("b", { mode: "queue" })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls[1]?.[1]).toMatchObject({ content: "b", mode: "queue" })
    expect(tasks.sendInput.mock.calls[1]?.[1]).not.toHaveProperty("workspaceId")
    expect(socket.sent).toHaveLength(1)

    const bindId = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    const bId = (tasks.sendInput.mock.calls[1]![1] as Record<string, unknown>).clientMessageId
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-2", clientMessageId: bindId } }, 20)
    frame(
      socket,
      "messageQueued",
      { position: 1, text: "b", lifecycle: { turnId: "turn-3", clientMessageId: bId } },
      21,
    )
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-2" } }, 22)
    await bind
    frame(socket, "stepStart", { lifecycle: { turnId: "turn-3", clientMessageId: bId } }, 23)
    frame(socket, "stepFinish", { reason: "stop", lifecycle: { turnId: "turn-3" } }, 24)
    await vi.waitFor(() => expect(session.status).toBe("idle"))

    session.send("c")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ content: "c" })
    expect(tasks.sendInput).toHaveBeenCalledTimes(2)
  })

  it("does not remember a workspace whose message the box refused on the channel", async () => {
    const { session, tasks } = openSession()
    const socket = await idleSocket(session)

    const bind = session.sendAndWait("bind", { workspaceId: 42 })
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledOnce())
    const id = (tasks.sendInput.mock.calls[0]![1] as Record<string, unknown>).clientMessageId
    frame(socket, "error", { code: "NOT_ADMITTED", message: "Not admitted", clientMessageId: id })
    await expect(bind).rejects.toThrow()

    const plain = session.sendAndWait("plain")
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2))
    expect(socket.sent[1]).toMatchObject({ type: "message", content: "plain" })
    expect(tasks.sendInput).toHaveBeenCalledOnce()
    stepStart(socket, socket.sent[1], 3)
    stepFinish(socket, 3)
    await plain

    void session.sendAndWait("again", { workspaceId: 42 }).catch(() => undefined)
    await vi.waitFor(() => expect(tasks.sendInput).toHaveBeenCalledTimes(2))
    expect(tasks.sendInput.mock.calls[1]?.[1]).toMatchObject({ content: "again", workspaceId: 42 })
    expect(socket.sent).toHaveLength(2)
  })

  it("treats a null workspace as none, on creation and on the message", async () => {
    const { session, tasks } = openSession(null as unknown as number)
    session.send("hello", { workspaceId: null as unknown as number })
    await vi.waitFor(() => expect(BoxSocket.instances.at(-1)?.sent).toHaveLength(1))

    expect((tasks.create.mock.calls[0] as unknown[])[0]).not.toHaveProperty("workspaceId")
    expect(tasks.create.mock.calls).toHaveLength(1)
    const sent = BoxSocket.instances.at(-1)!.sent[0]
    expect(sent).toMatchObject({ type: "message", content: "hello" })
    expect(sent).not.toHaveProperty("workspaceId")
    expect(tasks.sendInput).not.toHaveBeenCalled()
  })
})
