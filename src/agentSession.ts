import {
  AgentDirectChannel,
  isSubagentFrame,
  lostTurnFrame,
  newClientMessageId,
  sleep,
  type AgentDirectChannelOptions,
  type ReplayingConnection,
} from "./agentChannel"
import { AgentTaskTurnError, SEALED_TURN_UNSUPPORTED } from "./agentTurnError"
import type { AgentTasksModule } from "./modules/agentTasks"
import {
  agentTurnCompactionOf,
  agentTurnCompactionsOf,
  agentTurnUsageOf,
  expectCredentialUsage,
} from "./response"
import type {
  AgentCredentialScope,
  AgentMessage,
  AgentSubagentFrame,
  AgentTask,
  AgentTaskEvent,
  AgentTaskInput,
  AgentTaskRuntime,
  AgentTurnCompaction,
  AgentTurnUsage,
  CopilotProvider,
  CredentialUsage,
  Page,
} from "./types"

export { AgentTaskTurnError }

const CANCEL_SAFETY_MS = 10_000
const DELIVERY_DELAY_MS = 20_000
// Each read back to a turn's start is a trip to the Copilot: a very long turn stops here with its
// start missing, and the next `loadOlder` goes on from the oldest row it brought.
const MAX_TURN_START_READS = 10
const RECONCILE_DELAY_MS = 1_000
// A running turn's channel is reopened on every drop: at once, then 1, 2, 4... s up to this.
const RECONNECT_BASE_DELAY_MS = 1_000
const MAX_RECONNECT_DELAY_MS = 30_000
// A box older than the `stateSent` frame never says its state is over: the open stops waiting
// for it after this and goes on as it did before the frame existed.
const BOX_STATE_TIMEOUT_MS = 2_000

function neverSentError(): Error {
  return new Error(
    "Agent prompt was never sent: the session closed while it waited for the network.",
  )
}

// What an open waiting on the box's state never holds: the open itself has no deadline, and a
// message's `delivery` clock, an error and a declined channel are told when they happen.
function passesHold(event: string, payload: unknown): boolean {
  if (event === "delivery" || event === "error") return true
  return event === "raw" && (payload as AgentTaskEvent).type === "channelDeclined"
}
// Every read of the chat's history counts only the chat's own rows, and the subagent's rows of the
// same stretch come with them: counted, they filled the newest page and the chat opened empty
// (Crew, 0.3.10: 47 of 50 rows). A Copilot that ignores `count` counts every row, as in 0.3.11.
const HISTORY = {
  sort: "createdAt,desc",
  kinds: "all",
  include: "plan",
  count: "root",
} as const
// About 3 s at the poll interval: the Copilot writes the closing row right after the terminal.
const ENDED_POLLS_BEFORE_NEWEST = 3
const TURN_TAIL_TYPES: ReadonlySet<string> = new Set([
  "textDelta",
  "textChunk",
  "thinking",
  "toolCall",
  "toolResult",
  "stepFinish",
])
// The box's state as it is now, which it also sends first on a redial at the log's current
// sequence: not a piece of the turn, so it neither moves nor meets the turn's replay mark.
const STATE_FRAME_TYPES: ReadonlySet<string> = new Set(["providerUsage", "backgroundTasks"])
const COPILOT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "message",
  "interrupt",
  "approval_response",
])

export interface AgentTaskEventObserver {
  onEvent(event: AgentTaskEvent): void
  onDisconnect(error?: unknown): void
}

export interface AgentTaskEventConnection {
  close(): void
}

/**
 * Streaming boundary implemented by concrete SDKs: the Copilot stream a chat falls back to when
 * its box offers no direct channel. The direct channel itself is Core's.
 */
export interface AgentTaskEventSource {
  open(
    taskId: string,
    observer: AgentTaskEventObserver,
    signal?: AbortSignal,
    transport?: AgentSessionTransport,
    historyCursor?: AgentHistoryCursor,
  ): Promise<AgentTaskEventConnection>
}

/**
 * How far the history the session loaded goes in the box log: the highest `sequence` of the
 * newest box log it holds. A chat opened with it gets the box's replay from there, so what the
 * history has not recorded yet still reaches the session.
 */
export interface AgentHistoryCursor {
  sequence: number
  boxLog?: number
}

export type AgentSessionTransport = "auto" | "websocket" | "http"

export interface NewAgentTaskSessionOptions {
  create: true
  agentType: string
  title?: string
  agentId?: string
  reasoningEffort?: string
  userId?: string
  /**
   * The workspace whose included AI pays for the chat (UUID for the new Mitra, positive integer for
   * the old one). Omitted means the person's own rule. A chat on T3 can only be bound here, at
   * creation: the Copilot refuses the bind by message for it (409).
   */
  workspaceId?: string | number
  /** Runtime the task is born on. Omitted means the Copilot server default. */
  runtime?: AgentTaskRuntime
  /** Credential scope the task resolves against. Omitted means the Copilot server default. */
  scope?: AgentCredentialScope
  /**
   * How the session reaches the box the Copilot offers: `websocket` on its socket, `http` on its
   * HTTP routes, `auto` on the socket when available and HTTP otherwise. Without an offer the
   * session falls back to the event source.
   */
  transport?: AgentSessionTransport
}

export interface ExistingAgentTaskSessionOptions {
  taskId: string
  transport?: AgentSessionTransport
  /**
   * With the session open for this task in `error`, closes it and opens a new one, as a "try
   * again" does. A session in any other status is returned as is. Without it a failed session
   * keeps being returned until it is closed, so a screen that asks for the session on every
   * render does not reopen it in a loop.
   */
  reopen?: boolean
}

export type AgentTaskSessionOptions = NewAgentTaskSessionOptions | ExistingAgentTaskSessionOptions

export interface AgentSendOptions {
  agentType?: string
  reasoningEffort?: string
  /**
   * The workspace whose included AI pays for the chat (UUID for the new Mitra, positive integer for
   * the old one). The Copilot binds it to a chat that has none and refuses another one with 409.
   * Binding by message works only on a runner chat that has not started: the Copilot answers 409
   * for a T3 chat and for a chat that already has messages, and asking for the box channel may
   * move a chat to T3. A T3 chat names its workspace at creation (`NewAgentTaskSessionOptions`).
   * The box channel cannot carry it, so one this session does not know the chat is bound to goes
   * over `POST /inputs` even with the channel up, and the box answers it on the channel. Until that
   * answer every message of the session goes the same way; after it, the same workspace goes over
   * the channel, without the field. A refusal is not remembered. It is sent whenever set, not only
   * when truthy, so a bad value reaches the Copilot's 400; `null` counts as not set.
   */
  workspaceId?: string | number
  /**
   * With a turn running: with none, T3 decides as its composer does (into the running turn when the
   * provider takes a steer, in its queue otherwise); `steer` asks for the running turn, which T3
   * refuses while the turn is not running yet; `queue` waits in T3's queue, held by a Stop until
   * `resumeQueue`. With no turn running the message starts one.
   */
  mode?: "queue" | "steer"
  /**
   * The message is text from outside the chat (another agent's answer): its turn runs on the box
   * without writes, network or web search, with only the Mitra MCP, and the next turn is normal
   * again. It goes only to a box that announces `sealedTurns` on its hello. Without the box
   * channel (a box still booting, the Copilot's path) or with a box that does not announce it, the
   * message is refused with `AgentTaskTurnError` code `SEALED_TURN_UNSUPPORTED` and never runs
   * open. A message never steers across the seal: sealed during an open turn, or open during a
   * sealed turn, the box queues it behind that turn; sealed into a sealed turn it follows `mode`.
   */
  sealed?: boolean
  /**
   * The id to send the message with, in place of a new one: for a layer that held the message
   * before it reached the session and already showed the person this id. It must not have gone
   * out before, since the Copilot does not dedupe by it.
   */
  clientMessageId?: string
}

export interface AgentSendAndWaitOptions extends AgentSendOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

export type AgentTaskSessionStatus =
  "opening" | "idle" | "streaming" | "cancelled" | "error" | "closed"

/**
 * A message in T3's queue of the chat, as the box reports it: not taken into a turn yet. Any
 * client's message, not only this session's.
 */
/** One piece of work the provider keeps going in the background, as T3's roster names it. */
export interface AgentBackgroundTask {
  taskId: string
  /** `command`, `monitor`, `subagent` or `background_task`, as T3 names it. */
  kind: string
  description?: string
  /** The subagent's own thread, when it has one. */
  childThreadId?: string
}

export interface AgentQueueItem extends Omit<AgentSendOptions, "clientMessageId" | "sealed"> {
  /** The `clientMessageId` the message went out with: what `send` returned for it. */
  id: string
  text: string
  /** Epoch milliseconds of the box frame that first reported it in the queue. */
  createdAt: number
  /** Its place in T3's queue, as the box sent it. */
  position?: number
  /** T3 holds the queue: nothing in it runs until the hold is lifted. */
  queueHeld?: boolean
  /** The `sequence` of the last box frame that reported it. */
  sequence?: number
  /** The message's own turn id: the `id` of its history item. */
  turnId?: string
}

/** T3's subagent statuses; a status this version does not know comes through as it was sent. */
export type AgentSubagentStatus =
  "idle" | "pending" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted"

/** The last state the box reported for a subagent of the chat. */
export interface AgentSubagent {
  subagentId: string
  /** The tool call that spawned it: the `toolId` of its `tool` event. */
  toolId: string
  status: AgentSubagentStatus | (string & {})
  progress?: string
  /** Epoch milliseconds. */
  startedAt?: number
  /** Epoch milliseconds, once it settled. */
  endedAt?: number
  /** T3's thread for the subagent's own conversation, when the provider exposes one. */
  childThreadId?: string
}

/**
 * Where a piece of the conversation goes, as the box sent it on the frame: the same `sequence` and
 * `itemId` the history item of that piece carries. Absent when the frame did not carry it.
 */
export interface AgentPieceIdentity {
  /** The box log's sequence of the frame: the order of the conversation. */
  sequence?: number
  /** T3's id of the item the frame belongs to (one stretch of text, one tool, one subagent). */
  itemId?: string
  /** The `lifecycle.turnId` of the frame. */
  turnId?: string
}

/**
 * Background work that ended, as T3 reports it: what it was (`source.kind` as T3 sends it:
 * `background_command`, `background_task` with `work: "subagent"`, `monitor`...), how it ended (`outcome`: `completed`, `failed`, `cancelled`,
 * `updated` or `unknown`), the line T3 shows (`summary`) and, when T3 has it, `detail`. Values are
 * passed as they come, an unknown one included.
 */
export interface AgentNotification {
  source: { kind: string } & Record<string, unknown>
  outcome: string
  summary: string
  detail?: unknown
  itemId?: string
  [field: string]: unknown
}

/**
 * One step of the turn's list, as T3 has it: `status` `pending`, `running` or `completed`, and
 * `durationMs` once T3 timed a completed step. Values are passed as they come, an unknown one
 * included.
 */
export interface AgentPlanStep {
  id: string
  text: string
  status: string
  durationMs?: number
  [field: string]: unknown
}

/**
 * The turn's list of steps as it stands, T3's `todo_list` item: Claude's TodoWrite and tasks and
 * Codex's plan. Each update carries the whole list; the same `itemId` is the same list. `status`
 * is the item's own, as T3 sends it.
 */
export interface AgentPlan {
  planId: string | null
  steps: AgentPlanStep[]
  explanation?: string
  status: string | null
  itemId?: string
  [field: string]: unknown
}

export interface AgentToolEvent extends AgentPieceIdentity {
  tool: string
  /** The title the box gave the tool: a subagent's own name (its description), as T3 shows it. */
  title?: string
  toolId?: string
  /** On a tool a subagent called: the `toolId` of the tool call that spawned the subagent. */
  parentToolId?: string
  phase: "call" | "result"
  input?: unknown
  content?: unknown
  timestamp?: number
}

/**
 * What the Copilot recorded from the box for a history item, read as it came. Absent on items
 * written before the Copilot recorded them, or from a box that did not send them.
 */
export interface AgentTimelineItemIdentity {
  /** The box log's sequence of the item: the same number its live frame carried. */
  sequence?: number
  /** The box log's sequence of the item's last chunk, only when it came in more than one. */
  lastSequence?: number
  /** Which box log the sequence counts in: a box that came up without the log starts again. */
  boxLog?: number
  /** T3's id of the item: the `itemId` of its live frames. */
  itemId?: string
  /** Only on the item that closed a turn: the reason the box ended it with. */
  reason?: string
}

export type AgentTimelineItem =
  | ({
      id: string
      kind: "user" | "agent"
      text: string
      at: string
      /** Only on the `agent` item that closed a turn, when the Copilot recorded its usage. */
      usage?: AgentTurnUsage
      /** On a `user` item: the id `send` returned for that message. */
      clientMessageId?: string
      /** On a subagent's own text (a `SUBAGENT_TEXT` row): the tool call that spawned it. */
      parentToolId?: string
    } & AgentTimelineItemIdentity)
  | ({
      id: string
      /** A stretch of the agent's reasoning, as the box sent it: the `thinking` pieces of one item. */
      kind: "reasoning"
      text: string
      at: string
      /** On a subagent's own reasoning: the tool call that spawned the subagent. */
      parentToolId?: string
    } & AgentTimelineItemIdentity)
  | ({
      id: string
      /**
       * An approval T3 asked for (`APPROVAL` row) or a question it asked the person mid-turn
       * (`USER_INPUT_REQUEST` row): the payload of the box's `approval` or `user_input_request`
       * frame, as it came, the same that reached the session live as a `raw` event.
       */
      kind: "approval"
      payload: Record<string, unknown>
      at: string
      parentToolId?: string
    } & AgentTimelineItemIdentity)
  | ({
      id: string
      kind: "userInputRequest"
      payload: Record<string, unknown>
      at: string
      parentToolId?: string
    } & AgentTimelineItemIdentity)
  | ({
      id: string
      /**
       * Background work that ended (a command, a subagent, a monitor), the item T3 puts in the turn
       * the provider opens for it (`NOTIFICATION` row): `source`, `outcome`, `summary` and `detail`
       * as the live `notification` event carries them, and the box's frame as it came in `payload`.
       */
      kind: "notification"
      payload: Record<string, unknown>
      at: string
      parentToolId?: string
    } & Pick<AgentNotification, "source" | "outcome" | "summary" | "detail"> &
      AgentTimelineItemIdentity)
  | ({
      id: string
      /**
       * The turn's list of steps (`PLAN` row), one item per T3 item with its last state: `planId`,
       * `steps`, `explanation` and `status` as the live `plan` event carries them, and the box's
       * frame as it came in `payload`. Live, each update replaces the item in place.
       */
      kind: "plan"
      payload: Record<string, unknown>
      at: string
      parentToolId?: string
    } & Pick<AgentPlan, "planId" | "steps" | "explanation" | "status"> &
      AgentTimelineItemIdentity)
  | ({
      id: string
      kind: "tool"
      tool: AgentToolEvent
      at: string
      /** On the tool call that spawned a subagent: its last state, as the box's `subagentUpdate`. */
      subagent?: Partial<AgentSubagentFrame>
    } & AgentTimelineItemIdentity)

export interface AgentSubagentHistory {
  items: readonly AgentTimelineItem[]
  hasOlder: boolean
  /** The oldest row read, to pass as `before` for the page before this one; absent on none. */
  before?: string
}

export interface AgentTurnResult {
  task: AgentTask
  content: string
  reason: string
  /** What the turn consumed, from the box's `stepFinish`; absent when the turn reported none. */
  usage?: AgentTurnUsage
  /** The `sequence` of the box's `stepFinish` that ended the turn, when it carried one. */
  sequence?: number
  /** The `lifecycle.turnId` of that `stepFinish`. */
  turnId?: string
  /**
   * The times the provider compacted the context during the turn, oldest first, as the box listed
   * them on the frame that ended it; a subagent's own compactions are not among them. The session
   * always sets it, empty for a turn that compacted nothing, for a box that does not report it and
   * for a turn closed from the history. Optional so a result built by hand keeps compiling.
   */
  compactions?: AgentTurnCompaction[]
}

export interface AgentTaskSessionEventMap {
  statusChange: { status: AgentTaskSessionStatus }
  historyLoaded: { history: readonly AgentTimelineItem[] }
  taskCreated: { task: AgentTask }
  /**
   * A turn started. When the box's `stepStart` opened it, the fields it carried: the `text` and
   * `clientMessageId` of the message whose turn it is, and the frame's `sequence`, `itemId` and
   * `turnId`. The place to show that question, also when the history does not have it yet.
   */
  turnStart: { text?: string; clientMessageId?: string } & AgentPieceIdentity
  /**
   * On a subagent's own text, `parentToolId` is the tool call that spawned it. `itemDelta` is the
   * box frame's piece of its item: the same as `delta` except on the first piece of a text item
   * that follows another, where `delta` starts with the `"\n\n"` that 0.2.13 joined them with.
   */
  delta: {
    delta: string
    kind: "text" | "thinking"
    parentToolId?: string
    itemDelta?: string
  } & AgentPieceIdentity
  tool: AgentToolEvent
  workspace: { payload: unknown; timestamp: number; sequence?: number }
  turnEnd: AgentTurnResult
  /**
   * The prompt reached the server: the box admitted the turn on the direct channel, or the
   * Copilot accepted it over REST. From here the turn runs without this session, so a caller
   * that does not wait for the answer can close it or return.
   */
  accepted: Record<string, never>
  /**
   * A message this session sent did not reach the server within `deliveryDelayMs` of the send
   * (the network is down, or the server does not answer): `delayed`, then `sent` when it gets
   * there or `failed` when it cannot go, which also comes as `error`. Only a delayed message has
   * this event. A delayed message is not dropped and goes out once, so it must not be sent again:
   * the Copilot does not dedupe by `clientMessageId`, and a second send is a second message.
   */
  delivery: { clientMessageId: string; state: "delayed" | "sent" | "failed" }
  cancelled: Record<string, never>
  /** T3's queue of the chat changed: a message entered it, moved, or left it. */
  queueChange: { queue: readonly AgentQueueItem[] }
  /** The provider's background work changed: the roster as T3 shows it waiting. */
  backgroundTasks: { tasks: readonly AgentBackgroundTask[] }
  /** Background work ended: what it was, how it ended and T3's line for it. */
  notification: AgentNotification & AgentPieceIdentity
  /** The turn's list of steps changed: the whole list, as T3 shows it. */
  plan: AgentPlan & AgentPieceIdentity
  /**
   * The box took a message into the running turn at this point, with no turn of its own: the
   * place the app shows it in that turn. The turn's `turnEnd` answers it.
   */
  steered: {
    text: string
    messageId: string
    /** The steered message's own turn id: the `id` of its history item. */
    turnId?: string
    sequence?: number
    /** The id `send` returned for that message. */
    clientMessageId?: string
  }
  /** A subagent's status, progress or child thread changed. */
  subagent: AgentSubagent & { sequence?: number }
  /**
   * Text of a subagent's own thread. It also reaches `delta` and `content`, as in 0.2.13; this
   * event tells it apart from the parent's.
   */
  subagentDelta: {
    parentToolId: string
    delta: string
    kind: "text" | "thinking"
    itemDelta?: string
  } & AgentPieceIdentity
  /** A tool a subagent called, in its own thread. It also comes as `tool`, as in 0.2.13. */
  subagentTool: AgentToolEvent & { parentToolId: string }
  /**
   * `compactions` comes on the error that ended a turn, and there the session always sets it, as
   * on `turnEnd`: the list the box sent with the error, empty when it sent none. An error that
   * ended no turn (a refused steer, a failure to open or to send) has no such field.
   */
  error: { code?: string; error: string; sequence?: number; compactions?: AgentTurnCompaction[] }
  /**
   * The provider compacted the conversation's context. On a subagent's own thread, `parentToolId`
   * is the tool call that spawned it, and the compaction is not in the turn's `compactions`.
   */
  contextCompacted: AgentTurnCompaction & AgentPieceIdentity & { parentToolId?: string }
  /**
   * The subscription window the chat's harness reported during a turn. It comes only on the
   * direct channel of a business agent chat, and only when the turn runs on the person's or the
   * connection's own login; the Copilot stream a chat falls back to never carries it. The Copilot
   * keeps the last reading, which `agentCredentials.usage` reads with no chat open.
   */
  providerUsage: AgentProviderUsage
  raw: AgentTaskEvent
}

