# Contract fixtures

`manifest.json` discovers the current SDK-PARITY-001 contract and every packaged
version. Each entry pins the exact fixture bytes with SHA-256. The versioned
fixtures record the semantic MCP to JavaScript to Python mapping and the request,
response, and error cases shared by the SDK test suites.

The fixture is source data, not a public JavaScript API. A breaking fixture
change requires a new version directory. Consumers may vendor the exact bytes
and pin their copy with a SHA-256 digest so their tests never depend on network
access.

A released version directory is immutable. Adding an operation, or widening the
request or response of one that already exists, means publishing a new version
and moving `current`, never editing bytes another consumer already pinned. Every
declared version keeps its digest verified, so a consumer that has not migrated
stays on the version it vendored.

The `current` version names the package release that will publish it, so it moves
together with `package.json` in the pull request that prepares that release. The
release workflow does not bump anything: it checks that the requested version
already matches `package.json`, runs the full package check, then tags and
publishes.

## Versions

- `0.3.17` is the `0.3.16` parity surface with `sealed` on the message, the sealed turn that
  goes only to a box announcing `sealedTurns`, which the parity cases do not cover. Same parity
  cases; the version exists so a consumer pinning the package can pin a corpus with the same
  number.

- `0.3.16` is the `0.3.15` parity surface with `workspaceId` on the task creation and on the
  message, for the workspace whose included AI pays for the chat, which the parity cases do not
  cover. Same parity cases; the version exists so a consumer pinning the package can pin a corpus
  with the same number.

- `0.3.15` is the `0.3.14` parity surface with `retryUnanswered`, the message kept for the network
  when a step before it got no response, which the parity cases do not cover. Same parity cases;
  the version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.3.14` is the `0.3.13` parity surface with the provisional subagent card on a reopen, the
  queue commands that wait for a reconnecting channel and `backgroundAfter` and `wakeId` on the
  turn event, which the parity cases do not cover. Same parity cases; the version exists so a
  consumer pinning the package can pin a corpus with the same number.

- `0.3.13` is the `0.3.12` parity surface with the session's open that waits for the box's
  `stateSent`, the queue settled on a reopen, the channel reopened on every drop of a running turn
  and the history with the subagent's rows again, which the parity cases do not cover. Same parity
  cases; the version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.3.12` is the `0.3.11` parity surface with the `GOOGLE` value of `CopilotProvider`, the
  session's history by turn and without the subagent's rows (`thread`, `parentToolId`,
  `loadSubagent`), the session reopen, `clientMessageId` on `send` and the `delivery` event, which
  the parity cases do not cover. Same parity cases; the version exists so a consumer pinning the
  package can pin a corpus with the same number.

- `0.3.11` is the `0.3.10` parity surface with the turn state on `AgentTask`, `agentTasks.turnStates`,
  the chat's own instructions and folder (`instructions`, `folderKey`, `setInstructions`), the
  compactions on the session and the agent turn hook types, which the parity cases do not cover.
  Same parity cases; the version exists so a consumer pinning the package can pin a corpus with the
  same number.

- `0.3.10` is the `0.3.9` parity surface with the `files` module for app files on the Data Manager,
  which the parity cases do not cover. Same parity cases; the version exists so a consumer pinning
  the package can pin a corpus with the same number.

- `0.3.9` is the `0.3.8` parity surface with the agent session's history reread that keeps the
  pages already read and the newest live state, and the send refused with the server's own sentence.
  These behaviours are outside the parity cases. Same parity cases; the version exists so a consumer
  pinning the package can pin a corpus with the same number.

- `0.3.8` is the `0.3.7` parity surface with typed `aiProviders.get()` discovery and the removal
  of the app email management methods and app login fields. These surfaces are outside the parity
  cases. Same parity cases; the version exists so a consumer pinning the package can pin a corpus
  with the same number. The changelog lists the breaking removals.

- `0.3.7` is the `0.3.6` parity surface with the agent session's `plan` event and history item,
  which the parity cases do not cover. Same parity cases; the version exists so a consumer pinning
  the package can pin a corpus with the same number.

- `0.3.6` is the `0.3.5` parity surface with a fix in the agent session: the question of a turn
  that runs while the history loads no longer comes back at the end of a page that starts after it.
  Same parity cases; the version exists so a consumer pinning the package can pin a corpus with the
  same number.

- `0.3.5` is the `0.3.4` parity surface with a fix in the agent session: a tab that sends to the
  queue of a chat whose turn runs ends that turn, and `FunctionVersion.code` accepts `null` when the
  Functions API redacts source. Same parity cases; the version exists so a
  consumer pinning the package can pin a corpus with the same number.

