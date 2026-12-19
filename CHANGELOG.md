# Changelog

All notable changes to this project are documented in this file.

## 0.3.17

This release carries the sealed turn (#173): a message marked as text from outside the chat, such
as another agent's answer, runs on the box without writes, network or web search, and goes only to
a box that announces it.

- Added: `sealed?: boolean` in `AgentSendOptions` (`send` and `sendAndWait`) and in the `message`
  input. The box runs that turn with only the Mitra MCP, and the next turn without the option is
  normal again. No message steers across the seal: sealed during an open turn, or open during a
  sealed turn, the box queues it behind that turn; sealed into a sealed turn it follows `mode`.
- The option goes only to a box whose `hello` announces `sealedTurns: true` (mitra-sandbox#909).
  The sealed message waits for that `hello` (up to 15 s) before its turn opens, and a message sent
  meanwhile goes behind it; if the sealed one is refused, the other opens a turn of its own. A box
  that does not announce it is refused, because an older box would drop the field and run the turn
  open.
- Without the box channel (box booting, channel declined or reconnecting) the sealed message never
  goes to the Copilot, which does not carry the field: the session refuses it, and
  `agentTasks.sendInput` refuses a message with `sealed` too.
- Over HTTP, after a grant renewal on the stream (by that message or another one), the renewed
  channel may reach another box. Before sending the sealed message the SDK opens a short side
  stream on the renewed channel, with no replay, only to read its `hello`, and closes it. The
  sealed message goes only if that `hello` announces `sealedTurns` and has the stream's `threadId`;
  otherwise, or with no `hello` in 15 s, it is refused before reaching the box. The checked channel
  holds for the next sealed messages until the next renewal. The main stream and normal messages do
  not change, and the admission timer stops during the renewal and the probe. A message whose caller
  was already told it failed is never sent again.
- Every refusal is `AgentTaskTurnError` with `code: "SEALED_TURN_UNSUPPORTED"`, the same code the
  box uses when its T3 cannot seal, and rejects only that message: a normal message the box already
  took goes on in its own turn. Nothing changes for a caller that does not pass `sealed`.

## 0.3.16

This release carries the included AI paid by a workspace: the chat names the workspace whose
included AI pays for it.

- Added: `workspaceId?: string | number` in `NewAgentTaskSessionOptions`, `AgentSendOptions`,
  `AgentTaskCreateInput` and the `message` input, for the workspace whose included AI pays for the
  chat (a UUID for the new Mitra, a positive integer for the old one). The session sends it in the
  `POST /api/v1/tasks` body and in the message to the Copilot (`POST /inputs`), also on a steer,
  where `agentType` and `reasoningEffort` are dropped. The box channel does not take it to the
  Copilot, so the session remembers the workspace the chat is bound to (the one it was created
  with, or one the Copilot took): a message with another workspace, or the first one of a session
  opened by `taskId`, goes over `POST /inputs` even with the box channel up and is followed by the
  box's answer on the channel (its `clientMessageId` on `stepStart`, `steer` or `messageQueued`),
  as a message sent there. Until that echo, every message of the session goes the same way, with
  or without `workspaceId`, so none can pass it on the socket; after it, the same workspace goes
  over the socket without the field. A message the Copilot took does not fail when the box never
  echoes it, nor joins the running turn: it waits, as a queued one does, for a frame that names
  it, and a box refusal naming it rejects it with `AgentTaskTurnError`, leaving that turn alone. A refusal (`400`, `403`, `409`) rejects that message as any input error does and is not remembered. The field is
  sent whenever defined, not only when truthy, so a bad value reaches the Copilot's `400`; `null`
  counts as absent. Sent with a turn running, the message follows the chat's model, as any message
  that goes to the Copilot then. A message pushed over the Copilot while an echo is pending also
  follows the chat's model when a turn runs. Binding by message works only on a runner chat that
  has not started (the Copilot answers `409` for a T3 chat and for one with messages, and asking
  for the box channel may move a chat to T3): a T3 chat names its workspace at creation. Nothing
  changes for a caller that does not pass it.

## 0.3.15

This release carries the message that waits for the network instead of failing when a step before
it got no response (#175).

- `createAgentTaskSessionManager` takes the optional `retryUnanswered`, with the new
  `AgentUnansweredRetry` type: a message whose channel open, history read or turn baseline read
  got no response at all (`fetch` rejected with a `TypeError`) is kept and those steps are asked
  again on the pace it gives, instead of failing; it goes out once when the network answers, and
  the messages sent after it keep their order behind it. A close during the wait sends nothing
  and rejects its `sendAndWait` with `never sent`, also when the pace rejects on the close's
  abort. The task's creation is not asked again: the server may have created the task with the
  response lost, and a second create would be a second chat, so a create that got no response
  fails the message as before. An error the server answered still fails the message at once.
  Without the option nothing changes.

## 0.3.14

This release carries the Crew reopen fixes and the end of the turn with the background work left:
the card of a subagent still running is back after a reload (mitra-sandbox#906), the queue commands
wait for a reconnecting channel, and the turn event carries `backgroundAfter` and `wakeId` (#171).

- `AgentTurnEndedEvent` gains the optional `backgroundAfter`: how many pieces of background work
  (a subagent, a command) still run when the turn ends, 0 when none, null when the box did not
  say (an end no box closed). The end of the turn the box opens when that work finishes carries
  the updated count. `AgentTurnStartedEvent` has it null, and a `mitra-functions` that predates it
  leaves it out of both; `isAgentTurnEvent` does not look at it.
- `AgentTurnEvent` gains the optional `wakeId`, on the start and the end: the wake-up that
  opened the turn when the box opened it by itself (background work finished or the provider woke
  it), null on a turn a message opened. A `mitra-functions` that predates it leaves it out;
  `isAgentTurnEvent` does not look at it.
- Fixed: `steerQueueItem`, `removeQueueItem`, `editQueueItem` and `resumeQueue` called while a
  turn runs and its channel reconnects (the channel's own redial, or the session's reopen and its
  wait of up to 30 s) wait for the channel and go out on it, in the order they were called,
  instead of failing at once with `the box channel is not connected right now`. A reconnect that
  gives up, or a turn that ends during the wait, leaves that error as before; a session closed
  during the wait sends nothing. With no turn running, or with the channel up, nothing changes.
- Behavior change: the direct channel's redial emits `channelConnected` only once the new wire
  takes input, so a command sent from a `channelConnected` listener goes out on it.
- Fixed: a subagent still running whose spawn row is older than the page a reopen loads (F5 in
  a long turn) shows its card again. A box that sends `opening` on the reopen's `subagentUpdate`
  (the `toolCall` frame that spawned it and its `sequence`) gets that call into `history` as the
  live frame would make it, under a `live:` id, ahead of the oldest row loaded and with the
  `subagent` state, and the session emits `historyLoaded`. The row `loadOlder` brings takes its
  place, with no second card, and keeps the box's state when the Copilot had not recorded it
  yet. The card stays ahead of the rows until its row comes: through a `loadOlder` that does not
  reach it, and through a reread that does not reach the history while its subagent has not
  ended. A reopen that reaches another box (a `hello` on another log) drops the cards opened on
  the previous one, with a `historyLoaded`, and keeps the ones the new box's state opens. Cards
  of several subagents follow the box's order. A box without `opening`, or a call
  without `itemId`, leaves `history` as before.
- Behavior change: a tool call heard live whose row a later `loadOlder` brings keeps the
  subagent state the session heard when the Copilot had not recorded it yet (the rule the reread
  already used), instead of the row's older one.

## 0.3.13

This release carries the chat resilience for the Crew: the queue arrives with the session's open
(the box's `stateSent`, mitra-sandbox#900), a running turn's channel reopened on every drop with
the box's replay, and the history with the subagent's rows again (#164, #158).

- Fixed: `session({ taskId })` on the box channel goes `idle` only after the box's `stateSent`
  frame, with `queue` and `subagents` filled; a box that never sends it is waited for 2 s. From the
  channel's open until then the session holds every event it emits (`raw`, a running turn's
  `streaming` and `turnStart`, `queueChange`, `subagent`, deltas and the rest) and lets them out
  in order, when the session is already in its state at the end of the open. `delivery`, `error`
  and the `raw` `channelDeclined` are never held; a close drops what was held. On a reopen, a
  queued message the box no longer reports leaves `queue` at `stateSent`, so a stale queued item
  no longer stays on screen. `stateSent` is consumed by the session, never on `raw`.
- Fixed: `history` keeps the subagent's rows again, as in 0.3.11 (from the Copilot and live,
  with `parentToolId`, in the box's order); the page counts only the chat's own rows. Every read of
  the session's history asks for `count=root` instead of `thread=root`: `limit` counts the chat's
  rows and the subagents' rows of the same stretch come with them, so a long subagent still does
  not push the chat out of the newest page. A Copilot without `count` counts every row, as in
  0.3.11. `loadSubagent` and the `thread` and `parentToolId` options of `listMessages` stay.
- Added the `count: "root"` option to `agentTasks.listMessages`.
- Behavior change: a running turn's live channel is reopened on every drop, no longer once per
  turn. The first reconnect is immediate and drops in a row wait 1, 2, 4 s and so on, up to 30 s.
  Every reopen with a turn running asks the box for the replay from the newest `sequence` heard,
  so the deltas of the drop arrive live with nothing repeated, the turn ends with what was heard
  live, and the history is read once, only for `history`, instead of every second. A box that is not the turn's one ends that turn as `interrupted`.
  The turn fails with `error` only when the channel cannot be opened, or when, with no replay,
  the history cannot be read for 30 s. The error "Agent live channel disconnected after one
  recovery." is gone. A channel that drops with no turn running
  stays closed, and the next send rereads the history before reopening it, as
  `session({ taskId })` does: what ran meanwhile enters `history` (with `historyLoaded`) and a turn
  the box still runs is followed through the replay.

## 0.3.12

This release carries the `GOOGLE` provider for the Antigravity API key, as types and an accepted
value only (the Copilot keeps it behind a flag), and the chat resilience for the Crew: history by
turn and without the subagent's rows, the session reopen and the delivery notice (#161, #158).

- Added `GOOGLE` to the known values of `CopilotProvider`. Types only: a Gemini API key and a Google account are connected by the
  existing methods of `agentCredentials` and `agentConnections` (`saveApiKey`, `startOAuth`,
  `exchangeOAuth`), where the Copilot has them on, and appear in `list`, `listModels` and
  `providers` like any other provider. Keep the same `scope` on `startOAuth` and `exchangeOAuth`.
  A new `startOAuth` of the person ends the sign-in before it. `exchangeOAuth` may answer `connected: false`: the code is still being verified, and the same
  call again only asks, until `connected: true` or 400 `OAUTH_LOGIN_FAILED` or
  `OAUTH_FLOW_EXPIRED`. Both calls may answer 503: repeat the same call. With the account off they
  answer 400 `OAUTH_NOT_SUPPORTED`.
- Behavior change: `history` holds only the chat's own thread. A subagent's pieces (its text,
  reasoning, tools, approvals and questions) no longer enter it, neither from the Copilot nor live;
  they still reach `subagentDelta`, `subagentTool`, `delta`, `tool` and `raw` as before. A card
  reads them with the new `session.loadSubagent(toolId, { limit?, before? })`, which resolves with
  `AgentSubagentHistory` (`items` in the box's order, `hasOlder` and the `before` for the page
  behind). The tool call that spawned the subagent stays in `history`. Every read of the session's
  history asks for `thread=root`, so a subagent's rows no longer fill the newest page (on the Crew,
  47 of 50 rows were a subagent's and the chat opened empty); a Copilot without the parameter
  answers every thread and the session leaves the subagent's rows out, with the same `history`.
- Added `thread: "root"` and `parentToolId` to `agentTasks.listMessages`, sent as query
  parameters: only the chat's rows, or only the rows of the subagent that tool call spawned. A
  Copilot without them ignores them.
- The open reads back to the start of the turn, as `loadOlder` does: a `loadHistory` whose page
  replaces the history is read on back to the person's message, with the same size and limit of
  reads, so the chat no longer opens inside a turn. A page that reaches the history the session
  holds is unchanged.
- Added the `clientMessageId` option to `send` and `sendAndWait`: the message goes out with that
  id instead of a new one, and `send` returns it. It is for a layer that held the message before
  the session and already showed its id, as the platform SDK does while the browser is offline.
- `session.loadOlder({ limit? })` reads by whole turn: a page that starts inside a turn is read on
  back, with the same size, to the person's message that opened it, so a screen gets the start of
  the turn with the page. `limit` is optional; without it the size `loadHistory` used still
  applies. A steer is a person's message too, so a turn steered past a page boundary starts at the
  steer. The open reads back the same way (entry above). The read back stops when the Copilot
  ignores `before`, and after 10 reads: a turn longer than that comes without its start,
  `hasOlder` stays true and the next `loadOlder` goes on from the oldest row it read, kept or
  not, so pages a Copilot without `thread=root` fills with a subagent's rows are not read twice.
- Added `reopen` to `session({ taskId, reopen: true })`: a session in `error` is closed (its
  listeners stop, a pending `sendAndWait` is rejected, a message not handed over yet goes out
  once) and a new one opens. Without it, or with a session in any other status, the same session
  comes back as before.
- Fixed a `send` from a session in `error`: it closed the channel it had just opened, so the turn
  ran with nothing to hear it. It now keeps that channel and follows the turn.
- Added the `delivery` event and the manager option `deliveryDelayMs` (20 s by default): a
  message that has not reached the server by then emits `delivery` with `state: "delayed"`, then
  `sent` or `failed`. Only a delayed message has the event. The message is not dropped nor
  rejected by the deadline and goes out once when the network is back; sending it again would be
  a second message, since the Copilot does not dedupe by `clientMessageId`.

## 0.3.11

This release carries the turn state, the turn hook types and the chat's own instructions and
folder (mitra-copilot#585 and #589).

- Added `turn` to `AgentTask` (`AgentTaskTurn`, with `AgentTaskLastTurn`): where the chat's turn
  stands, as `GET /api/v1/tasks/{id}` answers for a chat on an agent box. Optional and nullable:
  absent from the listing, from the writes, from other runtimes and from an older Copilot. A
  `turn` this version cannot read is treated as absent, with no error, on every method that
  answers a task: the session opens a chat through `get`, and a change in the block must not keep
  a chat from opening. `state` and `status` accept future values (mitra-copilot#585).
- Added `agentTasks.turnStates(ids)`, backed by
  `GET /api/v1/tasks/turn-states?taskIds=<id>,<id>` (one comma-separated value): it answers
  `AgentTaskTurnStateEntry[]` (`{ taskId, turn }`, `turn` null for a chat that does not run on an
  agent box). An id that is not a UUID is left out before the request, because the Copilot refuses
  the whole request for one; no ids left, no request. The ids go in lower case and a repeated one
  is sent once; more than 100 ids go in requests of 100, one after the other, and the answers are joined as they came. A
  request that fails rejects the whole call. An answer that is not a list, or an entry with no
  `taskId`, is refused; an entry whose `turn` cannot be read answers `turn: null`. Optional on
  `AgentTasksModule`, as `channel`, so hand-written modules keep compiling.
- Added the chat's own instructions (mitra-copilot#589): `AgentTaskCreateInput.instructions`
  (at most 32,768 characters), `AgentTask.instructions` and
  `agentTasks.setInstructions(id, instructions | null)`, backed by
  `PUT /api/v1/tasks/{id}/instructions`. They are set at creation: a chat created without them
  is refused with 409 `TASK_INSTRUCTIONS_NEED_A_NEW_CHAT`, unless it was created with a
  `folderKey`; `null` or blank text clears them to `""`. `instructions` is absent on a chat
  created without them (unless created with a `folderKey`) and from the listing; a value that is
  not text is treated as absent, with no error, as `turn`. The `rename` answer does not carry
  them either. A change reaches the box before the next turn, but the conversation under way only
  uses it after a compaction; send `/compact` to apply it at once. Optional on `AgentTasksModule`, as
  `turnStates`.
- Added the folder chosen at creation (mitra-copilot#589): `AgentTaskCreateInput.folderKey`, sent
  on `POST /api/v1/tasks`, and `AgentTask.folderKey`. Chats created with the same key for the
  same app, agent and owner share one folder on the box and one set of instructions, so
  `setInstructions` on one changes the text for all of them. The files are shared only among
  the chats that run on the same box (same person, app, provider harness and credential
  profile): chats with the same key on different boxes share the instructions but not the
  files. The key is 1 to 64 characters of
  `[A-Za-z0-9_-]` and cannot change after creation; a chat with a key always has its own folder,
  so it carries `instructions` (`""` with no text) and accepts `setInstructions`.
  `folderKey` is absent on a chat created without one; a value that is not text is treated as
  absent, with no error, as `instructions`.
- The agent session emits `contextCompacted` (`AgentTurnCompaction` with the frame's `sequence`,
  `itemId` and `turnId`) when the box says the provider compacted the context; the frame still
  comes as `raw`. A subagent's own compaction carries `parentToolId`.
- Behaviour change: `turnEnd` and the result of `sendAndWait` now always carry `compactions`, the
  list the box sent on the frame that ended the turn, empty when it sent none. A deep comparison
  of the whole result against a literal needs the new field. The type keeps it optional so a
  result built by hand still compiles.
- Behaviour change: a turn that ends with an error hands its list in
  `AgentTaskTurnError.compactions` and in `compactions` of the `error` event that ended it, both
  always set and empty when the box sent none. An `error` event that ends no turn has no such
  field.
- Exported `AgentTurnEvent` (`AgentTurnStartedEvent` or `AgentTurnEndedEvent`),
  `AgentTurnEventUsage`, `AgentTurnEventCompaction` and the guard `isAgentTurnEvent`: the input of
  the Server Function an app registers as its agent turn hook, as `mitra-functions` delivers it.
  Types and a guard only, no request.

## 0.3.10

This release includes the `files` module (#154), the common base of the app files the platform and
Functions SDKs expose, over the Data Manager files API (mitra-data-manager#442, RFC #1452).

- Added `files` to `createSdkCore`, on the `dataManager` transport, and the standalone
  `createFilesModule` factory: `requestUpload`, `confirmUpload`, `getUrl`, `getUrls` (1 to 100 ids,
  a file the caller cannot read comes back with `errorCode` instead of failing the batch), `get`
  and `delete`.
- `upload(blob, options)` requests the upload, sends the bytes to the signed link with the method
  and headers the API returned, and confirms; it resolves with the `READY` file. Content without
  a type is declared as `application/octet-stream`; a `Blob` that is not a `File` needs `name`.
  `download(fileId)` asks for a read link and returns the content as a `Blob`. Both reach storage
  through the new `files.fetch` option, or `globalThis.fetch`, never through the `Transport`, so
  the platform token does not go to storage, and redirects are refused. `files.fetch` must not add
  `Authorization` or other headers: the link is already the credential. A response body the module
  does not read is cancelled through `FilesFetchResponse.body`, so the connection is not held.
- `upload` and `download` take a `signal` that aborts only the transfer of the bytes with storage;
  the `Transport` takes none, so the API calls run to the end. An abort rejects with
  `signal.reason`, as fetch does, not with `FileTransferError`, and a signal already aborted
  rejects before any request. The transfer has no deadline of its own; `AbortSignal.timeout(ms)`
  gives it one.
- When the bytes do not reach storage (network failure, storage error status or abort), `upload`
  deletes the `PENDING` file, best effort, so a retrying client does not use up its pending
  uploads. Any failed send deletes it, a `412` or a lost response included: `upload` does not try
  to confirm first, and the caller uploads again. A failed confirmation deletes nothing: the
  bytes may already be in storage, and the confirmation can be repeated.
- Added `FileTransferError`: a failure after the upload request (`send`, `confirm`) or of the
  download from storage (`download`) carries the step, the `fileId`, the storage status when it
  answered, a `cause` and `cleanedUp`, true when a failed send deleted the `PENDING` file. In
  `send` and `download` the `cause` is never the fetch error itself but a new `Error` with its
  name, message, stack and text `code`, with the signed link, its query and each long query value,
  raw or decoded, cut out, and its causes rebuilt the same way up to five levels; in `confirm` it
  is the `Transport` error.
  A failed delete never replaces the send failure. Messages carry the `fileId`, never the signed
  link.
- Exported the contract types `FileMetadata`, `FileKind`, `FileVisibility`, `FileStatus`,
  `FileCreator`, `FileUploadInput`, `FileUpload`, `FileReadUrlOptions`, `FileReadUrl`,
  `FileReadUrlItem` and `FileReadUrls`, and `FilesModule`, `FilesModuleOptions`,
  `FileUploadOptions`, `FileDownloadOptions`, `FilesFetch`, `FilesFetchResponse`,
  `FileTransferStep` and `FileTransferErrorDetails`.

## 0.3.9

This release includes the agent session's history reread fix (#148): a reread no longer drops the
pages already read nor goes back to an older version of a live piece, and a send the server refuses
with its own sentence reads the same on both paths.

- Behaviour change: a send the server refuses with a code and its own sentence (the box's refusal,
  or the Copilot's error answer such as `ACCOUNT_CREDENTIAL_EXPIRED`) emits `error` with that
  sentence alone, without the `Failed to send Agent prompt:` prefix, so both paths read the same.
  Network failures and timeouts keep the prefix.
- A reread of the history while a turn runs (the recovery reads the newest 100 rows every second)
  no longer drops the older pages the session already read: when the page's oldest row is in
  `history`, what comes before it stays and `hasOlder` keeps its value; a page that does not reach
  `history` replaces it, as before. The cards of background subagents opened more than a page ago
  no longer vanish until `loadOlder` (mitra-core-sdk#145).
- Behaviour change: calling `loadHistory` again goes through the same reread, so it now merges into
  `history` instead of resetting it: when the new page's oldest row is already in `history`, the
  older pages read with `loadOlder` stay and `hasOlder` keeps its value. Only a page that does not
  reach `history` replaces it and resets `hasOlder` (mitra-core-sdk#145).
- A `loadOlder` in flight is dropped only when a reread replaces `history` or changes its oldest
  row; a reread that keeps the oldest row lets the older page land in place (mitra-core-sdk#145).
- A row read mid-turn that is older than what the session already saw live of the same piece (by
  `lastSequence`, or `sequence`, in the same box log) no longer replaces it: the plan list the
  Copilot updates in place no longer goes back to an earlier version. A live text or reasoning is
  kept over its row only when the session heard it from its first chunk; one heard from the middle
  gives way to the row, which carries the start. A live piece that starts after every row read
  stays at the end of `history` instead of being dropped (mitra-core-sdk#145).
- A live plan whose row sits behind the reread page (the Copilot keeps the row where the plan's
  first version came) stays at the end of `history` through the reread, instead of being dropped
  as recorded; a `loadOlder` read before its last update then no longer lands the plan at an
  earlier version, and the row it brings takes the live state with the row's `sequence`
  (mitra-core-sdk#145).
- A reread whose page starts at a piece held live, with live pieces before it that the page has no
  row for (the Copilot wrote more than a page between two rereads), reads the rows before the page
  with the same call and size `loadOlder` uses, until those pieces have their rows or the page
  reaches a row `history` holds, and then merges. Those pieces no longer stay live without their
  rows. A read that ends after `history` was replaced lands nowhere (mitra-core-sdk#145).

## 0.3.8

This release includes typed AI provider discovery (#144) and the breaking app email and login
surface removals already merged in #135 since 0.3.7.

- Added `aiProviders.get()` to `createSdkCore`, backed by the optional `copilot` transport's
  `GET /api/v1/ai-providers`, and the standalone `createAiProvidersModule` factory. The response
  is validated and returned unchanged: active engine, personal quota, custom providers, OpenCode
  connection and an optional managed AI profile. Missing transport fails before a request; HTTP
  errors, including a backend without the route returning `404`, propagate unchanged.
- Exported `AiProvidersModule`, `AiProviders`, `IncludedAiQuota`, `IncludedAiQuotaWindow`,
  `OpencodeAiProvider` and `ManagedAiProfile`. `managedAiProfile` may be absent on older backends
  or `null` when ineligible. The Immersion profile is read as returned by the backend, without
  changing account preferences, creating a task or deriving eligibility from personal quota.
  Engine, auth method, blocking window and managed-profile string fields accept future values.

### Breaking changes

Removes the app email and login methods added for the business agent of the Infusion editor (#133).
Those apps call the Messenger and Code Studio REST routes directly with the session token they get
at sign-in, so the SDK no longer carries them. Consumers of the removed methods, types or fields
must migrate to those REST routes before upgrading.

- Removed from `messenger`: `listEmailTemplates`, `getEmailTemplateType`, `getEmailTemplate`,
  `upsertEmailTemplate`, `previewEmailTemplate`, `deleteEmailTemplate`, `listEmailSenders`,
  `registerEmailSender`, `resendEmailSenderVerification`, `confirmEmailSender`, `getEmailSettings`
  and `updateEmailSettings`, with their types. `notify` and `sendEmail` stay.
- Removed the third `getAppId` argument from `createMessengerModule`. SDK adapters calling the
  factory must pass only `transport` and `errors`, including adapters that only use `notify`
  or `sendEmail`.
- Removed `emailLoginEnabled` and `passwordLoginEnabled` from `AppUpdateInput`, `AppDefinition` and
  `AppSummary`, and from the validation of app responses. The API still sends
  the fields; the SDK just no longer types or checks them. `allowSignup` stays.

## 0.3.7

Reads what the box and the Copilot send and record (mitra-sandbox#787, mitra-copilot#558), in any
order: the session asks the history with `kinds=all&include=plan`, and the Copilot answers `PLAN` rows
only to a client that names them, so 0.3.0 to 0.3.6 (which ask `kinds=all` and read an unknown row as
the agent's text) never see one, and get the box's `plan` frame only as `raw`. A Copilot that does not
know `include` ignores it and answers `kinds=all` as before.

- The turn's list of steps (Claude's TodoWrite and tasks, Codex's plan) reaches the session as T3
  unifies it: a `plan` event (`AgentPlan`: `planId`, `steps` with
  `{id, text, status, durationMs?}`, `explanation`, the item's `status`, with `itemId`, `sequence`
  and `turnId`) and a
  `plan` item in `history`, live from the box's `plan` frame and reloaded from the Copilot's `PLAN`
  row. Each update carries the whole list; live, it replaces the item where it first came. Values
  pass as they come. `AgentTimelineItem` gains the `kind: "plan"` member, with `payload` and no
  `text`: TypeScript code that reads `text` in a catch-all branch has to handle it.
- `AgentMessageListOptions` gains `include: "plan"`.

## 0.3.6

- A session that loads the history while a turn runs, with a page that starts after that turn's
  question, no longer adds the question again at the end of `history` when the box sends the
  running turn's `stepStart` on connecting. The question is one of the older rows, and `loadOlder`
  brings it in its place, once. Before, it showed at the end in the middle of the turn and, after
  `loadOlder`, twice (mitra-core-sdk#140).

## 0.3.5

- A tab that sends a message to the queue of a chat whose turn runs, before its socket said a turn
  was running, now ends that turn: the running turn's `stepStart`, which names another message,
  moves its own message to wait for the turn the box opens for it, as a queued steer does. The
  frames and the terminal of the running turn are no longer taken for a finished turn's and
  dropped, the `sendAndWait` of the queued message resolves only with its own turn, and taking it
  out of the queue rejects only it. A message whose turn started on the box while it was still on
  its way (the replay of a chat another tab runs) goes behind that turn the same way, with no
  second `turnStart`. Before, that tab never emitted the `turnEnd` of the running
  turn, and a Stop from it failed with "Agent turn cancellation was not acknowledged before the
  safety timeout" (mitra-core-sdk#136).
- `FunctionVersion.code` now accepts `null` when the Functions API redacts source from an otherwise
  successful administrative response. Missing or structurally invalid code remains an invalid
  response, and `null` is not treated as empty source (#107).

## 0.3.4

- The `notification` history item carries `source`, `outcome`, `summary` and `detail` on top, as
  the live `notification` event does, so a screen reads `item.summary` live and after a reload
  (#125). The item is the same built from the box's frame and from the Copilot's `NOTIFICATION`
  row. `payload` stays on the item, as in 0.3.3.
- A redial that the box opens with its state (`providerUsage`, `backgroundTasks`) at the log's
  current sequence no longer hides the replay: 0.3.3 took that sequence as the running turn's mark
  and dropped the replayed `stepStart` and the frames before it, so the session stayed `streaming`
  with no `delta` and no `turnEnd`. State frames neither move nor meet that mark.

## 0.3.3

Needs the box and the Copilot that send and record it (mitra-sandbox#782, mitra-copilot#552), and
goes out before them: 0.3.0 to 0.3.2 read a `NOTIFICATION` row as the agent's text.

- Background work that ended (a command, a subagent, a monitor left running past the turn) reaches
  the session as T3 reports it: a `notification` event (`AgentNotification`: `source`, `outcome`,
  `summary`, `detail`, with `itemId`, `sequence` and `turnId`) and a `notification` item in
  `history`, live from the box's `notification` frame and reloaded from the Copilot's
  `NOTIFICATION` row. Values pass as they come; `source.kind` is what T3 sends on the wire
  (`background_command`, or `background_task` with `work: "subagent"`). `AgentTimelineItem` gains
  the `kind: "notification"` member, with `payload` and no `text`: TypeScript code that reads
  `text` in a catch-all branch has to handle it.
- Tool events and `tool` history items carry `title` when the box sends it: on a subagent's call,
  its name as T3 shows it, which the history row already had and the item left out. New optional
  field `AgentToolEvent.title`.
- README: a `send` without `mode` while a turn runs goes into that turn (steer); the queue is only
  for `mode: "queue"`. Also documented: `backgroundTasks`, the running turn the box sends again
  after the replay (mitra-sandbox#782), and `reason: "interrupted"` on the history row a Stop
  closed (mitra-copilot#552).

## 0.3.2

- `providerUsage` carries `provider` when the box sends it: the provider the reading is of, with
  the same value `agentCredentials.providers()` gives in `AgentReadyProvider.provider` (such as
  `ANTHROPIC` or `OPENAI`), passed as it comes, an unknown one included. A box that does not send
  it leaves it absent. New optional field `AgentProviderUsage.provider`.
- A message whose `send` or `sendAndWait` was still on its way when the session closed reaches
  the Copilot over REST, as one whose session closed before the channel already did. Before, a
  close while the box channel opened (5 to 10 s on a cold box) dropped it with nothing sent: a
  page that navigated away right after sending lost the message (conversation 73183). The same
  holds for a session reopened by task id that closes while it opens, and for a close between the
  channel opening and the message going out, which used to put the closed session back in
  `streaming`. It goes once, with the `clientMessageId` `send` returned and its `mode`, and the
  `sendAndWait` of it rejects with the session closed instead of waiting forever. A message the box
  channel already carried is not sent again: the Copilot does not dedupe by `clientMessageId`.
- A message that goes to the Copilot over REST keeps its `mode`, a steer typed during a turn
  included. The Copilot passes it to the box and steers a message sent without one, so a `queue`
  message no longer went into the running turn.

## 0.3.1

Two additions over endpoints of the Copilot, which both need the Copilot with mitra-copilot#549.
The SDK passes the Copilot's answers through and keeps nothing of its own. It also ships the
messenger email templates and app sender `main` held as unreleased (the last entries).

- `agentCredentials.providers(agentId?, options?)`: the providers the next turn can run on, one
  call to the Copilot's `GET /api/v1/models/providers` (needs `MODEL_READ` and `CREDENTIAL_READ`),
  returned as it comes: one entry per built-in provider and per custom provider, in the catalog's
  order, each with `provider`, `providerName`, `models` and `usage`. `usage` is null on a custom
  provider, before a turn reported a window, on an API key, and when the Copilot could not read
  the subscription: a failed reading does not fail the list. New type `AgentReadyProvider`.
- `agentTasks.listMessages(id, { before })`: only the rows recorded before the message `before`
  names, sent as the `before` query parameter, so the next page back holds still while new rows
  come. `session.loadOlder()` and `session.hasOlder` sit on it: `loadOlder` reads the page before
  the oldest row `history` holds, with the size `loadHistory` used, puts it before `history` and
  emits `historyLoaded`, resolving with the items it added; `hasOlder` is what the last page read
  said (the Copilot signals more with `totalPages > number + 1`). With nothing older it resolves
  with none and calls nothing. A `before` of another chat, or one that does not exist, is a 404
  that rejects the call. A `loadOlder` still reading when `history` is replaced (a `loadHistory`,
  the turn recovery) resolves with none and adds nothing.
- `messenger` manages the current app's account email templates on Messenger's
  `/api/v1/email/templates` and `/api/v1/email/template-types` routes: `listEmailTemplates()`,
  `getEmailTemplateType(type)`, `getEmailTemplate(type)`, `upsertEmailTemplate(type, input)`,
  `previewEmailTemplate(type)` and `deleteEmailTemplate(type)`. `EmailTemplateType` is the four
  types an app token may edit: `SIGN_IN`, `SSO_GUIDANCE`, `APP_USER_INVITED` and
  `APP_ACCESS_REQUIRED`.
- The `appId` comes from `getAppId`, now passed to the messenger module too, never from the
  caller; without it the app calls fail with `SdkCoreConfigurationError` before any request. The
  `PUT` body is built field by field, so an untyped `appId` or `senderIdentityId` is dropped, and
  `textBody` is left out when absent, which clears the saved one.
- `upsertEmailTemplate` saves and then renders the preview. A preview failure after a successful
  save resolves with `preview: null` and the error in `previewError` instead of rejecting.
- Messenger refusals (`400` `TEMPLATE_MISSING_VARIABLE` or `VALIDATION_FAILED` for a blank
  subject or HTML body, `403` `ACCESS_DENIED` for another app, no edit access or a type outside the
  four, `404` on a delete without an app row) come from the transport unchanged.
- In responses `type` is a string, not `EmailTemplateType`: a console token also lists the
  platform's other types, and a type Messenger opens later must not break the list.
- `messenger` manages the current app's sender on the routes Messenger opens to an app token whose
  person is OWNER or ADMIN of the app's workspace: `listEmailSenders()`
  (`GET /api/v1/email/identities/workspace`), `registerEmailSender({ email, displayName })`,
  `resendEmailSenderVerification(id)`, `confirmEmailSender(id, code)`, `getEmailSettings()` and
  `updateEmailSettings(input)` (`GET` and `PUT /api/v1/email/apps/{appId}/settings`, with the app
  from `getAppId`). Bodies are built field by field; `updateEmailSettings` replaces the whole
  setting, so a field left out or `null` is cleared.
- `registerEmailSender` does not tell a new address (`201`) from one the person already owned
  (`200`), since the transport does not expose the HTTP status; the returned `status` and
  `ownerConfirmationPending` say whether the code still has to be confirmed.
- In sender responses `status`, `effectiveSender.source` and `effectiveSender.reason` are strings,
  so a value Messenger adds later does not break the read. The routes an app token may not use
  (the person's full list, rename, delete, sharing with workspaces) stay out of the SDK.

## 0.3.0

This release consolidates the work published to npm as `0.3.0-beta.1` and `0.3.0-beta.2` (below)
with what came after them. The history keeps the format of 0.2.13; against a box that predates
this release the new functions (queue, steer, background tasks) find nothing to show.

- `session.history` is the conversation as it happens: while a turn runs, the box's frames grow it
  with the same items the Copilot records, in the box's order. The question enters where the box
  took it (its turn's `stepStart` or the `steer` that took it in), as the person wrote it, as the
  Copilot records it: after a box that died, the box ran it with the recovered context ahead of it,
  and the live question no longer shows that context. Each stretch of text or reasoning grows on
  the item of its `itemId`. A tool's call and its result are two items, each where it came, as the
  stream sends them and the reload (and 0.2.13) has them; an app that shows a tool as one line
  joins them by `toolId`, as T3's own screen does. The call that spawned a subagent carries its
  last state. An approval or a question T3 asks mid-turn (the box's `approval` and
  `user_input_request` frames) enters as an `approval` or `userInputRequest` item with the frame's
  payload, where it came, as the reload has it; it still reaches the app as a `raw` event too. A
  piece the loaded history already has grows in place, and a frame it already holds
  (a replay after a reconnect or an F5) changes nothing. The reload at the turn's end brings back
  the same pieces in the same order. An app draws `history`, `queue` and `subagents` and keeps
  nothing of its own.
- A message sent while a turn runs no longer waits in a local queue of the SDK: it goes to the box
  at once, with no mode by default. T3 decides, as its own composer does, steering it into the
  running turn when the provider takes a steer and queueing it otherwise.
  `send(prompt, { mode: "steer" })` takes it into the running turn on purpose (T3 refuses a steer
  while the turn is not running yet) and `send(prompt, { mode: "queue" })` waits in T3's queue for
  a turn of its own. This replaces the `mode: "steer"` that 0.3.0-beta.1 put on every message of
  the direct channel. A box before this release ignores the field and lets T3 decide.
- `queue` and `queueChange` mirror T3's queue of the chat from the box's `messageQueued` frames (the
  ones with a `position`), with `position`, `queueHeld`, `sequence` and `turnId` as optional
  fields. A message leaves when a turn takes it (`stepStart` or `steer` naming its
  `clientMessageId`), when the box takes it out on a cancel (`messageQueued` with `position: null`
  and `cancelled: true`, no terminal) or when it ends before running; that end rejects only its
  own `sendAndWait` and ends no turn, as in T3: when it is the message that opened this session's
  turn, the session follows its next queued message once the box starts it, or goes back to
  `idle` with no `turnEnd` when none is left. A refusal of a queue command (an `error` with
  `command`) is only emitted as `error` and fails no turn. On the direct channel, a queued
  message's frames and a terminal naming another turn than the followed one never change the turn
  a redial resumes or the one closed as interrupted when the box goes away. The queue methods are
  no longer deprecated and their signatures are unchanged: `removeQueueItem` sends
  `queued-run.cancel`, `editQueueItem` sends `queued-run.edit` and `clearQueue` sends one cancel
  per queued message, on the box channel only. `steerQueueItem(id)` moves a queued message into
  the running turn with T3's `queued-message.promote-to-steer`. A Stop holds the queue, as T3's
  Stop does, until `resumeQueue()` (T3's `queue.resume`).
- `backgroundTasks` (and the event of the same name) is the work the provider keeps going in the
  background as T3 shows it waiting: a background command, a Monitor, a subagent. It is state, not
  history.
- `send` returns the `clientMessageId` the message goes out with, the id the box echoes when it
  takes the message; `undefined` for a blank prompt, which is not sent. A caller that ignores the
  return is unaffected. The id also goes in the `POST /inputs` body when the message goes to the
  Copilot, which keeps it and hands it to the box: `send` returns the id on every path.
- The history is the stream as the Copilot recorded it, one row per piece: `loadHistory` asks for
  every row with `kinds=all` (new `AgentMessageListOptions.kinds`, which `listMessages` sends as a
  query parameter), and each row becomes its own item. A `REASONING` row is an item of the new
  kind `reasoning`; a `SUBAGENT_TEXT` row is an `agent` item with `parentToolId`; a subagent's
  tools are `tool` items; `APPROVAL` and `USER_INPUT_REQUEST` rows are items of the new kinds
  `approval` and `userInputRequest`, with the payload of the box frame as it came (the same that
  reaches the session live as `raw`). History items carry what the Copilot recorded: `sequence`,
  `lastSequence`, `boxLog`, `itemId`, `parentToolId`, `clientMessageId`, `subagent` and `reason`.
  `subagent` has the shape of the box's `subagentUpdate` (`AgentSubagentFrame`, partial); a tool
  item keeps `parentToolId` on `tool` only. A lost turn is recovered with `kinds=all` too, and
  reads its answer only from the chat's own `TEXT`, `ERROR` and `TOOL_USE` rows. A question still
  waiting in the queue is not in the history: it shows in `queue` until its turn starts. Without
  the parameter the Copilot answers the rows 0.2.13 read. Nothing is derived or attached: a frame
  or row without a field leaves it out.
- The events the session already emits carry, as optional fields, what the box frame named:
  `sequence`, `itemId`, `turnId` (the frame's `lifecycle.turnId`) and `parentToolId` on a
  subagent's text and tools. `delta` and `subagentDelta` also carry `itemDelta`, the frame's piece
  of its item without the separator 0.2.13 joined two text items with. `steered` also carries the
  steered message's `turnId`, `sequence` and `clientMessageId`; `turnEnd` carries the `sequence`
  and `turnId` of its `stepFinish`. `turnStart` opened by the box's `stepStart` carries the `text`
  and `clientMessageId` of the message whose turn it is, with `sequence`, `itemId` and `turnId`:
  the question reaches the app there also when the history does not have it yet.
- `session({ taskId })` opened in the middle of a run asks the box for the replay from where the
  loaded history ends (the highest `lastSequence ?? sequence` of its newest `boxLog`), with the
  request the redial already makes, before any live frame: what the Copilot has not recorded yet
  reaches the session and nothing the history has comes twice. When the channel's `boxLog` (new
  optional field of `AgentTaskChannel`) is another log than the history's newest, the replay
  starts at the box log's beginning. On the socket the same decision as the redial is made from
  the box's `hello`: a `lastSequence` short of the history's end is another log too. The channel
  cursor starts at the replay point, so a drop in the middle of the replay asks again for what did
  not arrive. A history without `sequence` asks for no replay, as before. A turn the replay opens
  keeps the session `streaming` after the open. The event source gets the cursor as a fifth,
  optional `open` argument, which a concrete SDK may ignore.
- The queue and subagent state the box sends again after a replay, each a copy of the line that
  said it last with that line's `sequence`, is taken as state: a copy of what the session already
  holds emits no `queueChange` or `subagent` again, and on a fresh open it fills `queue` and
  `subagents`.
- A `toolResult` that comes after its turn ended (a background subagent settling later, sent by the
  box under the turn that called it) is emitted as that tool's `tool` result. It opens no turn,
  leaves `status` and `content` alone and, on the direct channel, does not mark the chat as in a
  turn: it used to be dropped.
- A `stepStart` naming a turn while no turn runs starts that turn with its content clean, and
  `accepted` is emitted at the frame that names the message (`stepStart`, `steer` or
  `messageQueued`). A message sent right after a `turnEnd`, before the previous admission was
  heard, no longer takes the text of the turn that ended, and a turn whose frames arrive in one
  tick gives the same events as one whose frames arrive spaced out. A turn the agent opens by
  itself no longer carries the previous turn's text in `turnEnd.content`. A message sent once the
  box took the opening one, before that admission reached the sending code, goes out as a message
  of its own.

## 0.3.0-beta.2

- `messenger.sendEmail({ to, subject, html, text?, cc?, bcc?, replyTo? })` sends an email through
  Messenger's `POST /api/v1/messages/send` as a `RAW` payload on the `EMAIL` channel and resolves
  with the `messageId` of the accepted message. There is no `from`: Messenger sends with the
  sender of the app in the token, so only the app's backend sends (a token exchanged from an api
  key or the Server Function token). `to`, `cc` and `bcc` are lists with one address per entry;
  absent optional fields are left out of the body.
- Recipient limits, the app's daily quota and the token check stay on Messenger. Their errors
  (`400` above Messenger's recipient cap, `429` with `Retry-After` above the quota, `403` for an
  app end-user token) come from the transport unchanged.
- `apps.update()` takes `emailLoginEnabled` and `passwordLoginEnabled`, sent on Code Studio's
  `PATCH /api/v1/apps/{id}` only when supplied, so omission keeps the current value. Code Studio
  rejects `passwordLoginEnabled: true` while the app inherits the platform login, with a `400`
  and `PASSWORD_LOGIN_REQUIRES_EXCLUSIVE_MODE`, which comes from the transport unchanged.
- `AppDefinition` and `AppSummary` carry both fields when Code Studio returns them. The response
  validator accepts their absence, as a Code Studio that predates them sends, and rejects a value
  that is not a boolean.

## 0.3.0-beta.1

Rollout gate: this version goes into the app SDKs (`@mitralab.io/platform-sdk` and the Functions
SDK) only once the environment has no old agent box left, that is, no box still running on the
`experimental` fork template. An old box takes a message sent during a turn as a new turn start:
it resets the turn's usage and identity, and nothing reports it as an error. The SDK cannot tell
an old box from a new one, so the gate is the bump in the app SDKs, which pin this package to an
exact version.

- The agent session no longer holds messages. Every `send` and `sendAndWait` goes out at once,
  also while a turn runs, before it reached the box, after a delivered `cancel()`, while the
  socket redials and on the Copilot stream. The box steers it into the running turn, queues it
  for a turn of its own, or gives it one when that turn ended, and `sendAndWait` resolves with
  the turn that answered it.
- On the direct channel each message carries `mode: "steer"`, which the new box needs to take
  it into the running turn (without it, the box puts the message in T3's queue), and a
  `clientMessageId`. The box echoes it on the
  `stepStart` that takes it, on the `messageQueued` frame when the provider queues it (the
  message counts as accepted then, with no admission timeout), and on the `error` that refuses
  it, which rejects that message only and leaves the running turn alone. A box that names no
  message keeps the old rule: the oldest one waiting is the one answered.
- While the socket redials, and without the direct channel, a message goes to the Copilot's
  `POST /inputs`, which holds it while the box boots. A failed send rejects and emits `error`.
- A message sent while a turn runs keeps its `agentType` and `reasoningEffort` on the box, which
  leaves the running turn's model alone and applies them when the message gets a turn of its
  own. Only when it goes to the Copilot with a turn running are they dropped, because the
  Copilot restarts the live session for another model. A refusal the Copilot answers with an
  error status rejects that message and emits `error`.
- A message still waiting to go out when the session closes is rejected and not sent. The first
  message of a task that already exists still goes out over REST after a close, as before.
- T3's mid-turn input request reaches the app as a `raw` event of type `user_input_request`,
  with T3's item as payload. `session.respondUserInput(requestId, answers, attachmentsByQuestionId?)`
  sends the answer to the box as T3's own `runtime-request.respond`, on the socket or the box's
  `POST /messages`; `AgentTaskInput` gains that variant. The turn waits for the answer without a
  timeout of its own. An `error` the box sends with a `requestId` refuses that answer only: the
  event is emitted and the turn and the messages waiting for the box are left alone. With the box
  channel down, the answer is not sent and an `error` says so; the Copilot does not take it.
- A turn whose box went away while the socket redialed (the Copilot points the chat to another
  box, the same address comes back with an empty log, or the box's `hello` names another T3
  thread or a log short of the session's cursor) ends as `interrupted` with the text it had, so
  the next message opens a turn of its own. A terminal the new box sends for that turn is
  ignored. On the socket, once the box said which thread it serves, the redial asks for the
  replay only after the new box's `hello`: behind the dev proxy every box of a chat has the same
  address, and asking a new box for the old cursor ended the next message's turn as an empty
  `interrupted`. On the socket, the new box is then replayed from the start of its log, which
  may already hold the start of the next message's turn; over HTTP the stream still opens from
  the sequence the Copilot reported.
- A box `stepFinish` whose `lifecycle` names no turn no longer ends a turn whose `turnId` the
  session already got from the box. A box asked to replay past its log sends such a terminal for
  the turn of a box that is gone; it used to end the running turn as an empty `interrupted` and
  the real terminal right after it was ignored.
- The box's `steer` frame marks where T3 took a message into the running turn, with no turn of
  its own: the session answers that message with the running turn and emits the new `steered`
  event with its `text` and `messageId`, for the app to show it at that point. The frame also
  confirms the message, as `messageQueued` does, and keeps the redial. A message the box steers
  into a turn another client opened follows that turn from the `steer` on.
- A turn whose `sendAndWait` already gave up on `timeoutMs` or `signal` is still closed from the
  history when the stream drops: the recovery no longer stops with the waiter, and the session
  does not stay `streaming` forever. A `sendAndWait` that gives up before the message went out,
  while the task or the box channel is still on its way, no longer drops it: the message goes
  out and the session follows its turn.
- A turn the session closes from the history after the stream dropped closes only on the row
  that ends it: the agent row carrying the turn's usage, or an `ERROR` row. The Copilot writes a
  turn's rows while it runs, so the first new row was often a comment from the middle of the
  turn, and an earlier turn's answer written late looked new; both closed the turn with text that
  was not its answer. A closing row whose usage names a prompt the session had already seen
  answers that earlier prompt and is skipped. Once the live terminal was heard, a terminal with
  usage waits about 3 s for its closing row and one without takes the turn's newest row, as before.
- After a drop, the Copilot stream replays the running turn from what its history had. Frames of
  that turn whose box `sequence` the session already saw are skipped, so text and tools are not
  shown twice.
- A stopped turn the session closes from the history ends as `interrupted`, not `reconciled`. A
  message sent after `cancel()`, while the stop is unanswered, goes out as any other; the box
  holds it until the stopped turn ends and gives it a turn of its own, which its `sendAndWait`
  resolves with.
- On the direct channel, turn frames naming a turn that arrive before the opening message's
  `stepStart` are the tail of an earlier turn (one already closed from the history) and are
  ignored, so its answer is not delivered to the next message.
- Subagents: the `subagent` event and `session.subagents` carry `subagentId`, `toolId`, `status`,
  `progress`, `startedAt`, `endedAt` (epoch ms) and `childThreadId` from the box's
  `subagentUpdate` frame; an update with no status keeps the one before. Frames of the child
  thread, marked with `parentToolId`, come as `subagentDelta` and `subagentTool` and never touch
  the chat's turn: they open none, end none, admit no message and do not change the redial. Their
  text and tools also reach `delta`, `content` and `tool` (with `parentToolId`), as they did in
  0.2.13, so an app that only bumps the version keeps seeing them. `stopSubagent(subagentId)` stops one over the box channel; without it an
  `error` says so and nothing goes out. `AgentTaskInput` gains `mode` and `subagent.stop`,
  `AgentToolEvent` gains `parentToolId`, and `AgentSubagent` and `AgentSubagentStatus` are
  exported.
- `queue`, `editQueueItem`, `removeQueueItem`, `clearQueue`, `queueChange` and `AgentQueueItem`
  are deprecated and kept only for compatibility: the queue is always empty, the methods do
  nothing and the event is never emitted.

## 0.2.13

- `AgentTurnUsage` gains `contextTokens` and `contextWindow`. `contextTokens` is the number of
  tokens occupying the chat's context window at the end of the turn: the prompt of the last
  model request of the main conversation, input plus cache read and cache creation, with
  subagents excluded. `contextWindow` is the model's window size, in tokens, and is kept only
  as a positive integer: the box omits it when it does not know it.
- Both come from the box in `stepFinish`, so they show live in `turnEnd` and in the result
  `sendAndWait` resolves, and in the `agent` item of the history. An invalid value is dropped
  on its own; the rest of the usage stays.

## 0.2.11-beta.0

- Agent turn usage (`AgentTurnUsage`): `inputTokens` and `outputTokens`, and when the harness
  reports them `reasoningTokens`, `cacheReadTokens`, `cacheCreationTokens`, `model`,
  `provider`, `costUsd` (this turn), `costUsdRaw` (the provider session so far) and
  `costSource`. `inputTokens` is the input without cache, as in the legacy platform; cache is
  counted apart in `cacheReadTokens` and `cacheCreationTokens`.
- Also optional on it: `requestCount`, `requests` (`AgentTurnUsageRequest`: `model`,
  `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`), `authMode`
  (`subscription`, `api_key`, `included_ai`, `custom`, `unknown`, or a newer string kept as is),
  `durationMs` and `requestMessageId`. `durationMs` comes from the box in `stepFinish`, live and
  in the history; `authMode` and `requestMessageId` only from the Copilot's record, so they show
  in the history and in a recovered turn, never in the live `turnEnd`.
- `AgentMessage.usage` carries it on the Agent message that closed a turn, as the Copilot
  returns it from `GET /api/v1/tasks/{id}/messages`, and `loadHistory` keeps it on that `agent`
  timeline item. A message without it is still valid (older Copilot).
- `turnEnd`, and the result `sendAndWait` resolves, carry `usage` from the turn's `stepFinish`,
  on the direct channel and on the Copilot stream alike. A turn that reported none has no
  `usage`.
- A usage value the SDK cannot read is dropped, never an error: counts must be non-negative
  integers and costs finite numbers, an invalid field is lost alone, a `requests` item with
  nothing readable leaves the list, and a usage without valid `inputTokens` and `outputTokens`
  is dropped whole. The message page and the turn go on.

## 0.2.10-beta.0

- `agentCredentials.usage(provider, { scope })` reads the last subscription reading a chat on that
  credential reported (`GET /api/v1/credentials/{provider}/usage`), with no chat open:
  `{ harness, observedAt, status, windows: [{ kind, usedPercent, resetsAt, windowSeconds }] }`.
  `windows` carries every window the provider reports (Claude: `FIVE_HOUR`, `WEEKLY`,
  `WEEKLY_OPUS` and any other it sends; Codex: its primary and secondary, named by duration) and
  `status` is the provider's own (Claude: `allowed`, `allowed_warning`, `rejected`; Codex: the
  limit it reports reached, or null). It resolves to `null` while no turn on the provider's
  subscription login has reported one (the Copilot's `CREDENTIAL_USAGE_NOT_FOUND`); any other
  failure, a plain 404 included, still rejects.
- `agentConnections.usage(id, provider)` reads the same for an app connection
  (`GET /api/v1/connections/{id}/providers/{provider}/usage`).
- The Agent session emits `providerUsage`, in the same shape, when the chat's box reports the
  reading during a turn. It comes only on the direct channel of a business agent chat, never on
  the Copilot stream a chat falls back to. A reading that does not parse is dropped, never an
  error.

## 0.2.9-beta.1

- Only a business agent's chat (one with an `agentId`) is created with `runtime: "T3"` and asks
  the Copilot for the direct channel. Any other chat is created and streamed as before: 0.2.9-beta.0
  put T3 on every new chat, which the Copilot refuses outside an agent chat
  (`RUNTIME_REQUIRES_AGENT_APP`).
- A box event stream answered 200 with a type other than `text/event-stream` is a box without
  the HTTP routes: `channelDeclined` `http_unsupported`, without reading it as a stream.
  `AgentFetchResponse` now carries `headers`.
- Box refusals follow the final POST contract: 409, 400, 413, 503 and 504 reject with
  `AgentTaskTurnError` and the box's `error_code` and `message`, the 504 included.

## 0.2.9-beta.0

- Take the chat's direct channel to its box as the Agent session transport. Sessions ask the
  Copilot for the channel (`agentTasks.channel`, `POST /api/v1/tasks/{id}/channel`) and send
  messages and interrupts to the box: on its socket for `websocket`, on its HTTP routes (POST to
  send, SSE to read) for `http`, and on the socket when available or HTTP otherwise for `auto`.
  Same host rule, redial with backoff and replay, and raw `channelDeclined`,
  `channelReconnecting` and `channelConnected` events as the platform SDK 1.2.0.
- Fall back to the concrete SDK's event source and REST inputs only when the channel cannot be
  followed, and always say so with `channelDeclined` (`unavailable`, `body`, `host`,
  `websocket`, `http_unsupported`).
- Accept a WebSocket implementation through `directChannel.WebSocket` and a fetch through
  `directChannel.fetch` for runtimes without a global one. No new dependency.
- Count a message as sent only when the box starts the admitted turn (`stepStart`, or the 200 of
  the HTTP POST), and emit the new `accepted` session event then, or after the Copilot's 202 on
  REST. A refusal in the HTTP answer rejects with `AgentTaskTurnError` and the box's code.
- Create new chats with `runtime: "T3"` when the session can reach the box and names no runtime.
- The HTTP transport is not yet proven against a real box: it waits for the box routes
  (t3code-mitra#180) and a gateway route behind the dev proxy.
- Publish contract corpus `0.2.9-beta.0` with the same parity cases.

## 0.2.0-beta.1

This working tree prepares the `0.2.0-beta.1` package. Publication provenance remains
unreleased until the final source commit and registry artifact exist.

- Accept an inline template definition on integration config creation and on
  provisional credential tests, so an app can connect a provider that has no
  catalog template. `fieldsSchemaInline`, `requestConfigInline`, and
  `loginConfigInline` replace `templateId` and reuse the catalog shapes. The
  producer owns the exclusivity between the two, and Core does not check it.
- Add `IntegrationFieldSchemaInput`, the authoring shape for an inline field,
  which leaves `placeholder` and `default` optional because the producer stores
  an omitted one as null. Responses keep the strict `IntegrationFieldSchema`.
- Read `templateId: null` on configs created from an inline definition and
  validate the three inline fields echoed back on config and list responses.
- Publish contract corpus `0.2.0-beta.1` with the inline create, credential
  test, and listing cases, leaving the released `0.2.0-beta.0` bytes untouched.
- Name the array in the integration template field-schema validation message.
  It now reads `fieldsSchema field 0` instead of `field 0`, because the template
  and inline paths share one validator. Consumers that reimplement Core response
  validation, such as the Python SDK, follow the same wording.

## 0.2.0-beta.0

This working tree prepares the `0.2.0-beta.0` package. Publication provenance remains
unreleased until the final source commit and registry artifact exist.

- Map all 120 tools exposed by the MCP alpha catalog to direct, split, alias, or
  composition-based typed Core capabilities in a versioned parity artifact.
- Add Code Studio app, file, build, deploy, version, and rollback operations.
- Include the producer-supported app icon in create inputs and document Code
  Studio deploy and version pagination defaults.
- Add schema, custom query, import, full Data Source, Function administration,
  agent, workflow, integration resource/template, Copilot, Messenger, member,
  and app context operations.
- Add synchronous and asynchronous anonymous public Function execution through
  a dedicated optional transport with no authenticated-transport fallback.
- Add structural page and nullable response helpers while preserving the
  dependency-free injected transport architecture.
- Preserve producer `createdAt: null` values in `FunctionExecution`,
  `FunctionDefinition`, and Custom Query summary and definition responses.
- Preserve producer `createdAt: null` values in `AgentTask` responses, which the
  Copilot rename mutation returns without the field.
- Preserve full Function batch replacement over PUT while mapping the MCP
  `bulkUpdateFunctions` patch semantics to a separate PATCH operation.
- Add embedded cron fields to single-Function create and patch inputs and
  validate those fields in detail and list responses. Dedicated bulk input
  types exclude the schedule fields discarded by the producer's bulk paths.
- Keep scheduling on the composed Function contract and omit the duplicate
  schedule lifecycle facade and single-Function full-replacement PUT.
- Map MCP Function execution lookup to the nested administration route that
  requires both Function and execution identifiers.
- Separate producer summary and detail DTOs for apps, integration templates,
  template configs, and integration resources, and validate their complete
  response shapes together with app versions and Workflow executions.
- Apply newest-first Code Studio deploy and version sorting by default while
  preserving an explicit caller sort.
- Execute integration template configs by app-scoped alias with the same proxy
  request and response contract used for config identifiers.
- Keep resource execution on `integration.executeResource()` and omit the
  duplicate authoring-module method. Document `integrationAdmin.list()` as the
  direct app-scoped integration listing contract.
- Forward optional Virtual Table and connection settings when creating Custom
  Queries.
- Forward each Agent session's transport preference to the concrete event
  source without coupling Core to HTTP or WebSocket.
- Match stable producer pagination while preserving Integration's legacy flat
  page shape, and return the complete Data Manager records envelope.
- Align IAM current-user, Data Source, Import, Integration connection, Custom
  Query execution, and Messenger notification DTOs with their alpha producers.
- Build app context only from capabilities authorized to an app-scoped token;
  member access remains an explicit IAM operation requiring `MEMBER_READ`.

## 0.1.0

- Add environment-neutral transport and error interfaces.
- Add shared auth, entity, custom query, Function, and integration modules.
- Add safe path encoding and structural response validation.
- Add the canonical SDK parity fixture and testable MCP, JavaScript, and Python matrix.