/** The same shape `agentCredentials.usage` answers with. */
export type AgentProviderUsage = CredentialUsage & {
  /**
   * The provider the reading is of, as `agentCredentials.providers()` names it in
   * `AgentReadyProvider.provider`. Absent from a box that does not send it.
   */
  provider?: CopilotProvider
}

export interface AgentTaskSession {
  readonly taskId: string | null
  readonly task: AgentTask | null
  readonly isNew: boolean
  readonly status: AgentTaskSessionStatus
  readonly history: readonly AgentTimelineItem[]
  readonly content: string
  /**
   * T3's queue of the chat as the box reports it, in the order it reported the messages. A
   * message leaves when it is taken into a turn, or when it ends before running.
   */
  readonly queue: readonly AgentQueueItem[]
  /** Every subagent the box reported on this session, in the order first seen. */
  readonly subagents: readonly AgentSubagent[]
  /**
   * Sends the message at once and returns the id it goes out with: the `clientMessageId` the box
   * echoes when it takes the message (in `steered`, in `queue` and in the history item of the
   * question). Undefined for a blank prompt, which is not sent.
   */
  send(prompt: string, options?: AgentSendOptions): string | undefined
  sendAndWait(prompt: string, options?: AgentSendAndWaitOptions): Promise<AgentTurnResult>
  cancel(): Promise<void>
  respondApproval(approved: boolean): void
  /** Answers T3's `user_input_request` (a `raw` event) on the box's direct channel. */
  respondUserInput(
    requestId: string,
    answers: Record<string, unknown>,
    attachmentsByQuestionId?: Record<string, unknown>,
  ): void
  loadHistory(options?: { limit?: number }): Promise<readonly AgentTimelineItem[]>
  /**
   * Whether the Copilot has rows older than the oldest row `history` holds, as the last page read
   * said. False until a history was loaded.
   */
  readonly hasOlder: boolean
  /**
   * Reads the page before the oldest row `history` holds, with `limit` or else the size
   * `loadHistory` used, and puts it before `history`, in the box's order. A page that starts in
   * the middle of a turn is read on back to the person's message that opened it, so `history`
   * never starts inside a turn. Resolves with the items it added (none when there is nothing
   * older) and emits `historyLoaded`. A read still running when `history` is replaced resolves
   * with nothing.
   */
  loadOlder(options?: { limit?: number }): Promise<readonly AgentTimelineItem[]>
  /**
   * Reads only the pieces of the subagent the tool call `toolId` spawned, which `history` also holds:
   * the newest `limit` rows (the Copilot's page size without it), or the ones before `before`.
   * Resolves with them in the box's order, whether there are older ones, and the `before` that
   * reads the page before this one.
   */
  loadSubagent(
    toolId: string,
    options?: { limit?: number; before?: string },
  ): Promise<AgentSubagentHistory>
  /** Changes the text of a queued message (T3's `queued-run.edit`); only the box channel takes it. */
  editQueueItem(id: string, text: string): void
  /** Takes a message out of the queue (T3's `queued-run.cancel`); only the box channel takes it. */
  removeQueueItem(id: string): void
  /** Takes every message in `queue` out, one `queued-run.cancel` each. */
  clearQueue(): void
  /**
   * Moves a queued message into the running turn (T3's `queued-message.promote-to-steer`); only the
   * box channel takes it. It leaves `queue` and enters the history where the turn takes it.
   */
  steerQueueItem(id: string): void
  /**
   * Lets the queue go on after a Stop held it (T3's `queue.resume`): T3's Stop ends the running
   * turn and holds what waits, each item with `queueHeld`. Only the box channel takes it.
   */
  resumeQueue(): void
  /**
   * The work the provider keeps going in the background as T3 shows it waiting (a background
   * command, a Monitor, a subagent), as the box last reported it. State, not history.
   */
  readonly backgroundTasks: readonly AgentBackgroundTask[]
  /** Stops one subagent and leaves the turn running (T3's `subagent.stop`). */
  stopSubagent(subagentId: string): void
  on<K extends keyof AgentTaskSessionEventMap>(
    event: K,
    handler: (payload: AgentTaskSessionEventMap[K]) => void,
  ): () => void
  close(): void
}

export interface AgentTaskSessionManager {
  session(options: AgentTaskSessionOptions): AgentTaskSession
}

export type AgentTasksWithSessions = AgentTasksModule & AgentTaskSessionManager

export interface AgentTaskSessionManagerOptions {
  tasks: AgentTasksModule
  eventSource: AgentTaskEventSource
  /** Where the box channel may live and how to dial it outside a browser. */
  directChannel?: AgentDirectChannelOptions
  /**
   * How long a message may take to reach the server before the session emits `delivery` with
   * `delayed`. 20 s by default: past a cold box, whose channel takes 5 to 10 s to open.
   */
  deliveryDelayMs?: number
  /**
   * Keeps a message whose request got no response at all (`fetch` rejected with a `TypeError`:
   * the network is down) before it reached the server, instead of failing it. Called once for
   * each message that hits such a failure, it returns that message's pace: called after every
   * such failure, with the task id and the error, it resolves true when the message should try
   * again and false to give up, which fails it as before. The signal aborts when the session
   * closes. Without it the message fails at the first such failure. The task's creation is not
   * asked again: the server may have created it, and a second create would be a second chat.
   */
  retryUnanswered?: () => AgentUnansweredRetry
}

/** One message's pace of retries; see `retryUnanswered`. */
export type AgentUnansweredRetry = (
  failure: { taskId: string; error: unknown },
  signal: AbortSignal,
) => Promise<boolean>

interface TurnWaiter {
  promise: Promise<AgentTurnResult>
  resolve(result: AgentTurnResult): void
  reject(error: unknown): void
  settled: boolean
  cleanup(): void
}

interface SteeredMessage {
  /** The id the message goes out with; the box echoes it on the `stepStart` that takes it. */
  clientMessageId: string
  waiter?: TurnWaiter
  taken: boolean
  /** The box put it in the provider's queue: accepted, answered by a turn of its own. */
  queued?: boolean
  /** The refusal the box sent naming this message, which its waiter rejects with. */
  refusal?: AgentTaskTurnError
  /**
   * Taken by the Copilot with no echo from the box in time: no admission waits for it any more,
   * so a refusal naming it is the only end it gets.
   */
  held?: boolean
}

// A reading that does not parse is dropped, not surfaced as an error: the meter is a side
// channel, and a box speaking a newer shape must not break the conversation.
function providerUsageOf(payload: Record<string, unknown> | null): AgentProviderUsage | null {
  if (!payload) return null
  try {
    const { harness, observedAt, status, windows } = expectCredentialUsage(payload, "providerUsage")
    const provider =
      typeof payload.provider === "string" && payload.provider ? payload.provider : null
    return { harness, observedAt, status, windows, ...(provider ? { provider } : {}) }
  } catch {
    return null
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error)
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined
  const candidate = error as { code?: unknown; details?: { code?: unknown; error_code?: unknown } }
  const code = candidate.code ?? candidate.details?.code ?? candidate.details?.error_code
  return typeof code === "string" ? code : undefined
}

// A typed refusal is the server's own sentence, shown as it came, so the box refusal and the
// Copilot's error answer read the same. A transport may keep that sentence in `message`, or wrap
// it and keep the parsed body in `details` or `body`. A network failure or timeout has no HTTP
// status and keeps the prefix that says what failed.
function refusalSentence(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || errorCode(error) === undefined) return undefined
  const candidate = error as { status?: unknown; details?: unknown; body?: unknown }
  const refused =
    error instanceof AgentTaskTurnError ||
    (typeof candidate.status === "number" && candidate.status >= 400)
  if (!refused) return undefined
  const sentence =
    asObject(candidate.details)?.message ?? asObject(candidate.body)?.message ?? errorMessage(error)
  return typeof sentence === "string" && sentence.trim() ? sentence : undefined
}

function reconnectDelayOf(attempt: number): number {
  if (attempt === 0) return 0
  return Math.min(RECONNECT_BASE_DELAY_MS * 2 ** (attempt - 1), MAX_RECONNECT_DELAY_MS)
}

// With no mode the box lets T3 decide, as it always did; queue and steer are asked on purpose.
function messageInput(prompt: string, options: AgentSendOptions): AgentTaskInput {
  return {
    type: "message",
    content: prompt,
    ...(options.agentType ? { agentType: options.agentType } : {}),
    ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options.workspaceId != null ? { workspaceId: options.workspaceId } : {}),
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.sealed ? { sealed: true } : {}),
  }
}

// What the hand-over of an input says: taken, refused, or, for a message the Copilot took whose
// echo from the box never came, held by the Copilot with no turn known yet.
type Admission = boolean | "held"

// `42` and `"42"` name the same workspace, as do a UUID's two cases. No trim: the Copilot refuses a
// padded id, so `" 42"` must count as another workspace and reach that 400.
function workspaceKeyOf(workspaceId: string | number): string {
  return String(workspaceId).toLowerCase()
}

// The box admits a message through the Copilot with a frame of its own that has no workspace, so
// the field stays off the socket instead of looking honored there (mitra-sandbox, agent-box-sidecar).
function boxInputOf(input: AgentTaskInput): AgentTaskInput {
  if (input.type !== "message" || !("workspaceId" in input)) return input
  const boxInput = { ...input }
  delete boxInput.workspaceId
  return boxInput
}

function backgroundTasksOf(value: unknown): AgentBackgroundTask[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const task = asObject(entry)
    if (typeof task?.taskId !== "string" || typeof task.kind !== "string") return []
    return [
      {
        taskId: task.taskId,
        kind: task.kind,
        ...(typeof task.description === "string" ? { description: task.description } : {}),
        ...(typeof task.childThreadId === "string" ? { childThreadId: task.childThreadId } : {}),
      },
    ]
  })
}

// Copied from the frame as the box sent it; nothing is derived when a field is absent.
function pieceIdentityOf(
  event: AgentTaskEvent,
  payload: Record<string, unknown> | null,
): AgentPieceIdentity {
  const turnId = asObject(payload?.lifecycle)?.turnId
  return {
    ...sequenceOf(event),
    ...(typeof payload?.itemId === "string" ? { itemId: payload.itemId } : {}),
    ...(typeof turnId === "string" ? { turnId } : {}),
  }
}

function itemDeltaOf(payload: Record<string, unknown> | null): { itemDelta?: string } {
  return typeof payload?.itemDelta === "string" ? { itemDelta: payload.itemDelta } : {}
}

function sequenceOf(event: AgentTaskEvent): { sequence?: number } {
  return typeof event.sequence === "number" ? { sequence: event.sequence } : {}
}

function toolEventOf(
  event: AgentTaskEvent,
  payload: Record<string, unknown> | null,
  phase: "call" | "result",
): AgentToolEvent {
  return {
    tool: typeof payload?.name === "string" ? payload.name : "",
    ...(typeof payload?.title === "string" ? { title: payload.title } : {}),
    phase,
    timestamp: event.timestamp,
    ...pieceIdentityOf(event, payload),
    ...(typeof payload?.toolId === "string" ? { toolId: payload.toolId } : {}),
    ...(phase === "call" && payload?.input !== undefined ? { input: payload.input } : {}),
    ...(phase === "result" ? { content: payload?.content ?? payload?.output } : {}),
  }
}

// The box may send a time as epoch milliseconds or as an ISO string; both come out as epoch.
function epochOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value !== "string") return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

function timelineIdentityOf(message: AgentMessage): AgentTimelineItemIdentity {
  return {
    ...(typeof message.sequence === "number" ? { sequence: message.sequence } : {}),
    ...(typeof message.lastSequence === "number" ? { lastSequence: message.lastSequence } : {}),
    ...(typeof message.boxLog === "number" ? { boxLog: message.boxLog } : {}),
    ...(typeof message.itemId === "string" ? { itemId: message.itemId } : {}),
    ...(typeof message.reason === "string" ? { reason: message.reason } : {}),
  }
}

// The history comes in the box's order, so its last numbered item is in the newest box log. A
// piece's `sequence` is its first chunk; the replay starts after its last one, or it repeats text.
function historyCursorOf(history: readonly AgentTimelineItem[]): AgentHistoryCursor | undefined {
  const newest = [...history].reverse().find((item) => typeof item.sequence === "number")
  if (!newest) return undefined
  let sequence = 0
  for (const item of history) {
    if (item.boxLog === newest.boxLog && typeof item.sequence === "number") {
      sequence = Math.max(sequence, item.lastSequence ?? item.sequence)
    }
  }
  return { sequence, ...(newest.boxLog === undefined ? {} : { boxLog: newest.boxLog }) }
}

const SUBAGENT_END_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
])

// The same piece of T3 in two reads: the same row, or the live item of the row's T3 item. A tool
// call and its result share the item id and are two pieces. A question has no item id: the live
// one is the row with its `clientMessageId`.
function samePiece(held: AgentTimelineItem, row: AgentTimelineItem): boolean {
  if (held.id === row.id) return true
  if (!held.id.startsWith("live:")) return false
  if (held.kind === "user" && row.kind === "user" && held.clientMessageId !== undefined) {
    return held.clientMessageId === row.clientMessageId
  }
  if (row.itemId === undefined) return false
  if (held.kind !== row.kind || held.itemId !== row.itemId) return false
  return held.kind !== "tool" || (row.kind === "tool" && held.tool.phase === row.tool.phase)
}

// A live item has no box log of its own: it counts in the channel's, which the caller checks.
function heldIsNewer(held: AgentTimelineItem, row: AgentTimelineItem): boolean {
  const heldLast = held.lastSequence ?? held.sequence
  const rowLast = row.lastSequence ?? row.sequence
  if (heldLast === undefined || rowLast === undefined) return false
  if (held.boxLog !== undefined && held.boxLog !== row.boxLog) return false
  return heldLast > rowLast
}

// A live text or reasoning holds only the chunks heard since its first `sequence`: one that
// started after the row's has lost the start the row carries. A plan comes whole on every frame.
function heldHasRow(held: AgentTimelineItem, row: AgentTimelineItem): boolean {
  if (held.kind !== "agent" && held.kind !== "reasoning") return true
  return held.sequence !== undefined && row.sequence !== undefined && held.sequence <= row.sequence
}

// Live items carry no message id the Copilot knows: `loadOlder` reads before the oldest row.
function oldestRowOf(history: readonly AgentTimelineItem[]): AgentTimelineItem | undefined {
  return history.find((item) => !item.id.startsWith("live:"))
}

// The held state under the row's identity: a plan first heard from a late update carries that
// update's sequence, while its row sits where the first version came.
function rowOrHeld(held: AgentTimelineItem, row: AgentTimelineItem, liveComparable: boolean) {
  if (!liveComparable || !heldIsNewer(held, row) || !heldHasRow(held, row)) return row
  return {
    ...held,
    id: row.id,
    ...(row.sequence === undefined ? {} : { sequence: row.sequence }),
    ...(held.lastSequence === undefined && held.sequence === undefined
      ? {}
      : { lastSequence: held.lastSequence ?? held.sequence }),
    ...(row.boxLog === undefined ? {} : { boxLog: row.boxLog }),
  }
}

// The Copilot counts the rows before the cursor (or all of them, on the newest page), so a page
// after this one means older rows (mitra-copilot#549).
function hasOlderRows(page: Page<AgentMessage>): boolean {
  return page.page.totalPages > page.page.number + 1
}

// A person's message in the chat itself: a subagent's rows open no turn of the chat.
function opensTurn(message: AgentMessage): boolean {
  return message.sender === "USER" && message.parentToolId === undefined
}

// Rows joined from several reads, as one page that says whether the Copilot has rows before them.
function pageWithOlder(content: AgentMessage[], older: boolean): Page<AgentMessage> {
  const size = content.length
  return { content, page: { size, totalElements: size, totalPages: older ? 2 : 1, number: 0 } }
}

// A row of the chat itself, of the types the Copilot answers without `kinds=all`: the rows a
// turn's answer is read from.
function isChatRow(message: AgentMessage): boolean {
  return (
    (message.type === "TEXT" || message.type === "ERROR" || message.type === "TOOL_USE") &&
    message.parentToolId === undefined
  )
}

const REQUEST_ROW_KINDS: Record<
  string,
  "approval" | "userInputRequest" | "notification" | "plan" | undefined
> = {
  APPROVAL: "approval",
  USER_INPUT_REQUEST: "userInputRequest",
  NOTIFICATION: "notification",
  PLAN: "plan",
}

// The fields the live `notification` event carries on top, so the history item reads the same
// live and after a reload. They pass as they came, as on the event.
function notificationFieldsOf(
  payload: Record<string, unknown>,
): Pick<AgentNotification, "source" | "outcome" | "summary" | "detail"> {
  const { source, outcome, summary, detail } = payload as AgentNotification
  return { source, outcome, summary, ...(detail !== undefined ? { detail } : {}) }
}