- `0.3.4` is the `0.3.3` parity surface with the `notification` history item carrying `source`,
  `outcome`, `summary` and `detail` on top, as the live event does, and a fix in the agent
  session: a redial the box opens with its state no longer hides the replay. Same parity cases; the version
  exists so a consumer pinning the package can pin a corpus with the same number.

- `0.3.3` is the `0.3.2` parity surface with the agent session's `notification` event and history
  item and the tool's `title`, which the parity cases do not cover. Same parity cases; the version
  exists so a consumer pinning the package can pin a corpus with the same number.

- `0.3.2` is the `0.3.1` parity surface with `provider` on the `providerUsage` reading and a fix
  in the agent session: a message still on its way when the session closes goes to the Copilot
  over REST. Same parity cases; the version exists so a consumer pinning the package can pin a
  corpus with the same number.

- `0.3.1` is the `0.3.0` parity surface with `agentCredentials.providers()`, the `before` option of
  `agentTasks.listMessages()`, `session.loadOlder()` and the messenger email templates, which the
  parity cases do not cover. Same
  parity cases; the version exists so a consumer pinning the package can pin a corpus with the same
  number.

- `0.3.0` is the stable release of the `0.3.0-beta.2` surface with the agent session that follows
  T3: the live `history`, the queue mirrored from the box, `steerQueueItem`, `resumeQueue` and
  `backgroundTasks`, which the parity cases do not cover. Same parity cases; the version exists so a
  consumer pinning the stable package can pin a corpus with the same number. Its directory was
  committed before the betas and was never published, so this release ships it as it is.

- `0.3.0-beta.2` is the `0.3.0-beta.1` parity surface republished with `messenger.sendEmail()` and the
  `emailLoginEnabled` and `passwordLoginEnabled` fields of `apps.update()`, which the parity cases do
  not cover. Same parity cases; the version exists so a consumer pinning the package can pin a corpus
  with the same number.

- `0.3.0-beta.1` is the `0.3.0` parity surface published as a beta: the agent session that holds
  no messages. Same parity cases; the version exists so a consumer pinning the package can pin a
  corpus with the same number. `0.3.0-beta.0` shipped the same code without its own corpus and has
  no entry here.

- `0.2.13` is the `0.2.12` parity surface republished with the occupied context of the chat:
  `contextTokens` and `contextWindow` on `AgentTurnUsage`, which the parity cases do not cover.
  Same parity cases; the version exists so a consumer pinning the package can pin a corpus with
  the same number.

- `0.2.12` is the stable release of the `0.2.12-beta.1` surface: a `cancel()` pressed before the turn
  starts waits for the box to admit the prompt and goes out right after it. Same parity cases; the
  version exists so a consumer pinning the stable package can pin a corpus with the same number.

- `0.2.12-beta.1` is the `0.2.11` parity surface republished with the premature stop fix: a `cancel()`
  pressed before the turn starts waits for the box to admit the prompt and goes out right after it.
  The parity cases do not cover the session, so they are the same; the version exists so a consumer
  pinning the package can pin a corpus with the same number. `0.2.12-beta.0` shipped the same code
  without its own corpus and has no entry here.

- `0.2.11` is the stable release of the `0.2.11-beta.0` surface: the agent turn usage in
  `AgentTurnUsage` on `AgentMessage.usage`, on the `agent` item of `loadHistory` and on `turnEnd`
  and `sendAndWait`. Same parity cases; the version exists so a consumer pinning the stable package
  can pin a corpus with the same number.

- `0.2.11-beta.0` is the `0.2.10` parity surface republished with the agent turn usage:
  `AgentTurnUsage` on `AgentMessage.usage`, on the `agent` item of `loadHistory` and on `turnEnd`
  and `sendAndWait`, which the parity cases do not cover. Same parity cases; the version exists so
  a consumer pinning the package can pin a corpus with the same number.

- `0.2.10` is the stable release of the `0.2.10-beta.0` surface: the subscription usage in
  `agentCredentials.usage`, `agentConnections.usage` and the `providerUsage` session event. Same
  parity cases; the version exists so a consumer pinning the stable package can pin a corpus with
  the same number.