// The fields the live `plan` event carries on top, so the history item reads the same live and
// after a reload.
function planFieldsOf(
  payload: Record<string, unknown>,
): Pick<AgentPlan, "planId" | "steps" | "explanation" | "status"> {
  const { planId, steps, explanation, status } = payload as AgentPlan
  return {
    planId: planId ?? null,
    steps: Array.isArray(steps) ? steps : [],
    ...(explanation !== undefined ? { explanation } : {}),
    status: status ?? null,
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// Every row as it came, one item per row: nothing is built from or attached to its neighbours. A
// row whose payload does not parse stays useful as plain Agent text, as a tool row does.
export function toAgentTimelineItem(message: AgentMessage): AgentTimelineItem {
  if (message.type === "REASONING") {
    return {
      id: message.id,
      kind: "reasoning",
      text: message.content,
      at: message.createdAt,
      ...timelineIdentityOf(message),
      ...parentToolIdOf(message.parentToolId),
    }
  }
  const requestKind = REQUEST_ROW_KINDS[message.type]
  if (requestKind) {
    const payload = asObject(parseJson(message.content))
    if (payload) {
      const item = {
        id: message.id,
        payload,
        at: message.createdAt,
        ...timelineIdentityOf(message),
        ...parentToolIdOf(message.parentToolId),
      }
      if (requestKind === "notification") {
        return { ...item, kind: requestKind, ...notificationFieldsOf(payload) }
      }
      return requestKind === "plan"
        ? { ...item, kind: requestKind, ...planFieldsOf(payload) }
        : { ...item, kind: requestKind }
    }
  }
  if (message.type === "TOOL_USE") {
    try {
      const payload = JSON.parse(message.content) as Record<string, unknown>
      if (payload && typeof payload === "object") {
        return {
          id: message.id,
          kind: "tool",
          tool: {
            tool: typeof payload.name === "string" ? payload.name : "",
            ...(typeof payload.title === "string" ? { title: payload.title } : {}),
            ...(typeof payload.toolId === "string" ? { toolId: payload.toolId } : {}),
            ...parentToolIdOf(payload.parentToolId ?? message.parentToolId),
            ...(payload.input !== undefined ? { input: payload.input } : {}),
            ...(payload.content !== undefined
              ? { content: payload.content }
              : payload.output !== undefined
                ? { content: payload.output }
                : {}),
            phase:
              payload.output !== undefined || payload.content !== undefined ? "result" : "call",
          },
          at: message.createdAt,
          ...timelineIdentityOf(message),
          ...(asObject(message.subagent) ? { subagent: message.subagent } : {}),
        }
      }
    } catch {
      // Malformed historic tool payloads remain useful as plain Agent text.
    }
  }

  return {
    id: message.id,
    kind: message.sender === "USER" ? "user" : "agent",
    text: message.content,
    at: message.createdAt,
    ...(message.usage ? { usage: message.usage } : {}),
    ...timelineIdentityOf(message),
    ...(typeof message.clientMessageId === "string"
      ? { clientMessageId: message.clientMessageId }
      : {}),
    ...parentToolIdOf(message.parentToolId),
  }
}

function parentToolIdOfItem(item: AgentTimelineItem): string | undefined {
  return item.kind === "tool" ? item.tool.parentToolId : item.parentToolId
}

function liveAtOf(event: AgentTaskEvent): string {
  return new Date(typeof event.timestamp === "number" ? event.timestamp : Date.now()).toISOString()
}

function parentToolIdOf(value: unknown): { parentToolId?: string } {
  return typeof value === "string" ? { parentToolId: value } : {}
}

export function createAgentTaskSessionManager(
  options: AgentTaskSessionManagerOptions,
): AgentTaskSessionManager {
  const sessions = new Map<string, CoreAgentTaskSession>()
  const channel = new AgentDirectChannel(options.tasks, options.eventSource, options.directChannel)
  return {
    session(requested) {
      if ("taskId" in requested) {
        const current = sessions.get(requested.taskId)
        if (current && current.status !== "closed") {
          if (!requested.reopen || current.status !== "error") return current
          // Its listeners and waiters end here; a message it had not handed over yet still goes
          // out once, as on any close.
          current.close()
        }
      }
      // A business agent's chat that will talk to its box is born there, instead of being moved
      // on the first channel request, which made the first open wait for a boot. The Copilot
      // refuses T3 for any other chat (RUNTIME_REQUIRES_AGENT_APP). An explicit runtime wins.
      const sessionOptions: AgentTaskSessionOptions =
        "create" in requested &&
        requested.agentId &&
        !requested.runtime &&
        channel.canDial(requested.transport)
          ? { ...requested, runtime: "T3" }
          : requested

      const session = new CoreAgentTaskSession(sessionOptions, {
        tasks: options.tasks,
        eventSource: options.eventSource,
        channel,
        deliveryDelayMs: options.deliveryDelayMs ?? DELIVERY_DELAY_MS,
        retryUnanswered: options.retryUnanswered,
        onTaskId: (taskId, value) => sessions.set(taskId, value),
        onClose: (taskId, value) => {
          if (sessions.get(taskId) === value) sessions.delete(taskId)
        },
      })
      if ("taskId" in sessionOptions) sessions.set(sessionOptions.taskId, session)
      return session
    },
  }
}

export function withAgentTaskSessions(
  tasks: AgentTasksModule,
  manager: AgentTaskSessionManager,
): AgentTasksWithSessions {
  return { ...tasks, session: (options) => manager.session(options) }
}

interface SessionDependencies {
  tasks: AgentTasksModule
  eventSource: AgentTaskEventSource
  channel: AgentDirectChannel
  deliveryDelayMs: number
  retryUnanswered: (() => AgentUnansweredRetry) | undefined
  onTaskId(taskId: string, session: CoreAgentTaskSession): void
  onClose(taskId: string, session: CoreAgentTaskSession): void
}

class CoreAgentTaskSession implements AgentTaskSession {
  private _taskId: string | null = null
  private _task: AgentTask | null = null
  // The workspace this chat is known to be bound to: the one it was created with, or one the
  // Copilot took over REST. A session opened by task id starts with none.
  private boundWorkspaceId: string | undefined
  // Messages handed to the Copilot with the channel up whose echo from the box has not come yet.
  private pendingEchoes = 0
  private _status: AgentTaskSessionStatus = "opening"
  private _history: AgentTimelineItem[] = []
  private _content = ""
  private readonly isNewSession: boolean
  private readonly listeners = new Map<
    keyof AgentTaskSessionEventMap,
    Set<(payload: unknown) => void>
  >()
  private connection: AgentTaskEventConnection | null = null
  // The open channel is the box's, asked for the replay from a cursor (`ReplayingConnection`).
  private connectionReplays = false
  private connectionAbort: AbortController | null = null
  private connectionPromise: Promise<void> | null = null
  private openingPromise: Promise<boolean> | null = null
  private createPromise: Promise<void> | null = null
  private dispatching = false
  // Resolves true once the box admitted the prompt in flight; false when it never became a turn.
  private dispatch: Promise<boolean> | null = null
  // The running turn lost its channel at least once.
  private recoveryUsed = false
  // A drop of the running turn reopened with no replay: what it missed is only in the history,
  // so the turn's end is read from there and not taken from what was heard live.
  private heardWithGaps = false
  // A running turn's channel is reopening and has not said yet whether it replays. Its frames
  // (an HTTP replay is read before the open resolves) wait here, in order, for that answer.
  private replayUndecided = false
  private framesBeforeReplay: AgentTaskEvent[] = []
  // Drops in a row of the running turn's channel, which set how long the next reconnect waits.
  private reconnects = 0
  // Why the running turn's channel dropped last, told with the error when the turn gives up.
  private lastDrop: unknown
  private connectedAt: number | undefined
  // The channel dropped with no turn running and stays closed: the next send reads the history
  // before opening it, as `session({ taskId })` does.
  private historyBehind = false
  private catchUp: Promise<void> | null = null
  // Turns the server already ended. A box flushes the text it had buffered for a stopped turn
  // after the interrupted terminal (dev, 2026-09-14); that text must not open a turn of its own.
  private readonly finishedTurnIds: string[] = []
  private recoveryPromise: Promise<void> | null = null
  // The channel's own redial of the running turn: the session keeps its connection, but nothing
  // reaches the box until `channelConnected` or the drop the redial gives up with.
  private channelRedialing = false
  // Queue commands clicked while the running turn's channel reconnects wait for it here, chained
  // so they reach the box in the order they were clicked.
  private queueCommandTail: Promise<unknown> | null = null
  private turnsEnded = 0
  private channelWaiters: (() => void)[] = []
  private recoveryGeneration = 0
  // Cancels the running recovery's waits, so a close or a newer recovery leaves no timer behind.
  private recoveryAbort: AbortController | null = null
  private recoveredTerminalReason: string | undefined
  private recoveredTerminalUsage: AgentTurnUsage | undefined
  private recoveredTerminalCompactions: AgentTurnCompaction[] | undefined
  // Polls that found no closing row although a terminal with usage was heard.
  private endedPollsWithoutRow = 0
  // The turn ids the running turn went by, and the highest box sequence seen in it. The Copilot
  // stream a dropped session falls back to replays the turn from what the history has, so it
  // repeats frames the box socket already delivered.
  private readonly turnIds = new Set<string>()
  // The turn the box announced last with `stepStart`, the one this session follows. `turnIds`
  // also holds the ids of queued messages' frames, so its newest is not always this turn.
  private runningTurnId: string | undefined
  private turnSequenceHigh = -1
  private cancelTimer: ReturnType<typeof setTimeout> | null = null
  // Messages leave in the order they were sent: each one is handed over only after the one
  // before it was, not after it was answered.
  private handOff: Promise<void> = Promise.resolve()
  private activeWaiter: TurnWaiter | undefined
  // Every steer sits in exactly one of the two lists until it is settled or forgotten: `steers`
  // while the turn it was sent into runs (taken ones settle with that turn), `strayedSteers` once
  // it waits for a turn of its own (sent with no turn, not taken when its turn ended, or queued by
  // the provider). A non-empty `strayedSteers` keeps the session busy, which is what stops a new
  // message from opening a turn the steer's answer would settle. `pendingSteers` counts the ones
  // the box has not answered yet, wherever they sit.
  private steers: SteeredMessage[] = []
  private strayedSteers: SteeredMessage[] = []
  private pendingSteers = 0
  // The id the message that opened the current turn went out with, so a refusal naming it fails
  // that turn and one naming a steer does not.
  private openingMessageId: string | undefined
  // The opening message went to the box, which starts its turn with a `stepStart`. Until then a
  // turn frame naming a turn is another turn's tail: the one before, closed here from the history
  // (r5 S17, dev 2026-10-19), whose live end came after the next message went out.
  private openingAwaitsStart = false
  private turnBaselineIds = new Set<string>()
  private readonly subagentsById = new Map<string, AgentSubagent>()
  private readonly subagentSequences = new Map<string, number>()
  // The tool ids of the cards `openSpawnOffPage` opened ahead of the page, until their rows come.
  private readonly spawnsAhead = new Set<string>()
  private queueItems: AgentQueueItem[] = []
  // The ids the box put in T3's queue on the connection it opened last, kept until its
  // `stateSent`: what the session holds and the box did not report left the queue while nothing
  // here heard it. Null once settled, or with no connection to settle.
  private reportedQueueIds: Set<string> | null = null
  private boxStateHeard = false
  private boxStateWaiter: (() => void) | null = null
  // Events of an open by `taskId` waiting on the box's state, in the order they were emitted.
  private heldEvents: (() => void)[] | null = null
  private _backgroundTasks: readonly AgentBackgroundTask[] = []
  /** The text of each message this session sent, by its `clientMessageId`. */
  private readonly sentTexts = new Map<string, string>()
  // Messages of this session `accepted` was already emitted for. The frame that names a message
  // emits it in its place in the stream, so a turn delivered in one tick gives the same events as
  // one spaced out; the admission the send awaits only covers a box or a Copilot that names none.
  private readonly acceptedIds: string[] = []
  // Taken by the first channel of `session({ taskId })`, or by the one a send reopens after an
  // idle drop; no other channel asks for a replay.
  private openingCursor: AgentHistoryCursor | undefined
  // The newest box sequence this session heard on the channel, kept as the channel's own redial
  // keeps its cursor: a running turn's channel reopened by the session replays from here.
  private heardCursor: AgentHistoryCursor | undefined
  private historyLimit: number | undefined
  private _hasOlder = false
  // The oldest row read so far: the next page back reads before it (#162).
  private olderCursor: string | undefined
  // Moves whenever `history` is replaced, so a `loadOlder` still reading drops what it read.
  private historyGeneration = 0
  // Whether the box the channel follows counts in the log of the history's rows. A box whose hello
  // names another log, or reports a log shorter than the history's, has sequences that start over.
  private rowsInChannelLog = true
  // The log the hello of the channel named. A reread compares its rows with it every time: the
  // flag above starts over at each reread, and a page from the old log may come again.
  private channelLog: number | undefined
  private olderRead: { generation: number; promise: Promise<readonly AgentTimelineItem[]> } | null =
    null
  // Messages sent and not at the server yet, by `clientMessageId`, each with its `delivery` clock.
  private readonly deliveries = new Map<
    string,
    { timer: ReturnType<typeof setTimeout> | undefined; delayed: boolean }
  >()
  // Ends the waits of messages kept for the network.
  private readonly closing = new AbortController()
  // The waiter of the message waiting on the pace now: a close rejects it as never sent, not as a
  // message that went out.
  private unansweredWaiter: TurnWaiter | undefined

  constructor(
    private readonly options: AgentTaskSessionOptions,
    private readonly dependencies: SessionDependencies,
  ) {
    this.isNewSession = "create" in options
    if ("taskId" in options) {
      this._taskId = options.taskId
      this.openingPromise = this.openExisting()
    } else {
      this._status = "idle"
    }
  }

  get taskId(): string | null {
    return this._taskId
  }

  get task(): AgentTask | null {
    return this._task
  }

  get isNew(): boolean {
    return this.isNewSession
  }

  get status(): AgentTaskSessionStatus {
    return this._status
  }

  get history(): readonly AgentTimelineItem[] {
    return [...this._history]
  }

  get content(): string {
    return this._content
  }

  get queue(): readonly AgentQueueItem[] {
    return [...this.queueItems]
  }

  get subagents(): readonly AgentSubagent[] {
    return [...this.subagentsById.values()]
  }

  send(prompt: string, options: AgentSendOptions = {}): string | undefined {
    this.requireOpen()
    if (!prompt.trim()) return undefined
    if (this.isBusy()) return this.steer(prompt, options)
    const clientMessageId = options.clientMessageId || newClientMessageId()
    this.startDispatch(prompt, options, clientMessageId)
    return clientMessageId
  }

  sendAndWait(prompt: string, options: AgentSendAndWaitOptions = {}): Promise<AgentTurnResult> {
    this.requireOpen()
    if (!prompt.trim()) return Promise.reject(new Error("Agent prompt must not be blank."))
    const waiter = this.createWaiter(options)
    if (waiter.settled) return waiter.promise
    const sendOptions: AgentSendOptions = {
      ...(options.agentType ? { agentType: options.agentType } : {}),
      ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      ...(options.workspaceId != null ? { workspaceId: options.workspaceId } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.sealed ? { sealed: true } : {}),
      ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
    }
    if (this.isBusy()) {
      this.steer(prompt, sendOptions, waiter)
      return waiter.promise
    }
    this.startDispatch(
      prompt,
      sendOptions,
      sendOptions.clientMessageId || newClientMessageId(),
      waiter,
    )
    return waiter.promise
  }

  async cancel(): Promise<void> {
    // A stop pressed while the prompt is still on its way (task, channel, admission) has no turn
    // on the box to interrupt. Sent then, it was dropped or refused and the answer still came in
    // full (dev, 2026-09-29), so it waits for the box to admit the turn and goes out after it.
    if (this.dispatch && !(await this.dispatch)) return
    if (this._status !== "streaming" && this._status !== "cancelled") return
    try {
      await this.sendInput({ type: "interrupt" })
      // The box can acknowledge the stop before this request returns; the turn is then already
      // settled and there is nothing left to mark as cancelled or to wait for.
      if (this._status !== "streaming") return
      this.setStatus("cancelled")
      this.emit("cancelled", {})
      this.armCancelTimer()
    } catch (error) {
      this.emitError("Failed to cancel Agent task", error)
      throw error
    }
  }

  private armCancelTimer(): void {
    if (this.cancelTimer) clearTimeout(this.cancelTimer)
    this.cancelTimer = setTimeout(() => {
      this.cancelTimer = null
      if (this._status !== "cancelled") return
      // With the channel down and its reconnect pending, the box cannot acknowledge the stop: the
      // wait starts over, or the reconnect, which can wait up to 30 s, would bring the
      // `interrupted` terminal in its replay to a turn already failed.
      if (!this.connection && this.recoveryPromise) {
        this.armCancelTimer()
        return
      }
      const error = new AgentTaskTurnError(
        "Agent turn cancellation was not acknowledged before the safety timeout.",
      )
      this.emit("error", { error: error.message, compactions: [] })
      this.failTurn(error)
    }, CANCEL_SAFETY_MS)
  }

  respondApproval(approved: boolean): void {
    void this.sendInput({ type: "approval_response", approved }).catch((error: unknown) => {
      this.emitError("Failed to answer Agent approval", error)
    })
  }

  respondUserInput(
    requestId: string,
    answers: Record<string, unknown>,
    attachmentsByQuestionId?: Record<string, unknown>,
  ): void {
    const input: AgentTaskInput = {
      type: "runtime-request.respond",
      requestId,
      answers,
      ...(attachmentsByQuestionId ? { attachmentsByQuestionId } : {}),
    }
    void this.sendInput(input).catch((error: unknown) => {
      this.emitError("Failed to answer Agent input request", error)
    })
  }

  async loadHistory(options: { limit?: number } = {}): Promise<readonly AgentTimelineItem[]> {
    if (!this._taskId) return []
    const generation = this.historyGeneration
    const page = await this.dependencies.tasks.listMessages(this._taskId, {
      ...(options.limit !== undefined ? { size: options.limit } : {}),
      ...HISTORY,
    })
    this.historyLimit = options.limit
    // A page that replaces the history (the open) is read back to the start of its turn, as on
    // `loadOlder`: opened inside a turn, a screen cannot tell the answer from the text between
    // tools. A page that reaches the history keeps what is before it. A history replaced during
    // the read back keeps the newer one.
    const whole = this.reachesHistory(page)
      ? page
      : await this.backToTurnStart(page, options.limit, generation)
    if (whole) await this.rereadHistory(whole)
    const history = this.history
    this.emit("historyLoaded", { history })
    return history
  }

  get hasOlder(): boolean {
    return this._hasOlder
  }

  loadOlder(options: { limit?: number } = {}): Promise<readonly AgentTimelineItem[]> {
    if (this.olderRead?.generation !== this.historyGeneration) {
      const generation = this.historyGeneration
      const size = options.limit ?? this.historyLimit
      const promise = this.readOlder(generation, size).finally(() => {
        if (this.olderRead?.promise === promise) this.olderRead = null
      })
      this.olderRead = { generation, promise }
    }
    return this.olderRead.promise
  }

  private async readOlder(
    generation: number,
    size: number | undefined,
  ): Promise<readonly AgentTimelineItem[]> {
    const before = this.olderCursor ?? oldestRowOf(this._history)?.id
    if (!this._taskId || !this._hasOlder || !before) return []
    const page = await this.readBefore(before, size, generation)
    const whole = page && (await this.backToTurnStart(page, size, generation))
    if (!whole) return []
    this.olderCursor = whole.content[whole.content.length - 1]?.id ?? before
    const rows = [...whole.content].reverse().map(toAgentTimelineItem)
    const rowsLog = [...rows].reverse().find((item) => item.boxLog !== undefined)?.boxLog
    const liveComparable =
      this.rowsInChannelLog &&
      (this.channelLog === undefined || rowsLog === undefined || rowsLog === this.channelLog)
    // A frame of a piece whose row was not loaded yet made a live item at the end: the plan the
    // Copilot updates in place keeps the row of its first version, behind a long turn's page.
    // The row takes it in, or the reread drops it and the piece shows twice until then (#145).
    const taken = new Set<AgentTimelineItem>()
    const older = rows.map((row) => {
      const held = this._history.find(
        (item) => !taken.has(item) && item.id.startsWith("live:") && samePiece(item, row),
      )
      if (held === undefined) return row
      taken.add(held)
      return rowOrHeld(held, row, liveComparable)
    })
    this._hasOlder = hasOlderRows(whole)
    // A card whose row this read did not reach stays ahead of the rows it brought.
    const ahead = this.spawnsAheadOfRows().filter((item) => !taken.has(item))
    this._history = [
      ...ahead,
      ...older,
      ...this._history.filter((item) => !taken.has(item) && !ahead.includes(item)),
    ]
    // A spawn held live (the card a reopen opened ahead of the page) carries the box's state of
    // its subagent: its row takes that state by the rule the reread uses.
    const cursor = liveComparable
      ? historyCursorOf(this._history.filter((item) => !item.id.startsWith("live:")))
      : undefined
    for (const held of taken) {
      if (cursor === undefined || held.kind !== "tool" || held.subagent === undefined) continue
      const subagent = [...this.subagentsById.values()].find(
        (known) => known.toolId === held.tool.toolId,
      )
      if (subagent) this.keepNewerSubagent(subagent, cursor)
    }
    this.forgetSpawnsAhead()
    this.emit("historyLoaded", { history: this.history })
    return this._history.slice(ahead.length, ahead.length + older.length)
  }

  async loadSubagent(
    toolId: string,
    options: { limit?: number; before?: string } = {},
  ): Promise<AgentSubagentHistory> {
    if (!this._taskId) return { items: [], hasOlder: false }
    const page = await this.dependencies.tasks.listMessages(this._taskId, {
      ...(options.limit !== undefined ? { size: options.limit } : {}),
      ...(options.before !== undefined ? { before: options.before } : {}),
      sort: "createdAt,desc",
      kinds: "all",
      include: "plan",
      parentToolId: toolId,
    })
    // A Copilot that ignores `parentToolId` answers every thread: `before` still steps by row.
    const items = [...page.content]
      .reverse()
      .map(toAgentTimelineItem)
      .filter((item) => parentToolIdOfItem(item) === toolId)
    const oldest = page.content[page.content.length - 1]
    return {
      items,
      hasOlder: hasOlderRows(page),
      ...(oldest === undefined ? {} : { before: oldest.id }),
    }
  }

  // The rows recorded before `before`, or null once `history` was replaced or the session closed:
  // a read of a history since replaced resolves with nothing, as its success would.
  private async readBefore(
    before: string,
    size: number | undefined,
    generation: number,
  ): Promise<Page<AgentMessage> | null> {
    try {
      const page = await this.dependencies.tasks.listMessages(this._taskId!, {
        before,
        ...(size !== undefined ? { size } : {}),
        ...HISTORY,
      })
      return generation !== this.historyGeneration || this.isClosed() ? null : page
    } catch (error) {
      if (generation !== this.historyGeneration || this.isClosed()) return null
      throw error
    }
  }

  // The Copilot pages by piece, so a page can start inside a turn, and without the person's
  // message that opened it a screen cannot tell the answer from the text between tools (Crew,
  // 0.3.9). The rows before it are read with the same size until that message, and what the last
  // read brought from before it is left for the next page. A steer is a person's message too: a
  // turn steered past a page boundary starts at the steer. Rows carry no turn id to do better.
  private async backToTurnStart(
    page: Page<AgentMessage>,
    size: number | undefined,
    generation: number,
  ): Promise<Page<AgentMessage> | null> {
    let content = page.content
    let last = page
    let reads = 0
    while (hasOlderRows(last) && reads < MAX_TURN_START_READS) {
      const oldest = content[content.length - 1]
      if (!oldest || opensTurn(oldest)) break
      reads++
      const older = await this.readBefore(oldest.id, size, generation)
      if (!older) return null
      // A Copilot before mitra-copilot#549 ignores `before` and answers the newest rows again.
      const known = new Set(content.map((message) => message.id))
      if (older.content.some((message) => known.has(message.id))) break
      last = older
      const start = older.content.findIndex(opensTurn)
      if (start >= 0) {
        const left = start + 1 < older.content.length
        content = [...content, ...older.content.slice(0, start + 1)]
        return pageWithOlder(content, left || hasOlderRows(older))
      }
      if (older.content.length === 0) break
      content = [...content, ...older.content]
    }
    return content === page.content ? page : pageWithOlder(content, hasOlderRows(last))
  }

  // A page that starts at a piece held live, with live pieces before it that no row of the page
  // takes, skipped rows the Copilot wrote between two rereads (more than a page of them): kept as
  // they are, those pieces never get their rows, and `loadOlder` only reads before the oldest row.
  // The rows before the page are read as `loadOlder` reads them, until the page reaches a row the
  // history holds or the gap's pieces all have their rows. A read of a history since replaced
  // lands nowhere (#145).
  private async rereadHistory(page: Page<AgentMessage>): Promise<void> {
    const generation = this.historyGeneration
    let current = page
    let extended = false
    while (this._taskId && hasOlderRows(current) && this.skipsRows(current, extended)) {
      const oldest = current.content[current.content.length - 1]
      if (!oldest) break
      let older: Page<AgentMessage>
      try {
        older = await this.dependencies.tasks.listMessages(this._taskId, {
          before: oldest.id,
          ...(this.historyLimit !== undefined ? { size: this.historyLimit } : {}),
          ...HISTORY,
        })
      } catch (error) {
        if (generation !== this.historyGeneration || this.isClosed()) return
        throw error
      }
      if (generation !== this.historyGeneration || this.isClosed()) return
      current = { content: [...current.content, ...older.content], page: older.page }
      extended = true
    }
    this.replaceHistory(current)
  }

  private reachesHistory(page: Page<AgentMessage>): boolean {
    const oldest = page.content.map(toAgentTimelineItem).pop()
    return oldest !== undefined && this._history.some((item) => samePiece(item, oldest))
  }

  // Newest first, as the Copilot answers. Once rows before the page were read, a row the history
  // does not hold at all (one the session never heard) is still inside the gap.
  private skipsRows(page: Page<AgentMessage>, extended: boolean): boolean {
    const rows = page.content.map(toAgentTimelineItem)
    const first = rows[rows.length - 1]
    if (!first) return false
    const anchor = this._history.findIndex((item) => samePiece(item, first))
    if (anchor < 0) return extended
    if (!this._history[anchor]?.id.startsWith("live:")) return false
    for (let index = anchor - 1; index >= 0; index -= 1) {
      const held = this._history[index]
      if (!held?.id.startsWith("live:")) return false
      if (!rows.some((row) => samePiece(held, row))) return true
    }
    return false
  }

  // The recovery rereads only the newest 100 rows while the turn runs: the older pages already
  // read stay, or what sits in them (the cards of subagents still running) vanishes until
  // `loadOlder` (#145). A page that does not reach the history it already has replaces it.
  private replaceHistory(page: Page<AgentMessage>): void {
    const oldest = oldestRowOf(this._history)?.id
    const rows = [...page.content].reverse().map(toAgentTimelineItem)
    const rowsLog = [...rows].reverse().find((item) => item.boxLog !== undefined)?.boxLog
    const liveComparable =
      this.rowsInChannelLog &&
      (this.channelLog === undefined || rowsLog === undefined || rowsLog === this.channelLog)
    this.rowsInChannelLog = true
    // The page can start at a piece the session holds live, under its `live:` id.
    const first = rows[0]
    const anchor = first ? this._history.findIndex((item) => samePiece(item, first)) : -1
    // A row the Copilot moved into the page (a question placed at its stepStart), or a piece
    // held live whose row the page brings, is not kept twice.
    const kept =
      anchor < 0
        ? []
        : this._history.slice(0, anchor).filter((item) => !rows.some((row) => samePiece(item, row)))
    const replaced = anchor < 0 ? this._history : this._history.slice(anchor)
    if (anchor < 0) {
      this._hasOlder = hasOlderRows(page)
      this.olderCursor = page.content[page.content.length - 1]?.id
    }
    // The box hands the Copilot its events in batches (200 ms plus the request), so a row read
    // mid-turn can be older than the frames this session already applied to the same piece: the
    // plan the Copilot updates in place went back to its first version (#145).
    const used = new Set<AgentTimelineItem>()
    const merged = rows.map((row) => {
      const held = this._history.find((item) => !used.has(item) && samePiece(item, row))
      if (held === undefined) return row
      used.add(held)
      return rowOrHeld(held, row, liveComparable)
    })
    // A live piece that starts after every row read is not recorded yet; dropped, its next frames
    // would rebuild it from where they come. A plan no row of the page took is recorded behind
    // the page, at its first version's place: dropped, its last update has no frame left to come
    // back, and the `loadOlder` read before it lands that row older.
    const cursor = liveComparable ? historyCursorOf(rows) : undefined
    // A page that does not reach the history drops the cards a reopen opened ahead of it, and
    // the box does not send their subagents again on the next reopen (the same `sequence`): one
    // whose subagent has not ended stays ahead, until `loadOlder` brings its row.
    const ahead =
      anchor < 0
        ? this.spawnsAheadOfRows().filter(
            (item) =>
              !used.has(item) &&
              item.kind === "tool" &&
              !SUBAGENT_END_STATUSES.has(item.subagent?.status ?? ""),
          )
        : []
    const unrecorded =
      cursor === undefined
        ? []
        : replaced.filter(
            (item) =>
              !used.has(item) &&
              !ahead.includes(item) &&
              item.id.startsWith("live:") &&
              item.sequence !== undefined &&
              (item.kind === "plan" || item.sequence > cursor.sequence),
          )
    this._history = [...ahead, ...kept, ...merged, ...unrecorded]
    this.forgetSpawnsAhead()
    // A `loadOlder` in flight reads before the oldest row: it still fits while that row stays.
    if (anchor < 0 || oldestRowOf(this._history)?.id !== oldest) this.historyGeneration += 1
    if (cursor === undefined) return
    for (const subagent of this.subagentsById.values()) this.keepNewerSubagent(subagent, cursor)
  }

  // The Copilot overwrites the spawn row's subagent without moving its sequence, so the row
  // cannot say how new it is. A subagent never leaves an end status, so an end status wins on
  // either side. Between two others, a frame past every row read may not have reached the
  // Copilot yet; one at or before them already did, and the row carries it or something newer.
  private keepNewerSubagent(subagent: AgentSubagent, cursor: AgentHistoryCursor): void {
    const row = this._history.find(
      (item) => item.kind === "tool" && item.tool.toolId === subagent.toolId,
    )
    const rowStatus = row?.kind === "tool" ? row.subagent?.status : undefined
    if (rowStatus !== undefined && SUBAGENT_END_STATUSES.has(rowStatus)) return
    const applied = this.subagentSequences.get(subagent.subagentId)
    if (
      SUBAGENT_END_STATUSES.has(subagent.status) ||
      (applied !== undefined && applied > cursor.sequence)
    ) {
      this.writeSubagentOnSpawn(subagent)
    }
  }

  editQueueItem(id: string, text: string): void {
    this.requireOpen()
    if (this.sentTexts.has(id)) this.sentTexts.set(id, text)
    void this.sendQueueCommand({ type: "queued-run.edit", clientMessageId: id, text }).catch(
      (error: unknown) => {
        this.emitError("Failed to edit the queued Agent message", error)
      },
    )
  }

  removeQueueItem(id: string): void {
    this.requireOpen()
    void this.sendQueueCommand({ type: "queued-run.cancel", clientMessageId: id }).catch(
      (error: unknown) => {
        this.emitError("Failed to remove the queued Agent message", error)
      },
    )
  }

  clearQueue(): void {
    for (const item of this.queueItems) this.removeQueueItem(item.id)
  }

  steerQueueItem(id: string): void {
    this.requireOpen()
    void this.sendQueueCommand({
      type: "queued-message.promote-to-steer",
      clientMessageId: id,
    }).catch((error: unknown) => {
      this.emitError("Failed to steer the queued Agent message", error)
    })
  }

  resumeQueue(): void {
    this.requireOpen()
    void this.sendQueueCommand({ type: "queue.resume" }).catch((error: unknown) => {
      this.emitError("Failed to resume the Agent queue", error)
    })
  }

  get backgroundTasks(): readonly AgentBackgroundTask[] {
    return this._backgroundTasks
  }

  stopSubagent(subagentId: string): void {
    this.requireOpen()
    void this.sendInput({ type: "subagent.stop", subagentId }).catch((error: unknown) => {
      this.emitError("Failed to stop the Agent subagent", error)
    })
  }

  on<K extends keyof AgentTaskSessionEventMap>(
    event: K,
    handler: (payload: AgentTaskSessionEventMap[K]) => void,
  ): () => void {
    let listeners = this.listeners.get(event)
    if (!listeners) {
      listeners = new Set()
      this.listeners.set(event, listeners)
    }
    const callback = handler as (payload: unknown) => void
    listeners.add(callback)
    return () => listeners?.delete(callback)
  }

  close(): void {
    if (this._status === "closed") return
    // Nothing of an open still waiting on the box's state goes out after the close.
    this.heldEvents = null
    this.setStatus("closed")
    if (this.cancelTimer) clearTimeout(this.cancelTimer)
    this.cancelTimer = null
    this.connectionAbort?.abort()
    this.connectionAbort = null
    this.closing.abort()
    this.connection?.close()
    this.connection = null
    this.settleBoxStateWait()
    this.nextRecoveryGeneration()
    for (const delivery of this.deliveries.values()) clearTimeout(delivery.timer)
    this.deliveries.clear()
    this.unansweredWaiter?.reject(neverSentError())
    const closedError = new Error("Agent task session is closed.")
    this.activeWaiter?.reject(closedError)
    this.activeWaiter = undefined
    this.rejectSteers(closedError)
    if (this._taskId) this.dependencies.onClose(this._taskId, this)
    for (const listeners of this.listeners.values()) listeners.clear()
  }

  private async openExisting(): Promise<boolean> {
    try {
      this._task = await this.dependencies.tasks.get(this._taskId!)
      if (this.isClosed()) return false
      await this.loadHistory()
      if (this.isClosed()) return false
      this.openingCursor = historyCursorOf(this._history)
      // What the replay and the box's state emit goes out once the state is all in: the box sends
      // a running turn's `stepStart` before the queue, and `streaming` came out with an empty
      // queue (Crew, dev). Held whole, so the events keep their order. Held from before the open
      // resolves: an HTTP stream hands over frames before that.
      this.heldEvents = []
      try {
        await this.ensureChannel()
        if (this.isClosed()) return false
        // The box's open resolves on the socket's open, before its hello, replay and state: idle
        // then showed an empty queue that filled a moment later (Crew). The Copilot's stream
        // never sends the frame and is not waited for.
        if (this.connection && "replays" in this.connection) await this.boxState()
      } finally {
        this.releaseHeldEvents()
      }
      if (this.isClosed()) return false
      // The replay may have opened the turn that runs on the box.
      if (this._status === "opening") this.setStatus("idle")
      return true
    } catch (error) {
      if (this.isClosed()) return false
      this.emitError("Failed to open Agent task", error)
      this.setStatus("error")
      return false
    }
  }

  private releaseHeldEvents(): void {
    const held = this.heldEvents
    this.heldEvents = null
    for (const release of held ?? []) release()
  }

  private boxState(): Promise<void> {
    if (this.boxStateHeard) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.boxStateWaiter = null
        resolve()
      }
      const timer = setTimeout(done, BOX_STATE_TIMEOUT_MS)
      this.boxStateWaiter = done
    })
  }

  private settleBoxStateWait(): void {
    this.boxStateWaiter?.()
  }

  private expectBoxState(): void {
    this.boxStateHeard = false
    this.reportedQueueIds = new Set()
  }

  private noteReportedQueued(payload: Record<string, unknown> | null): void {
    const id = payload?.clientMessageId ?? asObject(payload?.lifecycle)?.clientMessageId
    if (typeof id !== "string" || typeof payload?.position !== "number") return
    if (payload.cancelled !== true) this.reportedQueueIds?.add(id)
  }

  // Only the queue is settled: the box does not send again the subagents that ended.
  private boxStateSent(): void {
    this.boxStateHeard = true
    const reported = this.reportedQueueIds
    this.reportedQueueIds = null
    if (reported) {
      const kept = this.queueItems.filter((item) => reported.has(item.id))
      if (kept.length !== this.queueItems.length) {
        this.queueItems = kept
        this.emit("queueChange", { queue: this.queue })
      }
    }
    this.settleBoxStateWait()
  }

  private startDispatch(
    prompt: string,
    options: AgentSendOptions,
    clientMessageId: string,
    waiter?: TurnWaiter,
  ): void {
    this.sentTexts.set(clientMessageId, prompt)
    this.watchDelivery(clientMessageId)
    this.dispatching = true
    let handedOver!: () => void
    this.handOff = new Promise<void>((resolve) => {
      handedOver = resolve
    })
    const dispatch = this.dispatchSend(prompt, options, clientMessageId, handedOver, waiter)
      .catch((error: unknown) => {
        waiter?.reject(error)
        this.emitSendError(error)
        if (this._status === "streaming") {
          this.settleSteers((steered) => steered.reject(error))
          this.setStatus("idle")
        }
        return false
      })
      .then((sent) => {
        this.deliveryEnded(clientMessageId, sent ? "sent" : "failed")
        return sent
      })
      .finally(() => {
        handedOver()
        // A later message may be dispatching already: the box took this one before it ended here.
        if (this.dispatch === dispatch) {
          this.dispatching = false
          this.dispatch = null
        }
      })
    this.dispatch = dispatch
  }

  private async dispatchSend(
    prompt: string,
    options: AgentSendOptions,
    clientMessageId: string,
    handedOver: () => void,
    waiter?: TurnWaiter,
  ): Promise<boolean> {
    // A session closed while it opened still has its task; the prompt goes out below.
    if (this.openingPromise && !(await this.openingPromise) && !this.isClosed()) {
      throw new Error("Agent task session could not be opened.")
    }
    // A waiter that gave up on `timeoutMs` or `signal` only stopped waiting: the message still
    // goes out and the session follows its turn, as it does after the turn started.
    if (this.isClosed() && !this._taskId) return false
    await this.ensureTask()
    const input = messageInput(prompt, options)
    if (this.isClosed()) return this.handOverAfterClose(input, clientMessageId, waiter)
    await this.untilAnswered(async () => {
      // A cold box takes 5 to 10 s to open the channel, and a page that navigates away closes the
      // session in the meantime (conversation 73183). The close aborts the opening.
      await this.reopenChannel().catch((error: unknown) => {
        if (!this.isClosed()) throw error
      })
      if (this.isClosed()) return
      await this.captureTurnBaseline()
    }, waiter)
    if (this.isClosed()) return this.handOverAfterClose(input, clientMessageId, waiter)
    // A box turn started while the channel opened (the replay of a chat another tab runs): the
    // message goes behind it, as one typed during it does, and that turn was announced already.
    if (this._status === "streaming" || this._status === "cancelled") {
      return this.sendBehindRunningTurn(input, clientMessageId, handedOver, waiter)
    }
    // Asked before the turn opens: a message sent while the box's hello is awaited waits behind
    // this one, and a refusal here leaves it to open a turn of its own instead of failing with it.
    if (input.type === "message" && input.sealed) {
      try {
        await this.dependencies.channel.sealable(this._taskId!)
      } catch (error) {
        this.settleSteers(() => undefined)
        throw error
      }
      if (this.isClosed()) return this.handOverAfterClose(input, clientMessageId, waiter)
    }
    this._content = ""
    this.recoveryUsed = false
    this.heardWithGaps = false
    this.reconnects = 0
    this.lastDrop = undefined
    this.recoveredTerminalReason = undefined
    this.recoveredTerminalUsage = undefined
    this.recoveredTerminalCompactions = undefined
    this.nextRecoveryGeneration()
    this.activeWaiter = waiter
    this.setStatus("streaming")
    this.emit("turnStart", {})
    this.openingMessageId = clientMessageId
    this.openingAwaitsStart = true
    const { admitted, echoed } = await this.handOver(input, this.openingMessageId)
    if (!echoed) this.openingAwaitsStart = false
    handedOver()
    let taken: Admission
    try {
      taken = await admitted
    } catch (error) {
      if (!this.sealedOpeningRefused(error, clientMessageId, waiter)) throw error
      return false
    }
    if (!taken) return false
    this.acceptOnce(clientMessageId)
    return true
  }

  // A sealed message refused before the box ran it fails alone: a message sent behind it may
  // already be taken by the box into a turn of its own, which this session still follows.
  private sealedOpeningRefused(
    error: unknown,
    clientMessageId: string,
    waiter: TurnWaiter | undefined,
  ): boolean {
    if (!(error instanceof AgentTaskTurnError) || error.code !== SEALED_TURN_UNSUPPORTED) {
      return false
    }
    if (this.openingMessageId === clientMessageId) {
      this.openingMessageId = undefined
      this.openingAwaitsStart = false
      if (this.activeWaiter === waiter) this.activeWaiter = undefined
      // The turn this session opened for it never ran. A message the box took already runs in a
      // turn of its own; one not taken yet opens its own turn when the box takes it.
      const untaken = this.steers.filter((pending) => !pending.taken)
      this.steers = this.steers.filter((pending) => pending.taken)
      this.strayedSteers.push(...untaken)
      if (
        this.steers.length === 0 &&
        (this._status === "streaming" || this._status === "cancelled")
      ) {
        this.setStatus("idle")
      }
    } else {
      // Another turn started first, which left this one waiting behind it, and that turn goes on.
      const steered = [...this.steers, ...this.strayedSteers].find(
        (pending) => pending.clientMessageId === clientMessageId,
      )
      if (!steered) return false
      this.forgetSteer(steered)
    }
    waiter?.reject(error)
    this.emitSendError(error)
    return true
  }

  private async sendBehindRunningTurn(
    input: AgentTaskInput,
    clientMessageId: string,
    handedOver: () => void,
    waiter?: TurnWaiter,
  ): Promise<boolean> {
    const steered: SteeredMessage = {
      clientMessageId,
      ...(waiter ? { waiter } : {}),
      taken: false,
    }
    this.steers.push(steered)
    // Failing this message leaves the running turn, which is not its own, alone.
    const fail = (error: unknown) => {
      this.forgetSteer(steered)
      waiter?.reject(error)
      return false
    }
    let taken: Admission
    try {
      const { admitted } = await this.handOver(input, clientMessageId, true)
      handedOver()
      taken = await admitted
    } catch (error) {
      handedOver()
      this.emitSendError(error)
      return fail(error)
    }
    if (!taken) {
      return fail(
        steered.refusal ?? new AgentTaskTurnError("The Agent box did not take the message."),
      )
    }
    if (taken === "held") this.holdSteer(steered)
    else if (!steered.queued) this.steerTaken(steered)
    this.acceptOnce(clientMessageId)
    return true
  }

  // A prompt whose task exists is never dropped by close; the task outlives the session. Apps
  // close the creating session inside taskCreated and reopen by task id, so the input still goes
  // out over REST. Only a prompt that never reached `handOver` comes here: the Copilot does not
  // dedupe POST /inputs by `clientMessageId`, and a second copy would run a second turn. No
  // channel, status, or event for a closed session, and a failure has no listener left to hear it.
  // `close()` rejects only the waiter of a turn already open; this one has none yet.
  private async handOverAfterClose(
    input: AgentTaskInput,
    clientMessageId: string,
    waiter?: TurnWaiter,
  ): Promise<false> {
    await this.handOver(input, clientMessageId).catch(() => undefined)
    waiter?.reject(new Error("Agent task session is closed."))
    return false
  }

  // A message sent while a turn runs, or is being opened, goes out at once: the box takes it into
  // that turn (the provider's own steering), queues it for a turn of its own, or gives it one when
  // that turn already ended. Nothing waits in this session. On the direct channel it goes with an
  // id the box echoes on the frame that takes it; without the channel, over REST to the Copilot,
  // which holds it while the box boots.
  //
  // It keeps its `agentType` and `reasoningEffort` on the box, which leaves the running turn's
  // model alone by itself and needs them for a message that becomes a turn of its own. Only on
  // the Copilot path, with a turn running, they are dropped: the Copilot restarts the live
  // session for a message that asks for another model, which would end that turn.
  private steer(prompt: string, options: AgentSendOptions, waiter?: TurnWaiter): string {
    const steered: SteeredMessage = {
      clientMessageId: options.clientMessageId || newClientMessageId(),
      ...(waiter ? { waiter } : {}),
      taken: false,
    }
    if (this.dispatching || this._status === "streaming" || this._status === "cancelled") {
      this.steers.push(steered)
    } else {
      this.strayedSteers.push(steered)
    }
    this.sentTexts.set(steered.clientMessageId, prompt)
    this.watchDelivery(steered.clientMessageId)
    const input = messageInput(prompt, options)
    this.pendingSteers += 1
    const handed = this.handOff.then(async () => {
      // `close()` already rejected it as not sent; going out now would run what the caller was
      // told failed.
      if (this.isClosed()) throw new Error("Agent task session is closed.")
      await this.prepareSend(waiter)
      if (this.isClosed()) throw new Error("Agent task session is closed.")
      return this.handOver(input, steered.clientMessageId, true)
    })
    this.handOff = handed.then(
      () => undefined,
      () => undefined,
    )
    void handed
      .then(({ admitted }) => admitted)
      .then((admitted) => {
        if (!admitted) {
          this.forgetSteer(steered)
          this.deliveryEnded(steered.clientMessageId, "failed")
          waiter?.reject(
            steered.refusal ?? new AgentTaskTurnError("The Agent box did not take the message."),
          )
          return
        }
        // A box that does not echo the id is only heard here. A queued one is not in a turn yet.
        if (admitted === "held") this.holdSteer(steered)
        else if (!steered.queued) this.steerTaken(steered)
        this.acceptOnce(steered.clientMessageId)
      })
      .catch((error: unknown) => {
        this.forgetSteer(steered)
        this.deliveryEnded(steered.clientMessageId, "failed")
        waiter?.reject(error)
        this.emitSendError(error)
      })
      .finally(() => {
        this.pendingSteers -= 1
      })
    return steered.clientMessageId
  }

  // The box took the steer. Into the turn it was sent to, when that turn still runs; into a turn
  // of its own, when that one ended before the box got to the message.
  private steerTaken(steered: SteeredMessage): void {
    if (steered.taken) return
    steered.taken = true
    if (!this.strayedSteers.includes(steered)) return
    this.strayedSteers = this.strayedSteers.filter((pending) => pending !== steered)
    this.openTurnFor(steered.waiter)
  }

  // The Copilot holds the message and the box has not said where it went: not the running turn's
  // until a frame names it, so that turn's end does not answer it. It waits as a queued one does,
  // for the `steer`, `stepStart` or `messageQueued` that names it.
  private holdSteer(steered: SteeredMessage): void {
    if (steered.taken) return
    steered.queued = true
    steered.held = true
    if (!this.steers.includes(steered)) return
    this.steers = this.steers.filter((pending) => pending !== steered)
    this.strayedSteers.push(steered)
  }

  private steerOpenedBy(lifecycle: Record<string, unknown> | null): void {
    const id = lifecycle?.clientMessageId
    if (typeof id !== "string") return
    const steered = [...this.steers, ...this.strayedSteers].find(
      (pending) => pending.clientMessageId === id,
    )
    if (steered) this.steerTaken(steered)
  }

  // Queued behind the running turn, the message is answered by the turn the box opens for it
  // later, not by this one.
  private steerQueuedBy(lifecycle: Record<string, unknown> | null): void {
    const id = lifecycle?.clientMessageId
    if (typeof id !== "string") return
    const steered = [...this.steers, ...this.strayedSteers].find(
      (pending) => pending.clientMessageId === id,
    )
    if (!steered || steered.taken) return
    steered.queued = true
    if (!this.steers.includes(steered)) return
    this.steers = this.steers.filter((pending) => pending !== steered)
    this.strayedSteers.push(steered)
  }

  // Another message's turn started while ours waited for its own: one runs ahead of ours (a tab
  // that sent to the queue before its socket said a turn was running). Its frames are the running
  // turn's, not a finished one's, or its terminal is dropped and the turn never ends here. Ours
  // waits for the turn the box opens for it, as a queued steer does, so that turn answers it.
  private openingQueuedBehind(): void {
    const id = this.openingMessageId
    this.openingAwaitsStart = false
    this.openingMessageId = undefined
    if (id === undefined) return
    this.strayedSteers.push({
      clientMessageId: id,
      ...(this.activeWaiter ? { waiter: this.activeWaiter } : {}),
      taken: false,
      queued: true,
    })
    this.activeWaiter = undefined
  }

  private forgetSteer(steered: SteeredMessage): void {
    this.steers = this.steers.filter((pending) => pending !== steered)
    this.strayedSteers = this.strayedSteers.filter((pending) => pending !== steered)
  }

  // The turn ended: what the box took is answered by it, what it had not taken yet waits for the
  // turn the box opens for it.
  private settleSteers(settle: (waiter: TurnWaiter) => void): void {
    const steers = this.steers
    this.steers = []
    for (const steered of steers) {
      if (!steered.taken) this.strayedSteers.push(steered)
      else if (steered.waiter) settle(steered.waiter)
    }
  }

  private openTurnFor(
    waiter?: TurnWaiter,
    start: AgentTaskSessionEventMap["turnStart"] = {},
  ): void {
    if (this.isClosed()) return
    if (this._status !== "streaming" && this._status !== "cancelled") {
      this._content = ""
      this.recoveryUsed = false
      this.heardWithGaps = false
      this.reconnects = 0
      this.lastDrop = undefined
      this.recoveredTerminalReason = undefined
      this.recoveredTerminalUsage = undefined
      this.recoveredTerminalCompactions = undefined
      this.nextRecoveryGeneration()
      // What the history held before this turn, so a recovery finds this turn's answer and not
      // the one before it. The history already loaded is that, up to the turn just ended.
      this.turnBaselineIds = new Set(this._history.map((item) => item.id))
      void this.captureTurnBaseline().catch(() => undefined)
      this.setStatus("streaming")
      this.emit("turnStart", start)
    }
    if (!waiter) return
    if (!this.activeWaiter) this.activeWaiter = waiter
    else this.steers.push({ clientMessageId: "", waiter, taken: true })
  }

  private rejectSteers(error: unknown): void {
    const steers = [...this.steers, ...this.strayedSteers]
    this.steers = []
    this.strayedSteers = []
    for (const steered of steers) steered.waiter?.reject(error)
  }

  private async ensureTask(): Promise<void> {
    if (this._taskId) return
    if (!("create" in this.options)) throw new Error("Agent task session has no task.")
    const createOptions = this.options
    if (this.createPromise) return this.createPromise
    this.createPromise = (async () => {
      const task = await this.dependencies.tasks.create({
        agentType: createOptions.agentType,
        ...(createOptions.title ? { title: createOptions.title } : {}),
        ...(createOptions.agentId ? { agentId: createOptions.agentId } : {}),
        ...(createOptions.reasoningEffort
          ? { reasoningEffort: createOptions.reasoningEffort }
          : {}),
        ...(createOptions.userId ? { userId: createOptions.userId } : {}),
        ...(createOptions.workspaceId != null ? { workspaceId: createOptions.workspaceId } : {}),
        ...(createOptions.runtime ? { runtime: createOptions.runtime } : {}),
        ...(createOptions.scope ? { scope: createOptions.scope } : {}),
      })
      this._task = task
      this._taskId = task.id
      if (createOptions.workspaceId != null) {
        this.boundWorkspaceId = workspaceKeyOf(createOptions.workspaceId)
      }
      this.dependencies.onTaskId(task.id, this)
      this.emit("taskCreated", { task })
    })().finally(() => {
      this.createPromise = null
    })
    return this.createPromise
  }

  private ensureChannel(): Promise<void> {
    if (this.connection) return Promise.resolve()
    if (this.connectionPromise) return this.connectionPromise
    if (!this._taskId) return Promise.reject(new Error("Agent task has not been created."))
    const abort = new AbortController()
    this.connectionAbort = abort
    // Only a business agent's chat has a box. The task is always loaded by now (created here,
    // or read by `openExisting` for `session({ taskId })`), so its `agentId` decides: a chat
    // with no agent never asks for the channel and stays on the concrete SDK's stream, as it
    // was before the direct channel. A chat with an agent asks, and the Copilot has the last
    // word: a refusal such as RUNTIME_NOT_T3 is a `channelDeclined` and the same stream.
    const source = this._task?.agentId ? this.dependencies.channel : this.dependencies.eventSource
    // A running turn's channel always asks for the replay from the newest frame heard, whoever
    // reopens it: the recovery, or a message sent while the recovery waits.
    const turnRunning = this._status === "streaming" || this._status === "cancelled"
    const historyCursor = this.openingCursor ?? (turnRunning ? this.heardCursor : undefined)
    this.openingCursor = undefined
    // Opened with no cursor, the channel goes on from a point this session does not know.
    this.heardCursor = historyCursor
    this.expectBoxState()
    // Only the open says whether a running turn's reopen replays: the Copilot's stream a box falls
    // back to takes no cursor, and then what the drop missed is only in the history.
    const decidesReplay = turnRunning && this.recoveryUsed
    if (decidesReplay) this.replayUndecided = true
    // Whether the stream this open got, even one that ended at once, replayed from the cursor.
    let openedWithoutReplay = false
    // A drop heard while the frames wait is handled after them, for the turn they leave running.
    let dropBeforeReplay: { error: unknown } | undefined
    this.connectionPromise = source
      .open(
        this._taskId,
        {
          onEvent: (event) => {
            if (this.replayUndecided) this.framesBeforeReplay.push(event)
            else this.handleEvent(event)
          },
          onDisconnect: (error) => {
            if (this.replayUndecided) dropBeforeReplay = { error }
            else this.handleDisconnect(error)
          },
        },
        abort.signal,
        this.options.transport,
        historyCursor,
      )
      .then((connection) => {
        const replays =
          historyCursor !== undefined &&
          (connection as Partial<ReplayingConnection>).replays === true
        openedWithoutReplay = !replays
        // A send from a session in `error` opens the channel its turn needs: dropped, the turn
        // would run with nothing here to hear it (Crew, 0.3.9).
        if (this.isClosed() || (this._status === "error" && !this.dispatching)) {
          connection.close()
          return
        }
        // A stream that ended before its open resolved (HTTP reads it with microtasks only) already
        // told the session it dropped: kept, the session would follow a dead link with nothing to
        // say so.
        if (this.connectionAbort !== abort || dropBeforeReplay) {
          connection.close()
          return
        }
        this.connection = connection
        this.channelRedialing = false
        this.connectedAt = Date.now()
        this.connectionReplays = replays
      })
      .finally(() => {
        this.connectionPromise = null
        if (decidesReplay) {
          this.replayUndecided = false
          if (openedWithoutReplay) this.heardWithGaps = true
          const frames = this.framesBeforeReplay
          this.framesBeforeReplay = []
          if (!this.isClosed()) for (const frame of frames) this.handleEvent(frame)
          if (dropBeforeReplay) this.handleDisconnect(dropBeforeReplay.error)
        }
        this.settleChannelWaits()
      })
    return this.connectionPromise
  }

  // Moves as the channel's cursor does. A hello naming another log, or one short of the cursor,
  // is another box: nothing heard before counts in it.
  private noteHeard(event: AgentTaskEvent, payload: Record<string, unknown> | null): boolean {
    const heard = this.heardCursor
    let otherBox = false
    if (event.type === "hello" && heard !== undefined) {
      const log = payload?.boxLog
      const last = payload?.lastSequence
      if (
        (typeof log === "number" && heard.boxLog !== undefined && log !== heard.boxLog) ||
        (typeof last === "number" && last < heard.sequence)
      ) {
        this.heardCursor = undefined
        otherBox = true
      }
    }
    if (typeof event.sequence !== "number") return otherBox
    if (this.heardCursor !== undefined && event.sequence <= this.heardCursor.sequence) {
      return otherBox
    }
    const log =
      event.type === "hello" && typeof payload?.boxLog === "number"
        ? payload.boxLog
        : this.channelLog
    this.heardCursor = { sequence: event.sequence, ...(log === undefined ? {} : { boxLog: log }) }
    return otherBox
  }

  // The box the reopened channel reached is not the one the running turn ran on: nothing will
  // ever end that turn. Closed as interrupted, as the channel's own redial does with a box that
  // is gone, so the next message opens a turn of its own instead of waiting on a dead one.
  private endTurnOfGoneBox(): void {
    if (!this.recoveryUsed) return
    if (this._status !== "streaming" && this._status !== "cancelled") return
    this.handleEvent(lostTurnFrame(this.runningTurnId))
  }

  private handleDisconnect(error?: unknown): void {
    const connectedAt = this.connectedAt
    this.connection = null
    this.connectionReplays = false
    this.connectionAbort = null
    this.connectedAt = undefined
    this.channelRedialing = false
    this.settleBoxStateWait()
    if (this.isClosed()) return
    // Unless the turn's recovery opens it again, nothing hears the box until the next send opens
    // the channel, and the box may run a turn meanwhile (the next queued message, a routine):
    // that send reads the history first.
    this.historyBehind = true
    if (this._status !== "streaming" && this._status !== "cancelled") return
    // A running turn is never left deaf: every drop is reconnected, as a reload does, until the
    // turn ends or the channel cannot be opened. Giving up after one recovery left the Crew app
    // deaf mid-turn until a reload (iOS suspends it, the network switches). Drops in a row wait
    // longer each time; a channel that held a while starts over with an immediate reconnect.
    if (connectedAt !== undefined && Date.now() - connectedAt >= MAX_RECONNECT_DELAY_MS) {
      this.reconnects = 0
    }
    this.reconnects += 1
    this.lastDrop = error
    this.recoveryUsed = true
    const generation = this.nextRecoveryGeneration()
    const recovery: Promise<void> = this.recoverTurn(generation, this.reconnects).finally(() => {
      if (this.recoveryPromise === recovery) this.recoveryPromise = null
      this.settleChannelWaits()
    })
    this.recoveryPromise = recovery
  }

  // Read at once: a recovery still waiting to reconnect would close the turn only after its
  // wait, up to 30 s.
  private readTurnEnd(): void {
    const generation = this.nextRecoveryGeneration()
    const recovery: Promise<void> = this.recoverTurn(generation).finally(() => {
      if (this.recoveryPromise === recovery) this.recoveryPromise = null
      this.settleChannelWaits()
    })
    this.recoveryPromise = recovery
  }

  // The error a given-up turn rejects with, saying the drop that started it as the channel's own
  // redial does.
  private recoveryFailure(error: unknown): Error {
    const drop = this.lastDrop
    if (drop === undefined) return error instanceof Error ? error : new Error(errorMessage(error))
    return new Error(`${errorMessage(error)} (after: ${errorMessage(drop)})`, { cause: error })
  }

  private nextRecoveryGeneration(): number {
    this.recoveryAbort?.abort()
    this.recoveryAbort = null
    return ++this.recoveryGeneration
  }

  // `attempt` counts the drops in a row that started this recovery; none for a turn's end heard
  // live, which only reads the history.
  private async recoverTurn(generation: number, attempt = 0): Promise<void> {
    const abort = new AbortController()
    this.recoveryAbort = abort
    const wait = attempt > 0 ? reconnectDelayOf(attempt - 1) : 0
    if (wait > 0) await sleep(wait, abort.signal)
    if (
      generation !== this.recoveryGeneration ||
      this.isClosed() ||
      (this._status !== "streaming" && this._status !== "cancelled")
    ) {
      return
    }
    // A drop reopens with the replay from the newest frame heard, as the channel's own redial
    // does: the box sends what the drop missed, the stop's terminal included, and nothing twice.
    // Reopened without it, the channel went on from now: deltas went missing until the turn's
    // end and a stop's terminal was lost (dev, 2026-11-30).
    const replayFrom = attempt > 0 ? this.heardCursor : undefined
    // Only a channel that cannot be opened gives the turn up, and only from the recovery in
    // charge: a newer one may be reopening it already.
    try {
      await this.ensureChannel()
    } catch (error) {
      if (this.isClosed() || generation !== this.recoveryGeneration) return
      this.failLiveChannel(error, this.recoveryFailure(error))
      return
    }
    if (generation === this.recoveryGeneration) this.historyBehind = false
    if (replayFrom !== undefined && this.connectionReplays) {
      // The replay brings what the drop missed and the turn's end live: the history is read once,
      // for `history`, and ends nothing. Read every second until the end (dev: 49 reads, each a
      // `historyLoaded`), it also took a late row of the turn before as this turn's answer.
      await this.rereadRunningTurn().catch(() => undefined)
      return
    }
    let failedReads = 0
    while (
      generation === this.recoveryGeneration &&
      !this.isClosed() &&
      (this._status === "streaming" || this._status === "cancelled")
    ) {
      // A stop already sent makes the persisted answer the stopped turn's, not a full one.
      const reason =
        this.recoveredTerminalReason ??
        (this._status === "cancelled" ? "interrupted" : "reconciled")
      try {
        if (await this.reconcilePersistedTurn(reason)) return
        failedReads = 0
      } catch (error) {
        // A failed history read is tried again on the next poll; the channel is still up. Reads
        // failing for as long as the longest reconnect wait (a 401) give the turn up, as a channel
        // that cannot open does: with no answer to read, the turn would never end here.
        failedReads += 1
        if (failedReads * RECONCILE_DELAY_MS >= MAX_RECONNECT_DELAY_MS) {
          if (this.isClosed() || generation !== this.recoveryGeneration) return
          this.failLiveChannel(error, this.recoveryFailure(error))
          return
        }
      }
      // Polled even with no one waiting (a `send`, or a `sendAndWait` past its `timeoutMs`): the
      // turn is the session's, and only its end lets the next message have a turn of its own.
      await sleep(RECONCILE_DELAY_MS, abort.signal)
    }
  }

  private async captureTurnBaseline(): Promise<void> {
    if (!this._taskId) return
    const page = await this.dependencies.tasks.listMessages(this._taskId, {
      size: 100,
      ...HISTORY,
    })
    this.turnBaselineIds = new Set(page.content.map((message) => message.id))
  }

  private async rereadRunningTurn(): Promise<AgentMessage[] | undefined> {
    if (!this._taskId) return undefined
    const page = await this.dependencies.tasks.listMessages(this._taskId, {
      size: 100,
      ...HISTORY,
    })
    await this.rereadHistory(page)
    this.emit("historyLoaded", { history: this.history })
    return page.content
  }

  private async reconcilePersistedTurn(reason: string): Promise<boolean> {
    const content = await this.rereadRunningTurn()
    if (!content) return false
    // The Copilot writes a turn's rows while it runs (dev, 2026-10-19), and an earlier turn's
    // answer can land after the baseline was taken: a new row is not this turn's end. Only the
    // row that closes a turn, with its usage, answers it, and not one closing the turn of a prompt
    // the baseline already had. With the live terminal already heard, the turn is known to be over.
    const rows = content.filter(isChatRow)
    const recovered = rows.find(
      (message) =>
        !this.turnBaselineIds.has(message.id) &&
        message.sender !== "USER" &&
        message.type !== "TOOL_USE" &&
        (message.type === "ERROR" || this.closesThisTurn(message)),
    )
    if (!recovered) {
      if (this.recoveredTerminalReason === undefined) return false
      // The terminal was heard. One that brought usage gets its closing row a moment later; one
      // without gets none, and then the turn's newest row is its answer, as it always was.
      if (this.recoveredTerminalUsage !== undefined) {
        this.endedPollsWithoutRow += 1
        if (this.endedPollsWithoutRow < ENDED_POLLS_BEFORE_NEWEST) return false
      }
      const newest = rows.find(
        (message) =>
          !this.turnBaselineIds.has(message.id) &&
          message.sender !== "USER" &&
          message.type !== "TOOL_USE",
      )
      if (!newest) return false
      this._content = newest.content
      this.finishTurn(reason, this.recoveredTerminalUsage, this.recoveredTerminalEnd())
      return true
    }
    if (recovered.type === "ERROR") {
      const error = new AgentTaskTurnError(recovered.content)
      this.emit("error", { error: error.message, compactions: [] })
      this.failTurn(error)
      return true
    }
    this._content = recovered.content
    this.finishTurn(
      reason,
      recovered.usage ?? this.recoveredTerminalUsage,
      this.recoveredTerminalEnd(),
    )
    return true
  }

  // The history rows carry no compactions: only a terminal heard live has the turn's list.
  private recoveredTerminalEnd(): { compactions?: AgentTurnCompaction[] } {
    const compactions = this.recoveredTerminalCompactions
    return compactions ? { compactions } : {}
  }

  private closesThisTurn(message: AgentMessage): boolean {
    if (!message.usage) return false
    const prompt = message.usage.requestMessageId
    return prompt === undefined || !this.turnBaselineIds.has(prompt)
  }

  /** True once the server took the input; false when the box refused it on the stream. */
  private async sendInput(input: AgentTaskInput): Promise<boolean> {
    return (await (await this.handOver(input)).admitted) !== false
  }

  // A queue command only the box takes, clicked while the running turn's channel reconnects,
  // waits for the channel instead of failing at once: refused, the dev clicked "send now" again
  // and sent the message three more times (Crew). It goes out as before once the channel is back,
  // and fails as before once the reconnect gives up.
  // The turn it was clicked in is kept: a turn that ended during the wait (the replay may carry
  // its terminal and the next turn's start) fails it, or it would reach that next turn.
  private sendQueueCommand(input: AgentTaskInput): Promise<boolean> {
    if (!this.queueCommandTail && !this.turnChannelReconnecting()) return this.sendInput(input)
    const turn = this.turnsEnded
    const sent = (this.queueCommandTail ?? Promise.resolve())
      .then(() => this.turnChannelBack())
      .then(() => {
        if (this.turnsEnded !== turn) {
          throw new Error(
            `The Agent ${input.type} was not sent: the box channel is not connected right now.`,
          )
        }
        return this.sendInput(input)
      })
    const tail = sent.catch(() => undefined)
    this.queueCommandTail = tail
    void tail.then(() => {
      if (this.queueCommandTail === tail) this.queueCommandTail = null
    })
    return sent
  }

  // The running turn's channel is being got back: by the channel's own redial, or by the
  // session's recovery, whose wait before reopening reaches 30 s.
  private turnChannelReconnecting(): boolean {
    // A chat with no agent has no box: nothing it reopens ever takes the command.
    if (!this._task?.agentId) return false
    if (this.isClosed()) return false
    if (this._status !== "streaming" && this._status !== "cancelled") return false
    if (this.connection) return this.channelRedialing
    return this.recoveryPromise !== null || this.connectionPromise !== null
  }

  private turnChannelBack(): Promise<void> {
    if (!this.turnChannelReconnecting()) return Promise.resolve()
    return new Promise((resolve) => this.channelWaiters.push(resolve))
  }

  private settleChannelWaits(): void {
    if (this.channelWaiters.length === 0 || this.turnChannelReconnecting()) return
    const waiters = this.channelWaiters
    this.channelWaiters = []
    for (const resolve of waiters) resolve()
  }

  // Resolves once the input left this session; `admitted` then says whether the server took it.
  // Wrapped so that awaiting the hand-over does not also await the answer. `echoed` says the box
  // answers it on the channel with its `clientMessageId`, as for a message sent there.
  private async handOver(
    input: AgentTaskInput,
    clientMessageId?: string,
    steering = false,
  ): Promise<{ admitted: Promise<Admission>; echoed: boolean }> {
    if (!this._taskId) throw new Error("Agent task has not been created.")
    // A workspace the chat is not known to be bound to goes to the Copilot, which binds it or
    // refuses it; the box would not take it there. The same one again keeps the socket.
    const workspace =
      input.type === "message" && input.workspaceId != null
        ? workspaceKeyOf(input.workspaceId)
        : undefined
    const binds = workspace !== undefined && workspace !== this.boundWorkspaceId
    // While a message sent that way still waits for the box, every message follows it there, so
    // none on the socket can pass it.
    const viaCopilot = binds || (input.type === "message" && this.pendingEchoes > 0)
    const direct = viaCopilot
      ? null
      : this.dependencies.channel.send(this._taskId, boxInputOf(input), clientMessageId)
    if (direct) return { admitted: direct, echoed: true }
    // The Copilot drops `sealed`, and the box would run the turn open.
    if (input.type === "message" && input.sealed) {
      throw new AgentTaskTurnError(
        "The sealed Agent message was not sent: only the box channel can seal a turn, and it is not connected right now.",
        SEALED_TURN_UNSUPPORTED,
      )
    }
    // Only the box knows T3's input requests and subagents; the Copilot would refuse the type.
    if (input.type === "runtime-request.respond") {
      throw new Error(
        "The answer to the Agent input request was not sent: the box channel is not connected right now.",
      )
    }
    if (!COPILOT_INPUT_TYPES.has(input.type)) {
      throw new Error(
        `The Agent ${input.type} was not sent: the box channel is not connected right now.`,
      )
    }
    const turnRunning = this._status === "streaming" || this._status === "cancelled"
    // The Copilot keeps the `clientMessageId` and hands it to the box, which echoes it as on the
    // direct channel. It passes `mode` to the box too, and steers a message sent without one.
    const id = clientMessageId === undefined ? {} : { clientMessageId }
    const mode = input.type === "message" && input.mode ? { mode: input.mode } : {}
    // Unlike the model, the workspace stays on a steer: it does not restart the live session, and
    // the Copilot must see it to bind the chat or refuse another workspace.
    const workspaceField =
      input.type === "message" && input.workspaceId != null
        ? { workspaceId: input.workspaceId }
        : {}
    const rest: AgentTaskInput =
      input.type !== "message"
        ? input
        : steering && turnRunning
          ? { type: "message", content: input.content, ...workspaceField, ...mode, ...id }
          : {
              type: "message",
              content: input.content,
              ...(input.agentType ? { agentType: input.agentType } : {}),
              ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
              ...workspaceField,
              ...mode,
              ...id,
            }
    // Sent to the Copilot with the channel up: the box takes it from the Copilot and answers on the
    // channel, so it waits for that frame as a direct send does.
    const echo =
      viaCopilot && clientMessageId !== undefined
        ? this.dependencies.channel.awaitEcho(this._taskId, clientMessageId)
        : null
    // Counted before the POST, so a message sent while it is on its way already follows it.
    if (echo) this.pendingEchoes += 1
    // A refusal the Copilot answers with an error status rejects here, and the caller reports it.
    try {
      await this.dependencies.tasks.sendInput(this._taskId, rest)
    } catch (error) {
      if (echo) this.pendingEchoes -= 1
      echo?.withdraw(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
    if (!echo) {
      if (workspace !== undefined) this.boundWorkspaceId = workspace
      return { admitted: Promise.resolve(true), echoed: false }
    }
    // The 202 comes once the Copilot bound the workspace and listed the message, before the box
    // took it (mitra-copilot StreamRelayService.routeUserMessage). Until the box echoes it, every
    // next message goes the same way, so none can pass this one on the socket. A missing echo is
    // no failure, the Copilot holds the message, but no sign of where it went either: it is
    // `held`, and only a frame naming it places it in a turn.
    const admitted = echo.admitted.then(
      (taken): Admission => {
        this.pendingEchoes -= 1
        if (taken && workspace !== undefined) this.boundWorkspaceId = workspace
        return taken
      },
      (): Admission => {
        this.pendingEchoes -= 1
        return "held"
      },
    )
    return { admitted, echoed: true }
  }

  private async prepareSend(waiter?: TurnWaiter): Promise<void> {
    if (this.openingPromise && !(await this.openingPromise)) {
      throw new Error("Agent task session could not be opened.")
    }
    await this.ensureTask()
    await this.untilAnswered(async () => {
      if (!this.isClosed()) await this.reopenChannel()
    }, waiter)
  }

  // What a message needs before it leaves (the channel, the turn's baseline) is asked again on
  // the concrete SDK's pace when the request got no response, so the message waits for the
  // network instead of failing; the ones sent after it wait their turn behind it. Not the task's
  // creation: with no idempotency key, a create that reached the server and lost its response
  // would make a second chat. A close during the wait sends nothing: with no network, one last
  // try would fail too, or be held by the concrete SDK for a session nobody hears.
  private async untilAnswered(step: () => Promise<void>, waiter?: TurnWaiter): Promise<void> {
    let retry: AgentUnansweredRetry | undefined
    for (;;) {
      try {
        await step()
        return
      } catch (error) {
        const pace = this.dependencies.retryUnanswered
        if (!pace || !(error instanceof TypeError) || !this._taskId) throw error
        retry ??= pace()
        let again = false
        if (!this.isClosed()) {
          this.unansweredWaiter = waiter
          try {
            again = await retry({ taskId: this._taskId, error }, this.closing.signal)
          } catch (paceError) {
            // A pace that rejects on the close's abort still ends as never sent below.
            if (!this.isClosed()) throw paceError
          } finally {
            this.unansweredWaiter = undefined
          }
        }
        if (this.isClosed()) throw neverSentError()
        if (!again) throw error
      }
    }
  }

  // After an idle drop the box may have run turns nobody heard: reread the history and replay
  // from its end, as `session({ taskId })` does. A failed read is reported and the channel opens
  // without a replay.
  private async reopenChannel(): Promise<void> {
    const turnRunning = this._status === "streaming" || this._status === "cancelled"
    if (this.historyBehind && !turnRunning && !this.connection && !this.connectionPromise) {
      // Messages sent together read once, and all wait for the replay point before the channel.
      this.catchUp ??= this.readHistoryBehind().finally(() => {
        this.catchUp = null
      })
      await this.catchUp
      if (this.isClosed()) return
    }
    await this.ensureChannel()
  }

  private async readHistoryBehind(): Promise<void> {
    try {
      await this.loadHistory(this.historyLimit === undefined ? {} : { limit: this.historyLimit })
    } catch (error) {
      // With no network the channel would fail right after: the message waits and reads again,
      // instead of an error on every try.
      if (error instanceof TypeError && this.dependencies.retryUnanswered) throw error
      if (!this.isClosed()) this.emitError("Failed to reread Agent history", error)
      return
    }
    this.historyBehind = false
    if (!this.connection && !this.connectionPromise) {
      this.openingCursor = historyCursorOf(this._history)
    }
  }

  private handleEvent(event: AgentTaskEvent): void {
    // The box's own mark to this client, out of its log: never an event of the session.
    if (event.type === "stateSent") {
      this.boxStateSent()
      return
    }
    // The channel's own redial of a running turn is a new connection too. Not the hello: the
    // channel hands it over only after asking for the replay, which the box may answer first.
    if (event.type === "channelReconnecting") {
      this.expectBoxState()
      this.channelRedialing = true
    } else if (event.type === "channelConnected") {
      this.channelRedialing = false
      this.settleChannelWaits()
    }
    this.emit("raw", event)
    const payload = asObject(event.payload)
    const otherBox = this.noteHeard(event, payload)
    if (otherBox) this.dropSpawnsAhead()
    // Counted before any check that skips a line this session already applied: the box's state
    // after a reopen repeats them.
    if (event.type === "messageQueued") this.noteReportedQueued(payload)
    if (payload && isSubagentFrame(event)) {
      this.handleSubagentFrame(event, payload)
      return
    }
    const lifecycle = asObject(payload?.lifecycle)
    if (this.endsQueuedMessage(event, payload, lifecycle)) return
    if (this.repeatsTheRunningTurn(event, lifecycle)) return
    if (event.type === "stepStart" || event.type === "steer") {
      // A box that names no message is answering ours: it decides one message at a time. Steered
      // into a turn another client opened, ours goes on in that turn, whose frames before the
      // `steer` were not ours but whose next ones are.
      const id = lifecycle?.clientMessageId
      if (id === this.openingMessageId || (id === undefined && event.type === "stepStart")) {
        this.openingAwaitsStart = false
        this.forgetFinishedTurn(lifecycle)
      } else if (event.type === "stepStart" && this.openingAwaitsStart) {
        this.openingQueuedBehind()
      }
    } else if (
      this.openingAwaitsStart &&
      TURN_TAIL_TYPES.has(event.type) &&
      typeof lifecycle?.turnId === "string"
    ) {
      this.rememberFinishedTurn(lifecycle)
    }
    switch (event.type) {
      // A box transmite o texto do agente ao vivo em `textDelta` e grava o mesmo texto no log
      // como `textChunk`. Uma repeticao depois de uma queda devolve chunks, entao trata-los como
      // texto e o que faz a resposta recuperada aparecer; sem isso ela chega e morre aqui.
      case "textDelta":
      case "textChunk":
        this.consumeDelta(event, payload, "text")
        break
      case "thinking":
        this.consumeDelta(event, payload, "thinking")
        break
      case "toolCall":
        if (!this.isFinishedTurnFrame(lifecycle)) this.emitTool(event, payload, "call")
        break
      // A result can come after its turn ended: a subagent in the background settles later, and
      // the box sends its result under the turn that called it. It reaches the app as that tool's
      // result and touches no turn.
      case "toolResult":
        this.emitTool(event, payload, "result")
        break
      case "workspace":
        this.emit("workspace", {
          payload: event.payload,
          timestamp: event.timestamp,
          ...sequenceOf(event),
        })
        break
      case "stepStart":
        if (!this.isFinishedTurnFrame(lifecycle)) {
          this.liveQuestion(event, payload?.text, lifecycle?.clientMessageId)
          if (typeof lifecycle?.turnId === "string") this.runningTurnId = lifecycle.turnId
        }
        // The box announcing a turn is what starts one, with its content clean: whether a message
        // steered or got a turn of its own is the box's call, never this session's timing. A
        // message sent right after a `turnEnd`, before the previous one's admission was heard,
        // must not take the text of the turn that ended.
        if (
          typeof lifecycle?.turnId === "string" &&
          !this.isFinishedTurnFrame(lifecycle) &&
          this._status !== "streaming" &&
          this._status !== "cancelled"
        ) {
          this.openTurnFor(undefined, {
            ...(typeof payload?.text === "string" ? { text: payload.text } : {}),
            ...(typeof lifecycle.clientMessageId === "string"
              ? { clientMessageId: lifecycle.clientMessageId }
              : {}),
            ...pieceIdentityOf(event, payload),
          })
        }
        this.leaveQueue(lifecycle?.clientMessageId)
        this.steerOpenedBy(asObject(payload?.lifecycle))
        this.acceptNamed(lifecycle?.clientMessageId)
        break
      case "steer":
        this.liveQuestion(event, payload?.text, lifecycle?.clientMessageId)
        this.leaveQueue(lifecycle?.clientMessageId)
        this.steerOpenedBy(lifecycle)
        this.acceptNamed(lifecycle?.clientMessageId)
        this.emit("steered", {
          text: typeof payload?.text === "string" ? payload.text : "",
          messageId: typeof payload?.messageId === "string" ? payload.messageId : "",
          ...(typeof payload?.turnId === "string" ? { turnId: payload.turnId } : {}),
          ...sequenceOf(event),
          ...(typeof lifecycle?.clientMessageId === "string"
            ? { clientMessageId: lifecycle.clientMessageId }
            : {}),
        })
        break
      case "hello": {
        const lastSequence = payload?.lastSequence
        if (typeof payload?.boxLog === "number") this.channelLog = payload.boxLog
        const history = historyCursorOf(this._history)
        const rowsLog = [...this._history]
          .reverse()
          .find((item) => item.boxLog !== undefined)?.boxLog
        if (
          (typeof payload?.boxLog === "number" &&
            rowsLog !== undefined &&
            payload.boxLog !== rowsLog) ||
          (typeof lastSequence === "number" &&
            history !== undefined &&
            lastSequence < history.sequence)
        ) {
          this.rowsInChannelLog = false
        }
        if (otherBox) this.endTurnOfGoneBox()
        break
      }
      case "backgroundTasks":
        this._backgroundTasks = backgroundTasksOf(payload?.tasks)
        this.emit("backgroundTasks", { tasks: this._backgroundTasks })
        break
      case "messageQueued":
        if (payload?.cancelled === true) {
          this.cancelQueued(payload, lifecycle)
          break
        }
        this.applyQueued(event, payload, lifecycle)
        this.steerQueuedBy(asObject(payload?.lifecycle))
        this.acceptNamed(lifecycle?.clientMessageId)
        break
      case "subagentUpdate":
        this.applySubagent(event, payload)
        break
      case "providerUsage": {
        const usage = providerUsageOf(payload)
        if (usage) this.emit("providerUsage", usage)
        break
      }
      case "stepFinish": {
        const reason = typeof payload?.reason === "string" ? payload.reason : "unknown"
        const lifecycle = payload?.lifecycle as Record<string, unknown> | undefined
        const usage = agentTurnUsageOf(payload?.usage)
        // A turn already ended (closed here when its box went away, then again by the new box)
        // must not end the turn running now.
        const finished = typeof lifecycle?.turnId === "string" ? lifecycle.turnId : undefined
        if (finished !== undefined && this.finishedTurnIds.includes(finished)) break
        // A box terminal that names no turn cannot end one the box named. A box asked to replay
        // past its log ends with such a frame the turn of a box that is gone, and the turn
        // running now was another one (dev, 2026-10-20).
        if (finished === undefined && lifecycle && this.turnIds.size > 0) break
        // The box answers a stop with `interrupted` and `interruptTerminal`: that is the
        // acknowledgement the cancel timer waits for. Ignoring it (dev, 2026-09-13) ended every
        // cancel on the safety timeout with the turn already gone on the server.
        const compactions = agentTurnCompactionsOf(payload?.compactions)
        const end = {
          ...sequenceOf(event),
          ...(finished === undefined ? {} : { turnId: finished }),
          compactions,
        }
        if (reason === "interrupted" || lifecycle?.interruptTerminal === true) {
          this.rememberFinishedTurn(lifecycle)
          this.finishTurn("interrupted", usage, end)
          break
        }
        if (reason === "stop" || reason === "endTurn") {
          this.rememberFinishedTurn(lifecycle)
          if (this.heardWithGaps) {
            this.recoveredTerminalReason = reason
            this.recoveredTerminalUsage = usage
            this.recoveredTerminalCompactions = compactions
            this.readTurnEnd()
          } else {
            this.finishTurn(reason, usage, end)
          }
        }
        break
      }
      case "error": {
        const code = typeof payload?.code === "string" ? payload.code : undefined
        const message =
          typeof payload?.message === "string" ? payload.message : "Agent returned an error."
        const compactions = agentTurnCompactionsOf(payload?.compactions)
        // The error that ends the turn carries the turn's list, as a `turnEnd` would; a refusal
        // that leaves the turn running is about no turn's end and carries none.
        const endsTurn = this.boxErrorEndsTurn(payload, message, code)
        this.emit("error", {
          ...(code ? { code } : {}),
          error: message,
          ...sequenceOf(event),
          ...(endsTurn ? { compactions } : {}),
        })
        if (endsTurn) this.failTurn(new AgentTaskTurnError(message, code, compactions))
        break
      }
      case "contextCompacted":
        // Its turn already ended here, so this is a repeat of a compaction that end listed.
        if (!this.isFinishedTurnFrame(lifecycle)) this.emitCompaction(event, payload)
        break
      case "approval":
      case "user_input_request":
        this.liveRequest(event, payload)
        break
      case "notification":
        this.liveRequest(event, payload)
        if (payload) {
          this.emit("notification", {
            ...(payload as AgentNotification),
            ...pieceIdentityOf(event, payload),
          })
        }
        break
      case "plan":
        if (payload && this.livePlan(event, payload)) {
          this.emit("plan", {
            ...(payload as AgentPlan),
            ...planFieldsOf(payload),
            ...pieceIdentityOf(event, payload),
          })
        }
        break
      default:
        break
    }
  }

  // The box admits every message with a `messageQueued` of no position; only one with a position
  // is in T3's queue.
  private applyQueued(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    lifecycle: Record<string, unknown> | null,
  ): void {
    const id = payload?.clientMessageId ?? lifecycle?.clientMessageId
    const position = payload?.position
    if (typeof id !== "string" || typeof position !== "number") return
    const known = this.queueItems.find((item) => item.id === id)
    if (this.alreadyApplied(known?.sequence, event)) return
    const item: AgentQueueItem = {
      id,
      text: typeof payload?.text === "string" ? payload.text : (known?.text ?? ""),
      createdAt: known?.createdAt ?? event.timestamp,
      position,
      ...(typeof payload?.queueHeld === "boolean" ? { queueHeld: payload.queueHeld } : {}),
      ...sequenceOf(event),
      ...(typeof lifecycle?.turnId === "string" ? { turnId: lifecycle.turnId } : {}),
    }
    this.queueItems = known
      ? this.queueItems.map((current) => (current === known ? item : current))
      : [...this.queueItems, item]
    this.emit("queueChange", { queue: this.queue })
  }

  // The box took the message out of T3's queue on a `queued-run.cancel`, with no terminal of its
  // own: it leaves the queue and only its own `sendAndWait` ends. The message that opened this
  // session's turn was that turn, still waiting behind another one, which ends with it.
  private cancelQueued(
    payload: Record<string, unknown>,
    lifecycle: Record<string, unknown> | null,
  ): void {
    const id = payload.clientMessageId ?? lifecycle?.clientMessageId
    if (typeof id !== "string") return
    this.leaveQueue(id)
    const cancelled = new AgentTaskTurnError("The queued Agent message was cancelled.")
    if (id === this.openingMessageId) {
      this.cancelOpening(cancelled)
      return
    }
    const steered = [...this.steers, ...this.strayedSteers].find(
      (pending) => pending.clientMessageId === id,
    )
    if (!steered) return
    this.forgetSteer(steered)
    steered.waiter?.reject(cancelled)
  }

  // A frame naming one of this session's messages in flight is the box taking it.
  private acceptNamed(id: unknown): void {
    if (typeof id !== "string") return
    // The box took the opening message: from here a new message is the box's to place, not one
    // this session holds as a steer because the admission had not reached it yet.
    if (id === this.openingMessageId) this.dispatching = false
    const ours =
      id === this.openingMessageId ||
      [...this.steers, ...this.strayedSteers].some((pending) => pending.clientMessageId === id)
    if (ours) this.acceptOnce(id)
  }

  private acceptOnce(id: string): void {
    this.deliveryEnded(id, "sent")
    if (this.acceptedIds.includes(id)) return
    this.acceptedIds.push(id)
    if (this.acceptedIds.length > 32) this.acceptedIds.shift()
    this.emit("accepted", {})
  }

  // As in T3, cancelling a queued run only takes that run out: no turn ends with it. The message
  // this session opened its turn with never ran, so only its own `sendAndWait` is rejected. A
  // message of this session still queued behind it keeps the session waiting for the turn the
  // box opens for it; with none, nothing of this session runs and it goes back to idle.
  private cancelOpening(cancelled: AgentTaskTurnError): void {
    this.openingMessageId = undefined
    if (!this.openingAwaitsStart) return
    this.openingAwaitsStart = false
    this.activeWaiter?.reject(cancelled)
    this.activeWaiter = undefined
    if (this._status !== "streaming" && this._status !== "cancelled") return
    if (this.steers.length === 0 && this.strayedSteers.length === 0) this.setStatus("idle")
  }

  // After a replay the box sends the queue and the subagents as they are, each a copy of the line
  // that said it last, with that line's sequence: state this session may already hold.
  private alreadyApplied(applied: number | undefined, event: AgentTaskEvent): boolean {
    return applied !== undefined && typeof event.sequence === "number" && event.sequence <= applied
  }

  private leaveQueue(id: unknown): AgentQueueItem | undefined {
    const item = this.queueItems.find((current) => current.id === id)
    if (!item) return undefined
    this.queueItems = this.queueItems.filter((current) => current !== item)
    this.emit("queueChange", { queue: this.queue })
    return item
  }

  // A queued message that ends before running (taken out of the queue, or dropped by T3) closes
  // with a terminal of its own while another turn may run: it leaves the queue and ends its own
  // `sendAndWait`, and the running turn goes on. The opening message of this session's turn is
  // that turn, and ends it as before.
  private endsQueuedMessage(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    lifecycle: Record<string, unknown> | null,
  ): boolean {
    // A refusal names no turn: the box refusing a cancel or edit leaves the message where it is.
    if ((event.type !== "error" && event.type !== "stepFinish") || !lifecycle) return false
    const id = payload?.clientMessageId ?? lifecycle.clientMessageId
    const turnId = lifecycle.turnId
    const item = this.queueItems.find(
      (current) => current.id === id || (turnId !== undefined && current.turnId === turnId),
    )
    if (!item) return false
    this.leaveQueue(item.id)
    if (item.id === this.openingMessageId) return false
    const message =
      typeof payload?.message === "string"
        ? payload.message
        : "The queued Agent message ended before it ran."
    if (event.type === "error") {
      const code = typeof payload?.code === "string" ? payload.code : undefined
      this.emit("error", { ...(code ? { code } : {}), error: message, ...sequenceOf(event) })
    }
    const steered = [...this.steers, ...this.strayedSteers].find(
      (pending) => pending.clientMessageId === item.id,
    )
    if (steered) {
      this.forgetSteer(steered)
      steered.waiter?.reject(new AgentTaskTurnError(message))
    }
    return true
  }

  private repeatsTheRunningTurn(
    event: AgentTaskEvent,
    lifecycle: Record<string, unknown> | null,
  ): boolean {
    if (this._status !== "streaming" && this._status !== "cancelled") return false
    if (STATE_FRAME_TYPES.has(event.type)) return false
    const turnId = lifecycle?.turnId
    if (typeof turnId !== "string") return false
    if (typeof event.sequence === "number") {
      if (this.turnIds.has(turnId) && event.sequence <= this.turnSequenceHigh) return true
      this.turnSequenceHigh = Math.max(this.turnSequenceHigh, event.sequence)
    }
    this.turnIds.add(turnId)
    return false
  }

  // A refused steer is handed its refusal here, for the send that waits on it.
  private boxErrorEndsTurn(
    payload: Record<string, unknown> | null,
    message: string,
    code: string | undefined,
  ): boolean {
    // The box refused an answer to a T3 input request, or a queue command: T3 still waits on
    // that request, the queued message stays where it is, and no turn ends.
    if (!payload?.lifecycle && payload?.requestId !== undefined) return false
    if (typeof payload?.command === "string") return false
    // A refusal names no turn. One naming a message other than the turn's opening one is
    // that message's: the box refused it and the turn goes on. A box that names none:
    // once the turn that runs was accepted, one arriving with a steer pending is the steer's.
    const refused = payload?.lifecycle ? undefined : payload?.clientMessageId
    if (typeof refused === "string") {
      if (refused !== this.openingMessageId) {
        const steered = [...this.steers, ...this.strayedSteers].find(
          (pending) => pending.clientMessageId === refused,
        )
        if (steered) steered.refusal = new AgentTaskTurnError(message, code)
        // A held message has no admission left to hand the refusal to: it ends here, and the
        // running turn, which is not its own, goes on.
        if (steered?.held && !steered.taken) {
          this.forgetSteer(steered)
          this.deliveryEnded(steered.clientMessageId, "failed")
          steered.waiter?.reject(steered.refusal)
        }
        return false
      }
    } else if (!payload?.lifecycle && !this.dispatching && this.pendingSteers > 0) return false
    return this._status === "streaming" || this._status === "cancelled"
  }

  private isFinishedTurnFrame(lifecycle: Record<string, unknown> | null): boolean {
    const turnId = lifecycle?.turnId
    return typeof turnId === "string" && this.finishedTurnIds.includes(turnId)
  }

  private forgetFinishedTurn(lifecycle: Record<string, unknown> | null): void {
    const turnId = lifecycle?.turnId
    if (typeof turnId !== "string") return
    const index = this.finishedTurnIds.indexOf(turnId)
    if (index >= 0) this.finishedTurnIds.splice(index, 1)
  }

  private rememberFinishedTurn(lifecycle: Record<string, unknown> | null | undefined): void {
    const turnId = typeof lifecycle?.turnId === "string" ? lifecycle.turnId : null
    if (!turnId) return
    this.finishedTurnIds.push(turnId)
    if (this.finishedTurnIds.length > 8) this.finishedTurnIds.shift()
  }

  private consumeDelta(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    kind: "text" | "thinking",
  ): void {
    const lifecycle = asObject(payload?.lifecycle)
    const turnId = typeof lifecycle?.turnId === "string" ? lifecycle.turnId : null
    if (turnId && this.finishedTurnIds.includes(turnId)) return
    // A lifecycle that names no turn on a session with no turn running is text the server
    // flushed after settling a turn (the box does that after a stop). Frames with no lifecycle
    // at all come from servers that never carry one, and those still open a turn as before.
    const idle = this._status !== "streaming" && this._status !== "cancelled"
    if (idle && lifecycle && !turnId) return
    const text = typeof payload?.text === "string" ? payload.text : ""
    if (this._status !== "streaming" && this._status !== "cancelled") {
      this.setStatus("streaming")
      this.emit("turnStart", {})
    }
    if (kind === "text") this._content += text
    this.liveText(event, payload, kind)
    this.emit("delta", {
      delta: text,
      kind,
      ...itemDeltaOf(payload),
      ...pieceIdentityOf(event, payload),
    })
  }

  private emitTool(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    phase: "call" | "result",
  ): void {
    const tool = toolEventOf(event, payload, phase)
    this.liveTool(tool, event)
    this.emit("tool", tool)
  }

  // The conversation as it happens: the box's frames grow `history` while a turn runs, one item
  // per piece of T3, the same pieces the Copilot records and the reload at the turn's end brings
  // back in the same order. A piece the loaded history already has keeps growing in place, and a
  // frame it already holds (a replay after a reconnect or an F5) changes nothing.
  private livePiece(
    match: (item: AgentTimelineItem) => boolean,
    create: () => AgentTimelineItem,
    update: (item: AgentTimelineItem) => AgentTimelineItem,
  ): void {
    const index = this._history.findIndex(match)
    const current = this._history[index]
    if (current === undefined) this._history.push(create())
    else this._history[index] = update(current)
  }

  // The question enters the conversation where the box took it: its turn's `stepStart`, or the
  // `steer` that took it into the running turn. Until then it is in `queue`.
  private liveQuestion(event: AgentTaskEvent, boxText: unknown, clientMessageId: unknown): void {
    const id = typeof clientMessageId === "string" ? clientMessageId : undefined
    // The question as the person wrote it, as the Copilot records it: the box has the text T3 ran,
    // which after a box that died carries the recovered context ahead of it.
    const text = (id !== undefined ? this.sentTexts.get(id) : undefined) ?? boxText
    if (typeof text !== "string" || !text) return
    const sequence = typeof event.sequence === "number" ? event.sequence : undefined
    if ((id === undefined || !this.sentTexts.has(id)) && this.beforeLoadedRows(sequence)) return
    this.livePiece(
      (item) =>
        item.kind === "user" &&
        ((id !== undefined && item.clientMessageId === id) ||
          (sequence !== undefined && item.sequence === sequence && item.text === text)),
      () => ({
        id: `live:user:${id ?? sequence ?? this._history.length}`,
        kind: "user",
        text,
        at: liveAtOf(event),
        ...(sequence === undefined ? {} : { sequence }),
        ...(id === undefined ? {} : { clientMessageId: id }),
      }),
      (item) => item,
    )
  }

  // Every connection to the box brings the running turn's `stepStart` again, and a history loaded
  // while that turn ran can start after its question (mitra-core-sdk#140: 121 rows after it, a
  // page of 100). Before the oldest row the history holds, with older rows still on the server,
  // the question is one of those rows, and `loadOlder` brings it in its place.
  private beforeLoadedRows(sequence: number | undefined): boolean {
    if (sequence === undefined || !this._hasOlder || !this.rowsInChannelLog) return false
    const rows = this._history.filter(
      (item) => !item.id.startsWith("live:") && typeof item.sequence === "number",
    )
    const oldest = rows[0]
    const newest = rows[rows.length - 1]
    if (oldest?.sequence === undefined || oldest.boxLog !== newest?.boxLog) return false
    return sequence < oldest.sequence
  }

  private liveText(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    kind: "text" | "thinking",
    parentToolId?: string,
  ): void {
    const itemId = typeof payload?.itemId === "string" ? payload.itemId : undefined
    if (itemId === undefined) return
    const piece =
      itemDeltaOf(payload).itemDelta ?? (typeof payload?.text === "string" ? payload.text : "")
    const itemKind = kind === "thinking" ? "reasoning" : "agent"
    const sequence = typeof event.sequence === "number" ? event.sequence : undefined
    this.livePiece(
      (item) => item.kind === itemKind && item.itemId === itemId,
      () => ({
        id: `live:${itemKind}:${itemId}`,
        kind: itemKind,
        text: piece,
        at: liveAtOf(event),
        itemId,
        ...(sequence === undefined ? {} : { sequence }),
        ...parentToolIdOf(parentToolId),
      }),
      (item) => {
        const held = item.lastSequence ?? item.sequence
        if (!("text" in item) || (sequence !== undefined && held !== undefined && sequence <= held))
          return item
        return {
          ...item,
          text: item.text + piece,
          ...(sequence === undefined ? {} : { lastSequence: sequence }),
        }
      },
    )
  }

  private liveTool(tool: AgentToolEvent, event: AgentTaskEvent): void {
    const toolId = tool.toolId
    if (toolId === undefined) return
    // The call and the result are each an item where it came, as the stream sends them and the
    // Copilot records them (two rows, as in 0.2.13): a result is not moved up onto its call.
    this.livePiece(
      (item) =>
        item.kind === "tool" && item.tool.toolId === toolId && item.tool.phase === tool.phase,
      () => ({
        id: tool.phase === "result" ? `live:tool:${toolId}:result` : `live:tool:${toolId}`,
        kind: "tool",
        tool,
        at: liveAtOf(event),
        ...(tool.sequence === undefined ? {} : { sequence: tool.sequence }),
        ...(tool.itemId === undefined ? {} : { itemId: tool.itemId }),
      }),
      (item) =>
        item.kind === "tool"
          ? { ...item, tool: { ...item.tool, ...tool, input: tool.input ?? item.tool.input } }
          : item,
    )
  }

  // An approval or a question T3 asks mid-turn enters where it came, with the frame's payload as
  // it came, as the Copilot records it (`APPROVAL` and `USER_INPUT_REQUEST` rows). It still
  // reaches the app as a `raw` event, as before.
  private liveRequest(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    parentToolId?: string,
  ): void {
    if (!payload) return
    const kind =
      event.type === "approval"
        ? "approval"
        : event.type === "notification"
          ? "notification"
          : "userInputRequest"
    const itemId = typeof payload.itemId === "string" ? payload.itemId : undefined
    const sequence = typeof event.sequence === "number" ? event.sequence : undefined
    if (itemId === undefined && sequence === undefined) return
    this.livePiece(
      (item) =>
        item.kind === kind &&
        (itemId !== undefined ? item.itemId === itemId : item.sequence === sequence),
      () => {
        const item = {
          id: `live:${kind}:${itemId ?? sequence}`,
          payload,
          at: liveAtOf(event),
          ...(sequence === undefined ? {} : { sequence }),
          ...(itemId === undefined ? {} : { itemId }),
          ...parentToolIdOf(parentToolId),
        }
        return kind === "notification"
          ? { ...item, kind, ...notificationFieldsOf(payload) }
          : { ...item, kind }
      },
      (item) => item,
    )
  }

  // T3 sends the list whole on each update: the item takes the last one where it first came, as
  // the Copilot's row does. An update the item already holds (a replay after the history) leaves
  // it as it is and answers false.
  private livePlan(event: AgentTaskEvent, payload: Record<string, unknown>): boolean {
    const itemId = typeof payload.itemId === "string" ? payload.itemId : undefined
    const sequence = typeof event.sequence === "number" ? event.sequence : undefined
    if (itemId === undefined && sequence === undefined) return true
    let applied = true
    this.livePiece(
      (item) =>
        item.kind === "plan" &&
        (itemId !== undefined ? item.itemId === itemId : item.sequence === sequence),
      () => ({
        id: `live:plan:${itemId ?? sequence}`,
        kind: "plan",
        payload,
        ...planFieldsOf(payload),
        at: liveAtOf(event),
        ...(sequence === undefined ? {} : { sequence }),
        ...(itemId === undefined ? {} : { itemId }),
      }),
      (item) => {
        const held = item.lastSequence ?? item.sequence
        if (sequence !== undefined && held !== undefined && sequence <= held) {
          applied = false
          return item
        }
        const fields = planFieldsOf(payload)
        const next = {
          ...(item as Extract<AgentTimelineItem, { kind: "plan" }>),
          payload,
          ...fields,
          ...(sequence === undefined ? {} : { lastSequence: sequence }),
        }
        if (fields.explanation === undefined) delete next.explanation
        return next
      },
    )
    return applied
  }

  // A child thread's frames are the subagent's conversation: they open no turn and settle no
  // message. Its text and tools still reach `delta`, `content` and `tool` as they did in 0.2.13,
  // which knew no subagents, so an app that only bumps the version sees what it saw before.
  private handleSubagentFrame(event: AgentTaskEvent, payload: Record<string, unknown>): void {
    const parentToolId = payload.parentToolId as string
    switch (event.type) {
      case "textDelta":
      case "textChunk":
      case "thinking": {
        const delta = typeof payload.text === "string" ? payload.text : ""
        const kind = event.type === "thinking" ? "thinking" : "text"
        const identity = { ...itemDeltaOf(payload), ...pieceIdentityOf(event, payload) }
        if (kind === "text") this._content += delta
        this.liveText(event, payload, kind, parentToolId)
        this.emit("delta", { delta, kind, parentToolId, ...identity })
        this.emit("subagentDelta", { parentToolId, delta, kind, ...identity })
        break
      }
      case "toolCall":
      case "toolResult": {
        const tool = {
          ...toolEventOf(event, payload, event.type === "toolCall" ? "call" : "result"),
          parentToolId,
        }
        this.liveTool(tool, event)
        this.emit("tool", tool)
        this.emit("subagentTool", tool)
        break
      }
      case "approval":
      case "user_input_request":
        this.liveRequest(event, payload, parentToolId)
        break
      case "contextCompacted":
        this.emitCompaction(event, payload, parentToolId)
        break
      default:
        break
    }
  }

  private emitCompaction(
    event: AgentTaskEvent,
    payload: Record<string, unknown> | null,
    parentToolId?: string,
  ): void {
    const compaction = agentTurnCompactionOf(payload)
    if (!compaction) return
    this.emit("contextCompacted", {
      ...compaction,
      ...pieceIdentityOf(event, payload),
      ...parentToolIdOf(parentToolId),
    })
  }

  private applySubagent(event: AgentTaskEvent, payload: Record<string, unknown> | null): void {
    const subagentId = payload?.subagentId
    const toolId = payload?.toolId
    if (typeof subagentId !== "string" || typeof toolId !== "string") return
    if (this.alreadyApplied(this.subagentSequences.get(subagentId), event)) return
    if (typeof event.sequence === "number") this.subagentSequences.set(subagentId, event.sequence)
    // T3 can report a subagent without a status; it keeps the one it had.
    const status =
      typeof payload?.status === "string"
        ? payload.status
        : this.subagentsById.get(subagentId)?.status
    if (status === undefined) return
    const startedAt = epochOf(payload?.startedAt)
    const endedAt = epochOf(payload?.endedAt)
    const subagent: AgentSubagent = {
      subagentId,
      toolId,
      status,
      ...(typeof payload?.progress === "string" ? { progress: payload.progress } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(endedAt !== undefined ? { endedAt } : {}),
      ...(typeof payload?.childThreadId === "string"
        ? { childThreadId: payload.childThreadId }
        : {}),
    }
    this.subagentsById.set(subagentId, subagent)
    const opened = this.openSpawnOffPage(toolId, payload?.opening, event)
    this.writeSubagentOnSpawn(subagent)
    if (opened) this.emit("historyLoaded", { history: this.history })
    this.emit("subagent", { ...subagent, ...sequenceOf(event) })
  }

  // The card of a subagent is its spawn row, which a reopen does not load when it is older than
  // the page (Crew, F5). The box's state then says how the subagent opened (`opening`: the
  // `toolCall` frame and its `sequence`), and that call enters as its live frame would, ahead of
  // the oldest row: the row `loadOlder` brings takes its place (`samePiece`). A box that does not
  // send `opening`, or a history that has the spawn, is left as it was.
  private openSpawnOffPage(toolId: string, opening: unknown, event: AgentTaskEvent): boolean {
    const open = asObject(opening)
    const call = asObject(open?.toolCall)
    // Without its item id, the row `loadOlder` brings could not take its place: two cards.
    if (call?.toolId !== toolId || typeof call.itemId !== "string") return false
    if (this._history.some((item) => item.kind === "tool" && item.tool.toolId === toolId)) {
      return false
    }
    const frame: AgentTaskEvent = {
      type: "toolCall",
      payload: call,
      timestamp: event.timestamp,
      ...(typeof open?.sequence === "number" ? { sequence: open.sequence } : {}),
    }
    const end = this._history.length
    this.liveTool(toolEventOf(frame, call, "call"), frame)
    const [spawn] = this._history.splice(end, 1)
    if (spawn === undefined) return false
    // Ahead of the oldest row (with none, after the cards already opened), in the box's order
    // among those cards.
    let at = this._history.findIndex((item) => !item.id.startsWith("live:"))
    if (at < 0) {
      at = 0
      this._history.forEach((item, index) => {
        if (this.isSpawnAhead(item)) at = index + 1
      })
    }
    while (at > 0) {
      const before = this._history[at - 1]
      if (!this.isSpawnAhead(before) || before?.sequence === undefined) break
      if (spawn.sequence === undefined || before.sequence <= spawn.sequence) break
      at -= 1
    }
    this._history.splice(at, 0, spawn)
    this.spawnsAhead.add(toolId)
    return true
  }

  private isSpawnAhead(item: AgentTimelineItem | undefined): boolean {
    return (
      item?.kind === "tool" &&
      item.id.startsWith("live:") &&
      item.tool.phase === "call" &&
      item.tool.toolId !== undefined &&
      this.spawnsAhead.has(item.tool.toolId)
    )
  }

  private spawnsAheadOfRows(): AgentTimelineItem[] {
    return this._history.filter((item) => this.isSpawnAhead(item))
  }

  // The cards a reopen opened are the previous log's: a box on another log never ends their
  // subagents, so a reread would keep them running ahead of its rows. The new box's state, which
  // follows its `hello`, opens its own.
  private dropSpawnsAhead(): void {
    if (this.spawnsAhead.size === 0) return
    const before = this._history.length
    this._history = this._history.filter((item) => !this.isSpawnAhead(item))
    this.spawnsAhead.clear()
    if (this._history.length !== before) this.emit("historyLoaded", { history: this.history })
  }

  // A card leaves the set once its row took its place or a reread dropped it.
  private forgetSpawnsAhead(): void {
    for (const toolId of this.spawnsAhead) {
      const held = this._history.some(
        (item) => item.kind === "tool" && item.tool.toolId === toolId && this.isSpawnAhead(item),
      )
      if (!held) this.spawnsAhead.delete(toolId)
    }
  }

  // The call that spawned it carries its last state, as the history records it.
  private writeSubagentOnSpawn(subagent: AgentSubagent): void {
    const { toolId, subagentId, status } = subagent
    const index = this._history.findIndex(
      (item) => item.kind === "tool" && item.tool.toolId === toolId,
    )
    const spawn = this._history[index]
    if (spawn?.kind === "tool") {
      this._history[index] = {
        ...spawn,
        subagent: {
          ...spawn.subagent,
          toolId,
          subagentId,
          status,
          ...(subagent.progress === undefined ? {} : { progress: subagent.progress }),
          ...(subagent.childThreadId === undefined
            ? {}
            : { childThreadId: subagent.childThreadId }),
        },
      }
    }
  }

  private finishTurn(
    reason: string,
    usage?: AgentTurnUsage,
    end: { sequence?: number; turnId?: string; compactions?: AgentTurnCompaction[] } = {},
  ): void {
    if (this._status !== "streaming" && this._status !== "cancelled") return
    if (this.cancelTimer) clearTimeout(this.cancelTimer)
    this.cancelTimer = null
    this.nextRecoveryGeneration()
    const task = this._task
    if (!task) {
      const error = new Error("Agent turn ended before task metadata was available.")
      this.activeWaiter?.reject(error)
      this.activeWaiter = undefined
      this.emitError("Failed to finish Agent turn", error)
      this.setStatus("error")
      return
    }
    const result: AgentTurnResult = {
      task,
      content: this._content,
      reason,
      ...(usage ? { usage } : {}),
      ...end,
      compactions: end.compactions ?? [],
    }
    this.emit("turnEnd", result)
    this.activeWaiter?.resolve(result)
    this.activeWaiter = undefined
    this.settleSteers((waiter) => waiter.resolve(result))
    this.setStatus("idle")
  }

  private failTurn(error: AgentTaskTurnError): void {
    if (this.cancelTimer) clearTimeout(this.cancelTimer)
    this.cancelTimer = null
    this.nextRecoveryGeneration()
    this.activeWaiter?.reject(error)
    this.activeWaiter = undefined
    this.settleSteers((waiter) => waiter.reject(error))
    this.setStatus("idle")
  }

  private failLiveChannel(observed: unknown, waiterError: Error): void {
    this.nextRecoveryGeneration()
    this.emitError("Agent live channel failed", observed)
    this.activeWaiter?.reject(waiterError)
    this.activeWaiter = undefined
    this.rejectSteers(waiterError)
    this.setStatus("error")
  }

  private createWaiter(options: AgentSendAndWaitOptions): TurnWaiter {
    let resolvePromise!: (result: AgentTurnResult) => void
    let rejectPromise!: (error: unknown) => void
    let timer: ReturnType<typeof setTimeout> | undefined
    let abortListener: (() => void) | undefined
    const waiter: TurnWaiter = {
      promise: new Promise<AgentTurnResult>((resolve, reject) => {
        resolvePromise = resolve
        rejectPromise = reject
      }),
      settled: false,
      resolve: (result) => {
        if (waiter.settled) return
        waiter.settled = true
        waiter.cleanup()
        resolvePromise(result)
      },
      reject: (error) => {
        if (waiter.settled) return
        waiter.settled = true
        waiter.cleanup()
        rejectPromise(error)
      },
      cleanup: () => {
        if (timer) clearTimeout(timer)
        if (abortListener) options.signal?.removeEventListener("abort", abortListener)
      },
    }

    if (options.timeoutMs !== undefined) {
      if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
        waiter.reject(new Error("Agent turn timeoutMs must be a positive number."))
        return waiter
      }
      timer = setTimeout(
        () => waiter.reject(new Error(`Agent turn timed out after ${options.timeoutMs} ms.`)),
        options.timeoutMs,
      )
    }
    if (options.signal) {
      abortListener = () =>
        waiter.reject(options.signal?.reason ?? new Error("Agent turn aborted."))
      if (options.signal.aborted) abortListener()
      else options.signal.addEventListener("abort", abortListener, { once: true })
    }
    return waiter
  }

  // A message waits in silence for whatever it needs before it leaves (the task, the channel, a
  // read of the history, the box's answer) when the network is down without failing the request
  // (Crew, 0.3.9). Failing it after a deadline could not stop the request already out, which may
  // still deliver it, and a send again would be a second message: the screen is told instead.
  private watchDelivery(id: string): void {
    const delivery = {
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      delayed: false,
    }
    delivery.timer = setTimeout(() => {
      delivery.timer = undefined
      delivery.delayed = true
      this.emit("delivery", { clientMessageId: id, state: "delayed" })
    }, this.dependencies.deliveryDelayMs)
    this.deliveries.set(id, delivery)
  }

  private deliveryEnded(id: string, state: "sent" | "failed"): void {
    const delivery = this.deliveries.get(id)
    if (!delivery) return
    this.deliveries.delete(id)
    clearTimeout(delivery.timer)
    if (delivery.delayed) this.emit("delivery", { clientMessageId: id, state })
  }

  private emitError(prefix: string, error: unknown): void {
    const code = errorCode(error)
    this.emit("error", {
      ...(code ? { code } : {}),
      error: `${prefix}: ${errorMessage(error)}`,
    })
  }

  private emitSendError(error: unknown): void {
    const sentence = refusalSentence(error)
    if (sentence === undefined) {
      this.emitError("Failed to send Agent prompt", error)
      return
    }
    const code = errorCode(error)
    this.emit("error", { ...(code ? { code } : {}), error: sentence })
  }

  private setStatus(status: AgentTaskSessionStatus): void {
    if (this._status === status) return
    if (status !== "streaming" && status !== "cancelled") {
      if (this._status === "streaming" || this._status === "cancelled") this.turnsEnded += 1
      this.openingAwaitsStart = false
      this.endedPollsWithoutRow = 0
      this.turnIds.clear()
      this.runningTurnId = undefined
      this.turnSequenceHigh = -1
    }
    this._status = status
    this.settleChannelWaits()
    this.emit("statusChange", { status })
  }

  private requireOpen(): void {
    if (this.isClosed()) throw new Error("Agent task session is closed.")
  }

  private isClosed(): boolean {
    return this._status === "closed"
  }

  // A turn running or being opened takes a new message as a steer. So does a session waiting for
  // the turn the box opens for a steer it took late: a new message started as a turn of its own
  // then would be answered by the steer's result, and the steer by its.
  private isBusy(): boolean {
    return (
      this.dispatching ||
      this._status === "streaming" ||
      this._status === "cancelled" ||
      this.strayedSteers.length > 0
    )
  }

  private emit<K extends keyof AgentTaskSessionEventMap>(
    event: K,
    payload: AgentTaskSessionEventMap[K],
  ): void {
    if (this.heldEvents && !passesHold(event, payload)) {
      this.heldEvents.push(() => this.emit(event, payload))
      return
    }
    const listeners = this.listeners.get(event)
    for (const listener of listeners ?? []) {
      try {
        listener(payload)
      } catch {
        // Consumer callbacks cannot corrupt session state.
      }
    }
  }
}