- `0.2.10-beta.0` is the `0.2.9` parity surface republished with the subscription usage:
  `agentCredentials.usage`, `agentConnections.usage` and the `providerUsage` session event, every
  window with the provider status, which the parity cases do not cover. Same parity cases; the
  version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.9` is the stable release of the `0.2.9-beta.1` surface: the direct box channel on the
  Agent session, limited to business agent chats. Same parity cases; the version exists so a
  consumer pinning the stable package can pin a corpus with the same number.

- `0.2.9-beta.1` is the `0.2.9-beta.0` parity surface republished with the direct channel
  limited to business agent chats and the box refusals of the final contract. Same parity
  cases; the version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.9-beta.0` is the `0.2.8` parity surface republished with the direct box channel on the
  Agent session and `agentTasks.channel`, which the parity cases do not cover. Same parity cases;
  the version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.8` is the stable release of the `0.2.8-beta.0` surface: the credential scope, the
  person's custom providers, and task creation without the model field. Same parity cases;
  the version exists so a consumer pinning the stable package can pin a corpus with the same number.

- `0.2.8-beta.0` is the `0.2.7-beta.0` parity surface republished without the model field on
  task creation and messages: the agent type carries the custom provider selection. Same parity
  cases; the version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.7-beta.0` is the `0.2.6-beta.0` parity surface republished with the person's custom
  providers through credentials, with the credential scope. Same parity cases; the version
  exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.6-beta.0` is the `0.2.5-beta.0` parity surface republished with custom providers on
  app connections and the model on task creation and messages. Same parity cases; the
  version exists so a consumer pinning the package can pin a corpus with the same number.

- `0.2.5-beta.0` is the `0.2.4` parity surface republished with the credential scope on
  credential calls and task creation. Same parity cases; the version exists so a
  consumer pinning the package can pin a corpus with the same number.

- `0.2.4` is the `0.2.3` parity surface; a prompt in flight survives the session
  closing. Same parity cases; the version exists so a consumer pinning the package
  can pin a corpus with the same number.

- `0.2.3` is the `0.2.2` parity surface republished with the runtime field on task
  creation. Same parity cases; the version exists so a consumer pinning the package
  can pin a corpus with the same number.

- `0.2.2` is the `0.2.0` parity surface republished with the agent session fixes of
  0.2.1, which shipped without a corpus. Same parity cases; the version exists so a
  consumer pinning the stable package can pin a corpus with the same number.

- `0.2.0` is the stable release of the `0.2.0-beta.3` surface. Same parity cases; the
  version exists so consumers pinning the stable package can pin a corpus with the same number.

- `0.2.0-beta.3` carries the same parity surface as `0.2.0-beta.1`. It exists so a
  consumer that pins the package version can pin a corpus with the same number:
  the api key exchange contract added in that release is authentication, not a new
  SDK operation, so no parity case changed.

- `0.1.0` covers the runtime surface: current user, entities, custom queries,
  Function execution, and integration proxying.
- `0.2.0-beta.0` adds the builder tier: SQL batches and table listing, Data Source
  batches, Function administration batches, integration template config
  batches with connection tests and listing, and app members. Its `sources`
  entries pin the producer revisions currently on `origin/alpha`.
- `0.2.0-beta.1` widens integration template configs with the inline definition
  contract. A create item or credential test carries `fieldsSchemaInline`,
  `requestConfigInline`, and `loginConfigInline` instead of a `templateId`, and
  config responses report `templateId: null`. Operations that accept more than
  one request shape now keep one success case per shape. It declares no MCP
  companion artifact because the MCP tool surface is unchanged and each artifact
  carries its own version identity; the matrix stays pinned at `0.2.0-beta.0`.
  The `integrationBuilder` source pin still names the last revision on
  `origin/alpha`, because the producer change is landing in mitra-integration#37.

The `0.2.0-beta.0/mcp-tool-parity.json` companion artifact maps every one of the 120
`@McpTool` methods on `mitra-mcp-server` `origin/alpha` to a typed Core method.
It labels multiplexed tools as split methods and composition or alias tools as
equivalences, so coverage does not require artificial duplicate APIs. The
manifest pins the companion artifact independently.

`0.2.0-beta.0/mcp-alpha-tools.json` is the offline source snapshot behind that matrix.
It records the MCP source paths, class names, complete method signatures, alpha
commit, and a digest over canonical lines containing each return type, method
name, and named parameter type. This makes request and response signature drift
fail the contract check even when a tool keeps the same name. Refresh and verify
it against a fetched MCP checkout with:

```bash
npm run snapshot:mcp -- ../mitra-mcp-server origin/alpha
```

Core executes one success case for every operation plus Core-owned response
validation cases. Functions JavaScript inherits those checks from Core and must
consume every HTTP adapter case itself. Python does not depend on Core, so it
must consume every success, response-validation, and HTTP adapter case. The
consumer requirements in the fixture make those obligations machine-readable.

The executable Function batch cases keep two different contracts: full
replacement through `bulkUpdate` and PUT, and partial preservation through
`bulkPatch` and PATCH. The MCP `bulkUpdateFunctions` tool maps only to the latter.

## Custom query execution

The `customQueryExecution` section records the Data Manager `origin/alpha`
contract used by this beta. The request body contains only `parameters`, and the
producer resolves the Data Source from the authenticated app. Concrete adapters
therefore supply the app-scoped JWT instead of accepting a caller-selected Data
Source identifier.
