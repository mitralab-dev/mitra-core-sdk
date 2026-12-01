import { describe, expect, it } from "vitest"
import {
  SdkCoreConfigurationError,
  SdkCoreResponseError,
  createAgentConnectionsModule,
  createAgentCredentialsModule,
  createAgentTasksModule,
  createAgentsModule,
  createAppsModule,
  createAuthModule,
  createContextModule,
  createCustomQueriesModule,
  createDataSourcesModule,
  createImportsModule,
  createFunctionsAdminModule,
  createIntegrationAdminModule,
  createIntegrationResourcesModule,
  createIntegrationTemplatesModule,
  createMessengerModule,
  createMembersModule,
  createPublicFunctionsModule,
  createSchemaModule,
  createSqlModule,
  createWorkflowsModule,
} from "./index"
import type {
  AgentConnection,
  AgentModel,
  AgentTask,
  CopilotProvider,
  CustomQueryDefinition,
  CustomQuerySummary,
  Transport,
  TransportRequestOptions,
} from "./index"

interface CapturedRequest {
  path: string
  options: TransportRequestOptions
}

class QueueTransport implements Transport {
  readonly requests: CapturedRequest[] = []

  constructor(private readonly responses: unknown[] = []) {}

  async request<T>(path: string, options: TransportRequestOptions = {}): Promise<T> {
    this.requests.push({ path, options })
    if (this.responses.length === 0) throw new Error(`No response for ${path}`)
    return this.responses.shift() as T
  }
}

function springPage<T>(content: T[], totalElements = content.length) {
  return {
    content,
    page: { size: 20, totalElements, totalPages: totalElements === 0 ? 0 : 1, number: 0 },
  }
}

const page = springPage([])
const query = { rows: [], affectedRows: null, durationMs: 1 }

const functionExecution = {
  id: "execution-1",
  functionId: "function-1",
  functionVersionId: "version-1",
  status: "SUCCESS",
  input: {},
  output: {},
  errorMessage: null,
  logs: null,
  durationMs: 1,
  startedAt: null,
  finishedAt: null,
  createdAt: "2026-01-01T00:00:00Z",
}

const functionDefinition = {
  id: "function-1",
  tenantId: "tenant-1",
  appId: "app-1",
  legacyId: null,
  name: "run",
  description: null,
  runtime: "JAVASCRIPT",
  dataSourceId: null,
  visibility: "PRIVATE",
  currentVersion: null,
  cronExpression: null,
  cronInputJson: null,
  cronEnabled: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
const functionSummary = {
  id: functionDefinition.id,
  tenantId: functionDefinition.tenantId,
  appId: functionDefinition.appId,
  legacyId: functionDefinition.legacyId,
  name: functionDefinition.name,
  description: functionDefinition.description,
  runtime: functionDefinition.runtime,
  dataSourceId: functionDefinition.dataSourceId,
  visibility: functionDefinition.visibility,
  cronExpression: functionDefinition.cronExpression,
  cronInputJson: functionDefinition.cronInputJson,
  cronEnabled: functionDefinition.cronEnabled,
  createdAt: functionDefinition.createdAt,
  updatedAt: functionDefinition.updatedAt,
}
const functionVersion = {
  id: "version-1",
  functionId: "function-1",
  status: "PUBLISHED",
  code: "return {}",
  inputSchema: null,
  outputSchema: null,
  secrets: null,
  createdAt: "2026-01-01T00:00:00Z",
}

const appDeploy = {
  id: "deploy-1",
  appId: "app-1",
  appVersionId: "version-1",
  status: "DEPLOYED",
  deployUrl: "https://app.example.com",
  errorMessage: null,
  logs: "Build completed",
  durationMs: 1200,
  startedAt: "2026-01-01T00:00:00Z",
  finishedAt: "2026-01-01T00:00:01Z",
  createdAt: "2026-01-01T00:00:00Z",
}
const appVersion = {
  id: "version-1",
  appId: "app-1",
  status: "DRAFT" as const,
  currentDeploy: null,
  createdAt: "2026-01-01T00:00:00Z",
}
const appDefinition = {
  id: "app-1",
  shortId: "a1-example",
  subdomain: "example",
  brand: "mitra",
  domains: [{ hostname: "example.mitralab.io", kind: "PLATFORM", status: "INACTIVE" }],
  legacyId: null,
  name: "App",
  description: "Example app",
  color: { type: "SOLID", hex: "#7839EE" },
  icon: "box",
  dataSourceId: "data-source-1",
  planId: "plan-1",
  template: "react-vite-shadcn",
  allowSignup: true,
  externalAccessEnabled: false,
  currentVersion: appVersion,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:01Z",
} as const
const appSummary = {
  id: appDefinition.id,
  tenantId: "tenant-1",
  shortId: appDefinition.shortId,
  subdomain: appDefinition.subdomain,
  brand: appDefinition.brand,
  domains: appDefinition.domains,
  legacyId: appDefinition.legacyId,
  name: appDefinition.name,
  description: appDefinition.description,
  color: appDefinition.color,
  icon: appDefinition.icon,
  template: appDefinition.template,
  planId: appDefinition.planId,
  allowSignup: appDefinition.allowSignup,
  externalAccessEnabled: appDefinition.externalAccessEnabled,
  currentVersion: appDefinition.currentVersion,
  createdAt: appDefinition.createdAt,
  updatedAt: appDefinition.updatedAt,
}
const tableDefinition = { tableName: "users", columns: [], foreignKeys: [] }
const customQuery = {
  id: "query-1",
  name: "active_users",
  sql: "SELECT 1",
  isVirtualTable: false,
  connectionId: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
const customQuerySummary = {
  id: customQuery.id,
  name: customQuery.name,
  isVirtualTable: customQuery.isVirtualTable,
  connectionId: customQuery.connectionId,
  createdAt: customQuery.createdAt,
  updatedAt: customQuery.updatedAt,
}
const importDefinition = {
  id: "import-1",
  legacyId: null,
  name: "Import",
  source: { type: "SQL", query: "SELECT 1" },
  target: { tableName: "users", mode: "APPEND", upsertKeyColumns: null },
  processing: { mode: "CHUNKED", orderColumn: null, chunkSize: 10_000 },
  schedule: { cron: null, enabled: false },
  columnMappings: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
const importExecution = {
  id: "import-execution-1",
  importDefinitionId: "import-1",
  importName: "Import",
  status: "PENDING",
  triggerType: "MANUAL",
  totalChunks: null,
  completedChunks: 0,
  failedChunks: 0,
  progressPercent: null,
  rowsTotal: null,
  rowsProcessed: 0,
  queuedAt: "2026-01-01T00:00:00Z",
  startedAt: null,
  completedAt: null,
  durationSeconds: null,
  errorMessage: null,
}
const dataSourceConnection = {
  host: "db.example.com",
  port: 5432,
  schema: null,
  databaseName: "app",
  username: "app",
  credential: null,
  maxPoolSize: null,
  connectionTimeoutMs: null,
  idleTimeoutMs: null,
  minimumIdle: null,
  maxLifetimeMs: null,
  additionalParams: null,
}
const dataSourceDefinition = {
  id: "source-1",
  legacyId: null,
  appId: "app-1",
  name: "Warehouse",
  instanceType: "EXTERNAL",
  dbType: "POSTGRES",
  writeConnectionConfig: dataSourceConnection,
  readConnectionConfig: null,
  connectionStatus: null,
  lastCheckedAt: null,
  storageQuota: null,
}
const agentDefinition = {
  id: "agent-1",
  name: "Assistant",
  functionIds: [],
  autonomous: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
const agentTask = {
  id: "task-1",
  appId: "app-1",
  agentId: null,
  userId: "user-1",
  title: "Task",
  agentType: "CODEX",
  reasoningEffort: null,
  scope: null,
  archived: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
// As the Copilot answered on the local stack (mitra-copilot#585).
const agentLastTurn = {
  turnId: "turn-1",
  status: "COMPLETED",
  finishReason: "stop",
  errorCode: null,
  startedAt: "2026-11-11T21:54:48.703416Z",
  endedAt: "2026-11-11T21:55:12.428074Z",
  messageIds: ["turn-1"],
}
const agentTaskTurn = {
  state: "IDLE",
  currentTurnId: null,
  queuedCount: 0,
  lastTurn: agentLastTurn,
}
const oauthStart = { authUrl: "https://example.com/oauth", state: "state" }
const authentication = { connected: true, email: "user@example.com" }
const deviceAuthorization = {
  deviceAuthId: "device-1",
  userCode: "CODE",
  verificationUri: "https://example.com/device",
  intervalSeconds: 5,
}
const connection = {
  id: "connection-1",
  name: "Primary",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  credentials: [],
}
const workflowDefinition = {
  id: "workflow-1",
  tenantId: "tenant-1",
  appId: "app-1",
  name: "Flow",
  definition: { steps: [] },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
}
const workflowSummary = {
  id: workflowDefinition.id,
  tenantId: workflowDefinition.tenantId,
  appId: workflowDefinition.appId,
  name: workflowDefinition.name,
  createdAt: workflowDefinition.createdAt,
  updatedAt: workflowDefinition.updatedAt,
}
const workflowExecution = {
  id: "workflow-execution-1",
  tenantId: "tenant-1",
  appId: "app-1",
  workflowId: "workflow-1",
  triggerType: "MANUAL",
  triggeredBy: "user-1",
  status: "RUNNING",
  currentStepId: "load-orders",
  context: { orderId: "order-1" },
  errorMessage: null,
  startedAt: "2026-01-01T00:00:01Z",
  finishedAt: null,
  createdAt: "2026-01-01T00:00:00Z",
}
const integrationResource = {
  id: "resource-1",
  tenantId: "tenant-1",
  templateConfigId: "config-1",
  name: "Users",
  method: "GET",
  endpoint: "/users",
  body: { includeInactive: false },
  params: {
    id: { type: "string", required: true, defaultValue: null, description: "User id" },
  },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:01Z",
}
const integrationResourceSummary = {
  id: integrationResource.id,
  name: integrationResource.name,
  method: integrationResource.method,
  endpoint: integrationResource.endpoint,
}
const integrationTemplateSummary = {
  id: "template-1",
  name: "CRM",
  baseUrl: "https://api.example.com",
  proxyMode: "OPEN",
  logoUrl: null,
  templateType: "PROVIDER",
}
const integrationTemplate = {
  ...integrationTemplateSummary,
  loginConfig: {
    url: "https://api.example.com/login",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    query_params: null,
    body_form: null,
    body: { apiKey: "{{api_key}}" },
    token_extraction: { source: "BODY", path: "$.token", name: null },
    token_ttl_seconds: 3600,
  },
  requestConfig: {
    headers: { Authorization: "Bearer {{token}}" },
    credential_rules: [
      { placement: "HEADER", name: "X-Api-Key", path: null, value: "{{api_key}}" },
    ],
  },
  fieldsSchema: [
    {
      key: "api_key",
      label: "API Key",
      type: "secret",
      required: true,
      placeholder: null,
      default: null,
    },
  ],
  documentationUrl: "https://docs.example.com",
}
const templateConfigSummary = {
  id: "config-1",
  appId: "app-1",
  legacyId: null,
  templateId: "template-1",
  alias: "primary",
  status: "connected",
  lastCheckedAt: null,
}
const templateConfig = {
  ...templateConfigSummary,
  tenantId: "tenant-1",
  config: { base_url: "https://api.example.com", api_key: "arn:aws:secretsmanager:key" },
  lastCheckMessage: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:01Z",
}
const integrationExecution = {
  id: "integration-execution-1",
  templateConfigId: "config-1",
  appId: "app-1",
  method: "POST",
  endpoint: "/orders",
  requestBody: { orderId: 42 },
  responseStatus: 201,
  responseBody: { id: 42 },
  durationMs: 84,
  success: true,
  errorMessage: null,
  source: "RESOURCE",
  createdAt: "2026-01-01T00:00:00Z",
}
const failedIntegrationExecution = {
  ...integrationExecution,
  id: "integration-execution-2",
  requestBody: null,
  responseStatus: null,
  responseBody: null,
  durationMs: null,
  success: false,
  errorMessage: "Connection refused",
  source: null,
}

const chatId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

describe("apps and public Functions", () => {
  it("covers the Code Studio lifecycle with encoded paths and file semantics", async () => {
    const transport = new QueueTransport([
      springPage([appSummary]),
      appDefinition,
      appDefinition,
      undefined,
      appDefinition,
      { files: { "src/main.ts": "code" } },
      { files: {} },
      { files: {} },
      appDeploy,
      appDefinition,
      appDeploy,
      undefined,
      appDeploy,
      appDefinition,
      springPage([appDeploy]),
      springPage([appVersion]),
    ])
    const apps = createAppsModule(transport)

    await apps.list({ page: 1, size: 5, search: "App", version: "DRAFT", brand: "mitra" })
    await apps.get("app/1", { version: "DRAFT" })
    await apps.create({
      name: "App",
      color: { type: "SOLID", hex: "#7839EE" },
      icon: "layout-dashboard",
    })
    await apps.delete("app/1")
    await apps.update("app/1", { name: "Renamed" })
    await apps.getFiles("app/1")
    await apps.replaceFiles("app/1", { "src/main.ts": "code" })
    await apps.mergeFiles("app/1", { "old.ts": null })
    await apps.build("app/1")
    await apps.publish("app/1", { externalAccess: true })
    await expect(apps.getDeploy("app/1", "deploy/1")).resolves.toEqual(appDeploy)
    await expect(apps.getCurrentDeploy("app/1")).resolves.toBeNull()
    await apps.cancelBuild("app/1", "deploy/1")
    await apps.rollback("app/1", "version/1")
    await apps.listDeploys("app/1")
    await apps.listVersions("app/1")

    expect(transport.requests.map(({ options }) => options.method)).toContain("PATCH")
    expect(transport.requests[1]?.path).toBe("/api/v1/apps/app%2F1")
    expect(transport.requests[0]?.options.params).toEqual({
      page: 1,
      size: 5,
      sort: "createdAt,desc",
      search: "App",
      version: "DRAFT",
      brand: "mitra",
    })
    expect(transport.requests[1]?.options.params).toEqual({ version: "DRAFT" })
    expect(transport.requests[2]?.options.body).toEqual({
      name: "App",
      color: { type: "SOLID", hex: "#7839EE" },
      icon: "layout-dashboard",
    })
    expect(transport.requests[6]?.options.body).toEqual({ files: { "src/main.ts": "code" } })
    expect(transport.requests[7]?.options.body).toEqual({ files: { "old.ts": null } })
    expect(transport.requests[9]?.options.body).toEqual({ externalAccess: true })
    expect(transport.requests[14]?.options.params).toEqual({
      page: undefined,
      size: undefined,
      sort: "createdAt,desc",
    })
    expect(transport.requests[15]?.options.params).toEqual({
      page: undefined,
      size: undefined,
      sort: "createdAt,desc",
    })

    const overrideTransport = new QueueTransport([page, page])
    const overrideApps = createAppsModule(overrideTransport)
    await overrideApps.listDeploys("app-1", { sort: "status,asc" })
    await overrideApps.listVersions("app-1", { sort: "status,desc" })
    expect(overrideTransport.requests.map(({ options }) => options.params?.sort)).toEqual([
      "status,asc",
      "status,desc",
    ])
  })

  it("uses only the explicit anonymous public transport", async () => {
    const transport = new QueueTransport([
      { success: true, output: { ok: true }, error: null },
      { id: "execution-1", status: "PENDING" },
    ])
    const functions = createPublicFunctionsModule(transport)

    await expect(functions.execute("function/1", { value: 1 })).resolves.toMatchObject({
      success: true,
    })
    await expect(functions.executeAsync("function/1")).resolves.toEqual({
      id: "execution-1",
      status: "PENDING",
    })
    expect(transport.requests[0]).toEqual({
      path: "/public/v1/functions/function%2F1/execute",
      options: {
        method: "POST",
        headers: { "X-Invocation-Type": "sync" },
        body: { input: { value: 1 } },
      },
    })
    expect(transport.requests[1]?.options.headers).toEqual({ "X-Invocation-Type": "async" })
    await expect(createPublicFunctionsModule(undefined).execute("id")).rejects.toBeInstanceOf(
      SdkCoreConfigurationError,
    )
  })
})

describe("Data Manager authoring modules", () => {
  it("preserves nullable createdAt in Custom Query summaries and update responses", async () => {
    const summary: CustomQuerySummary = { ...customQuerySummary, createdAt: null }
    const definition: CustomQueryDefinition = { ...customQuery, createdAt: null }
    const transport = new QueueTransport([springPage([summary]), definition])
    const queries = createCustomQueriesModule(transport)
    const update = { name: "active_users", sql: "SELECT 1", isVirtualTable: false }

    await expect(queries.list()).resolves.toMatchObject({ content: [summary] })
    await expect(queries.update("query/1", update)).resolves.toEqual(definition)
    expect(transport.requests[1]).toEqual({
      path: "/api/v1/custom-queries/query%2F1",
      options: { method: "PUT", body: update },
    })
  })

  it("covers schema, custom query, imports, and Data Source CRUD routes", async () => {
    const schemaTransport = new QueueTransport([
      undefined,
      [],
      [],
      tableDefinition,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    const schema = createSchemaModule(schemaTransport)
    await schema.createTable("Order items", [{ name: "id", type: "UUID", primaryKey: true }])
    await schema.listTables({ scope: "SHARED", includeColumns: true })
    await schema.listAppTables()
    await schema.getTable("Order items")
    await schema.dropTable("Order items")
    await schema.truncateTable("Order items")
    await schema.addColumn("Order items", { name: "name", type: "STRING" })
    await schema.dropColumn("Order items", "old/name")
    expect(schemaTransport.requests[7]?.path).toContain("columns/old%2Fname")

    const queryTransport = new QueueTransport([
      springPage([customQuerySummary]),
      customQuery,
      customQuery,
      customQuery,
      undefined,
      query,
    ])
    const queries = createCustomQueriesModule(queryTransport)
    const summaries = await queries.list()
    expect(summaries.content[0]).not.toHaveProperty("sql")
    expect(queryTransport.requests[0]?.options.params).toEqual({
      page: undefined,
      size: 20,
      sort: "name",
    })
    await queries.get("query/1")
    await queries.create({
      name: "active_users",
      sql: "SELECT 1",
      isVirtualTable: true,
      connectionId: "connection-1",
    })
    expect(queryTransport.requests[2]).toEqual({
      path: "/api/v1/custom-queries",
      options: {
        method: "POST",
        body: {
          name: "active_users",
          sql: "SELECT 1",
          isVirtualTable: true,
          connectionId: "connection-1",
        },
      },
    })
    await queries.update("query/1", {
      name: "active_users",
      sql: "SELECT 1",
      isVirtualTable: false,
    })
    await queries.delete("query/1")
    await queries.execute("query/1", { active: true })
    expect(queryTransport.requests[5]?.options.body).toEqual({ parameters: { active: true } })

    const importTransport = new QueueTransport([
      page,
      importDefinition,
      importDefinition,
      importDefinition,
      undefined,
      importExecution,
      page,
      importExecution,
    ])
    const imports = createImportsModule(importTransport)
    const input = {
      name: "Import",
      source: { type: "SQL" as const, query: "SELECT 1" },
      target: { tableName: "users", mode: "APPEND" as const },
    }
    await imports.list()
    await imports.get("import/1")
    await imports.create(input)
    await imports.update("import/1", input)
    await imports.delete("import/1")
    await imports.execute("import/1")
    await imports.listExecutions({ definitionId: "import/1" })
    await imports.cancelExecution("execution/1")
    expect(importTransport.requests[0]?.path).toBe("/api/v1/data-imports")
    expect(importTransport.requests[6]?.path).toBe("/api/v1/data-imports/executions")

    const dataSourceTransport = new QueueTransport([
      page,
      dataSourceDefinition,
      dataSourceDefinition,
      dataSourceDefinition,
      undefined,
      dataSourceDefinition,
      dataSourceDefinition,
      undefined,
    ])
    const dataSources = createDataSourcesModule(dataSourceTransport)
    const connection = {
      host: "db.example.com",
      port: 5432,
      databaseName: "app",
      username: "app",
    }
    const create = {
      name: "Warehouse",
      instanceType: "EXTERNAL" as const,
      dbType: "POSTGRES" as const,
      writeConnectionConfig: connection,
    }
    await dataSources.list()
    await dataSources.get("source/1")
    await dataSources.create(create)
    await dataSources.update("source/1", create)
    await dataSources.delete("source/1")
    await dataSources.bulkCreate([create])
    await dataSources.bulkUpdate([{ dataSourceId: "source-1", ...create }])
    await dataSources.bulkDelete(["source-1"])
    expect(dataSourceTransport.requests[1]?.path).toContain("source%2F1")
  })

  it("covers direct SQL execution and identity plans", async () => {
    const sqlTransport = new QueueTransport([query])
    await createSqlModule(sqlTransport).executeQuery("SELECT :id", { id: 1 })
    expect(sqlTransport.requests[0]?.options.body).toEqual({
      sql: "SELECT :id",
      parameters: { id: 1 },
    })

    const authTransport = new QueueTransport([
      [
        {
          id: "plan-1",
          code: "FREE",
          name: "Free",
          maxUsers: 5,
          prices: [{ currency: "BRL", amountMinorUnits: 0, interval: "MONTHLY" }],
        },
      ],
    ])
    await expect(createAuthModule(authTransport).listUserPlans()).resolves.toHaveLength(1)
    expect(authTransport.requests[0]?.path).toBe("/api/v1/user-plans")
  })
})

describe("Function administration and app context", () => {
  it("covers Function CRUD, lifecycle, executions, visibility, and secret routes", async () => {
    const transport = new QueueTransport([
      springPage([functionSummary]),
      functionDefinition,
      functionDefinition,
      functionDefinition,
      undefined,
      functionDefinition,
      functionDefinition,
      springPage([functionVersion]),
      functionDefinition,
      springPage([functionExecution]),
      functionExecution,
      { secrets: ["API_KEY"] },
      undefined,
      undefined,
    ])
    const functions = createFunctionsAdminModule(transport)
    const create = { name: "run", runtime: "JAVASCRIPT" as const, code: "return {}" }
    const patch = { name: "run", code: "return {}" }

    await functions.list({ search: "run" })
    await functions.get("function/1")
    await functions.create(create)
    await functions.patch("function/1", patch)
    await functions.delete("function/1")
    await functions.publish("function/1")
    await functions.rollback("function/1", "version/1")
    await functions.listVersions("function/1")
    await functions.setVisibility("function/1", "PUBLIC")
    await functions.listExecutions("function/1")
    await functions.getExecution("function/1", "execution/1")
    await functions.listSecrets("function/1")
    await functions.createSecret("function/1", "API_KEY", "secret")
    await functions.deleteSecret("function/1", "API_KEY")

    expect(transport.requests[6]?.options.body).toEqual({ targetVersionId: "version/1" })
    expect(transport.requests[8]?.options.method).toBe("PATCH")
    expect(transport.requests[12]?.options.body).toEqual({ name: "API_KEY", value: "secret" })
  })

  it("builds the safe app context sequentially with flat truncation metadata", async () => {
    const apps = createAppsModule(
      new QueueTransport([appDefinition, { files: { "z.ts": "z", "a.ts": "a" } }]),
    )
    const schema = createSchemaModule(new QueueTransport([[]]))
    const functionsAdmin = createFunctionsAdminModule(new QueueTransport([springPage([], 1)]))
    const agents = createAgentsModule(new QueueTransport([springPage([])]), new QueueTransport())
    const integrationAdmin = createIntegrationAdminModule(
      new QueueTransport([{ content: [], totalElements: 0 }]),
    )
    const connections = createAgentConnectionsModule(new QueueTransport([[]]))
    const context = createContextModule({
      apps,
      schema,
      functionsAdmin,
      agents,
      integrationAdmin,
      agentConnections: connections,
      getAppId: () => "app/1",
    })

    await expect(context.getAppContext()).resolves.toMatchObject({
      appId: "app/1",
      files: ["a.ts", "z.ts"],
      functions: [],
      functionsTotal: 1,
      functionsTruncated: true,
      agentsTotal: 0,
      integrationsTotal: 0,
    })

    const unavailable = createContextModule({
      apps,
      schema,
      functionsAdmin,
      agents,
      integrationAdmin,
      agentConnections: connections,
    })
    await expect(unavailable.getAppContext()).rejects.toBeInstanceOf(SdkCoreConfigurationError)
  })
})

describe("agent and workflow modules", () => {
  it("splits agent and thread multiplexers into typed methods", async () => {
    const functions = new QueueTransport([
      page,
      agentDefinition,
      agentDefinition,
      agentDefinition,
      undefined,
      [],
      [],
      { deleted: [], notFound: [], deletedCount: 0 },
    ])
    const copilot = new QueueTransport([[]])
    const agents = createAgentsModule(functions, copilot)
    const input = { name: "Assistant" }
    await agents.list()
    await agents.get("agent/1")
    await agents.create(input)
    await agents.update("agent/1", input)
    await agents.delete("agent/1")
    await agents.bulkCreate([input])
    await agents.bulkUpdate([{ id: "agent-1", update: input }])
    await agents.bulkDelete(["agent-1"])
    await agents.listModels("agent/1")
    expect(copilot.requests[0]?.options.params).toEqual({ agentId: "agent/1" })

    const taskTransport = new QueueTransport([
      page,
      agentTask,
      agentTask,
      agentTask,
      agentTask,
      undefined,
      undefined,
      page,
      page,
    ])
    const tasks = createAgentTasksModule(taskTransport)
    await tasks.list({ archived: true, agentId: "agent-1" })
    await tasks.get("task/1")
    await tasks.create({ agentType: "CODEX" })
    await tasks.create({ agentType: "CODEX", agentId: "agent-1", autonomous: true })
    await tasks.rename("task/1", "New title")
    await tasks.archive("task/1")
    await tasks.sendInput("task/1", { type: "message", content: "Hello" })
    await tasks.listMessages("task/1")
    await tasks.listMessages("task/1", {
      size: 50,
      sort: "createdAt,desc",
      kinds: "all",
      include: "plan",
      before: "message-1",
      thread: "root",
      count: "root",
      parentToolId: "tool-1",
    })
    // Without `kinds` the Copilot answers the rows 0.2.13 read; `all` asks for every row, and
    // `include: "plan"` for the `PLAN` rows on top.
    expect(taskTransport.requests[7]?.options.params).toEqual({
      page: undefined,
      size: undefined,
      sort: undefined,
      kinds: undefined,
    })
    expect(taskTransport.requests[8]?.options.params).toEqual({
      page: undefined,
      size: 50,
      sort: "createdAt,desc",
      kinds: "all",
      include: "plan",
      before: "message-1",
      thread: "root",
      count: "root",
      parentToolId: "tool-1",
    })
    expect(taskTransport.requests[3]?.options.body).toEqual({
      agentType: "CODEX",
      agentId: "agent-1",
      autonomous: true,
    })
    expect(taskTransport.requests[4]?.options.method).toBe("PATCH")
  })

  it("preserves a nullable createdAt returned by rename", async () => {
    const renamed: AgentTask = { ...agentTask, title: "New title", createdAt: null }
    const transport = new QueueTransport([renamed])
    const tasks = createAgentTasksModule(transport)

    await expect(tasks.rename("task/1", "New title")).resolves.toEqual(renamed)
    expect(transport.requests).toEqual([
      {
        path: "/api/v1/tasks/task%2F1",
        options: { method: "PATCH", body: { title: "New title" } },
      },
    ])
  })

  it("preserves the scope returned by create", async () => {
    const scoped: AgentTask = { ...agentTask, scope: "ACCOUNT" }
    const transport = new QueueTransport([scoped])
    const tasks = createAgentTasksModule(transport)

    await expect(tasks.create({ agentType: "CODEX", scope: "ACCOUNT" })).resolves.toEqual(scoped)
    expect(transport.requests[0]?.options.body).toEqual({ agentType: "CODEX", scope: "ACCOUNT" })
  })

  it("accepts a task response without scope from an older Copilot", async () => {
    const legacy: Partial<AgentTask> = { ...agentTask }
    delete legacy.scope
    const tasks = createAgentTasksModule(new QueueTransport([legacy]))

    await expect(tasks.get("task-1")).resolves.toEqual(legacy)
  })

  it("reads the turn state the Copilot returns on one task", async () => {
    const running: AgentTask = {
      ...agentTask,
      turn: { state: "RUNNING", currentTurnId: "turn-2", queuedCount: 1, lastTurn: agentLastTurn },
    }
    const never: AgentTask = { ...agentTask, turn: { ...agentTaskTurn, lastTurn: null } }
    const later = {
      ...agentTask,
      turn: {
        ...agentTaskTurn,
        state: "PAUSED",
        lastTurn: { ...agentLastTurn, status: "SKIPPED" },
      },
    }
    const tasks = createAgentTasksModule(
      new QueueTransport([running, never, later, { ...agentTask, turn: null }, agentTask]),
    )

    await expect(tasks.get("task-1")).resolves.toEqual(running)
    await expect(tasks.get("task-1")).resolves.toEqual(never)
    await expect(tasks.get("task-1")).resolves.toEqual(later)
    await expect(tasks.get("task-1")).resolves.toEqual({ ...agentTask, turn: null })
    expect(await tasks.get("task-1")).not.toHaveProperty("turn")
  })

  it.each([
    ["turn", "a list", []],
    ["turn", "text", "IDLE"],
    ["turn state", "no state", { ...agentTaskTurn, state: undefined }],
    ["turn currentTurnId", "a number", { ...agentTaskTurn, currentTurnId: 7 }],
    ["turn queuedCount", "text", { ...agentTaskTurn, queuedCount: "0" }],
    ["turn queuedCount", "a negative count", { ...agentTaskTurn, queuedCount: -1 }],
    ["turn lastTurn", "no lastTurn", { ...agentTaskTurn, lastTurn: undefined }],
    [
      "turn lastTurn turnId",
      "no id",
      { ...agentTaskTurn, lastTurn: { ...agentLastTurn, turnId: null } },
    ],
    [
      "turn lastTurn status",
      "no status",
      { ...agentTaskTurn, lastTurn: { ...agentLastTurn, status: null } },
    ],
    [
      "turn lastTurn messageIds",
      "ids that are not text",
      { ...agentTaskTurn, lastTurn: { ...agentLastTurn, messageIds: [1] } },
    ],
    [
      "turn lastTurn endedAt",
      "a date that is not text",
      { ...agentTaskTurn, lastTurn: { ...agentLastTurn, endedAt: 1 } },
    ],
  ])("returns the task without a turn whose %s comes as %s", async (_field, _shape, turn) => {
    const unreadable = { ...agentTask, turn }
    const tasks = createAgentTasksModule(
      new QueueTransport([unreadable, unreadable, unreadable, springPage([unreadable])]),
    )

    for (const task of [
      await tasks.get("task-1"),
      await tasks.create({ agentType: "CLAUDE" }),
      await tasks.rename("task-1", "Renamed"),
      ...(await tasks.list()).content,
    ]) {
      expect(task).toEqual(agentTask)
      expect(task).not.toHaveProperty("turn")
    }
  })

  it("sends the chat's own instructions on create and reads them back", async () => {
    const created: AgentTask = { ...agentTask, instructions: "You are Ana." }
    const cleared: AgentTask = { ...agentTask, instructions: "" }
    const transport = new QueueTransport([created, cleared, agentTask])
    const tasks = createAgentTasksModule(transport)

    await expect(
      tasks.create({ agentType: "CLAUDE", agentId: "agent-1", instructions: "You are Ana." }),
    ).resolves.toEqual(created)
    await expect(tasks.get("task-1")).resolves.toEqual(cleared)
    expect(await tasks.get("task-1")).not.toHaveProperty("instructions")
    expect(transport.requests[0]?.options.body).toEqual({
      agentType: "CLAUDE",
      agentId: "agent-1",
      instructions: "You are Ana.",
    })
  })

  it("replaces or clears the chat's own instructions", async () => {
    const replaced: AgentTask = { ...agentTask, instructions: "You are Bia." }
    const cleared: AgentTask = { ...agentTask, instructions: "" }
    const transport = new QueueTransport([replaced, cleared])
    const tasks = createAgentTasksModule(transport)

    await expect(tasks.setInstructions?.("task/1", "You are Bia.")).resolves.toEqual(replaced)
    await expect(tasks.setInstructions?.("task/1", null)).resolves.toEqual(cleared)
    expect(transport.requests).toEqual([
      {
        path: "/api/v1/tasks/task%2F1/instructions",
        options: { method: "PUT", body: { instructions: "You are Bia." } },
      },
      {
        path: "/api/v1/tasks/task%2F1/instructions",
        options: { method: "PUT", body: { instructions: null } },
      },
    ])
  })

  it("rejects the instructions of a chat created without them with the Copilot's 409", async () => {
    const refusal = Object.assign(new Error("TASK_INSTRUCTIONS_NEED_A_NEW_CHAT"), { status: 409 })
    const transport: Transport = { request: () => Promise.reject(refusal) }

    await expect(
      createAgentTasksModule(transport).setInstructions?.("task-1", "You are Ana."),
    ).rejects.toBe(refusal)
  })

  it.each([
    ["null", null],
    ["a number", 7],
    ["an object", { text: "You are Ana." }],
  ])("returns the task without instructions that come as %s", async (_shape, instructions) => {
    const unreadable = { ...agentTask, instructions }
    const tasks = createAgentTasksModule(
      new QueueTransport([unreadable, unreadable, unreadable, unreadable]),
    )

    for (const task of [
      await tasks.get("task-1"),
      await tasks.create({ agentType: "CLAUDE" }),
      await tasks.rename("task-1", "Renamed"),
      await tasks.setInstructions?.("task-1", "You are Ana."),
    ]) {
      expect(task).toEqual(agentTask)
      expect(task).not.toHaveProperty("instructions")
    }
  })

  it("sends no instructions key when an untyped caller passes none, and null only when asked", async () => {
    const cleared = { ...agentTask, instructions: "" }
    const transport = new QueueTransport([cleared, cleared])
    const tasks = createAgentTasksModule(transport)
    // What reaches the Copilot is the JSON, where an `undefined` field does not exist.
    const sentBody = (index: number): unknown =>
      JSON.parse(JSON.stringify(transport.requests[index]?.options.body))

    await tasks.setInstructions?.("task-1", undefined as unknown as null)
    expect(sentBody(0)).toEqual({})

    await tasks.setInstructions?.("task-1", null)
    expect(sentBody(1)).toEqual({ instructions: null })
  })

  it("sends the folder key on create and reads it back on every task", async () => {
    const keyed: AgentTask = { ...agentTask, instructions: "", folderKey: "crew-bot_1" }
    const transport = new QueueTransport([keyed, keyed, keyed, springPage([keyed, agentTask])])
    const tasks = createAgentTasksModule(transport)

    await expect(
      tasks.create({ agentType: "CLAUDE", agentId: "agent-1", folderKey: "crew-bot_1" }),
    ).resolves.toEqual(keyed)
    await expect(tasks.get("task-1")).resolves.toEqual(keyed)
    await expect(tasks.setInstructions?.("task-1", null)).resolves.toEqual(keyed)
    const listed = (await tasks.list()).content
    expect(listed).toEqual([keyed, agentTask])
    expect(listed[1]).not.toHaveProperty("folderKey")
    expect(transport.requests[0]).toEqual({
      path: "/api/v1/tasks",
      options: {
        method: "POST",
        body: { agentType: "CLAUDE", agentId: "agent-1", folderKey: "crew-bot_1" },
      },
    })
  })

  it.each([
    ["null", null],
    ["a number", 7],
    ["an object", { key: "crew-bot_1" }],
  ])("returns the task without a folder key that comes as %s", async (_shape, folderKey) => {
    const unreadable = { ...agentTask, folderKey }
    const tasks = createAgentTasksModule(
      new QueueTransport([unreadable, unreadable, unreadable, springPage([unreadable])]),
    )

    for (const task of [
      await tasks.get("task-1"),
      await tasks.create({ agentType: "CLAUDE" }),
      await tasks.setInstructions?.("task-1", "You are Ana."),
      ...(await tasks.list()).content,
    ]) {
      expect(task).toEqual(agentTask)
      expect(task).not.toHaveProperty("folderKey")
    }
  })

  it("reads the turn state of several chats in one request", async () => {
    const states = [
      { taskId: chatId(1), turn: agentTaskTurn },
      { taskId: chatId(2), turn: null },
    ]
    const transport = new QueueTransport([states])
    const tasks = createAgentTasksModule(transport)

    // chatId(3) does not exist, so the Copilot leaves it out of the answer.
    await expect(tasks.turnStates?.([chatId(1), chatId(2), chatId(1), chatId(3)])).resolves.toEqual(
      states,
    )
    expect(transport.requests).toEqual([
      {
        path: "/api/v1/tasks/turn-states",
        options: {
          method: "GET",
          params: { taskIds: [chatId(1), chatId(2), chatId(3)].join(",") },
        },
      },
    ])
  })

  it("sends an id written in two letter cases once, in lower case", async () => {
    const upper = "AAAAAAAA-0000-4000-8000-00000000000A"
    const transport = new QueueTransport([[]])

    await createAgentTasksModule(transport).turnStates?.([upper, upper.toLowerCase(), chatId(2)])

    expect(transport.requests.map(({ options }) => options.params)).toEqual([
      { taskIds: `${upper.toLowerCase()},${chatId(2)}` },
    ])
  })

  it("leaves out an id that is not a UUID, which the Copilot would refuse with the whole request", async () => {
    const transport = new QueueTransport([[{ taskId: chatId(1), turn: null }]])
    const tasks = createAgentTasksModule(transport)

    await expect(tasks.turnStates?.(["draft-7", "", chatId(1), ` ${chatId(2)}`])).resolves.toEqual([
      { taskId: chatId(1), turn: null },
    ])
    expect(transport.requests.map(({ options }) => options.params)).toEqual([
      { taskIds: chatId(1) },
    ])
  })

  it("asks nothing when no id is a UUID", async () => {
    const transport = new QueueTransport()

    await expect(createAgentTasksModule(transport).turnStates?.(["draft-7", ""])).resolves.toEqual(
      [],
    )
    expect(transport.requests).toEqual([])
  })

  it("asks nothing for an empty list of chats", async () => {
    const transport = new QueueTransport()

    await expect(createAgentTasksModule(transport).turnStates?.([])).resolves.toEqual([])
    expect(transport.requests).toEqual([])
  })

  it("splits more than 100 chats into requests of 100 and joins what each answered", async () => {
    const ids = Array.from({ length: 250 }, (_, position) => chatId(position))
    const answer = (taskIds: string[]) => taskIds.map((taskId) => ({ taskId, turn: null }))
    // The Copilot leaves out the chats the caller may not read: here the whole second batch.
    const transport = new QueueTransport([answer(ids.slice(0, 100)), [], answer(ids.slice(200))])

    const states = await createAgentTasksModule(transport).turnStates?.(ids)

    expect(transport.requests.map(({ options }) => options.params)).toEqual([
      { taskIds: ids.slice(0, 100).join(",") },
      { taskIds: ids.slice(100, 200).join(",") },
      { taskIds: ids.slice(200).join(",") },
    ])
    expect(states?.map(({ taskId }) => taskId)).toEqual([...ids.slice(0, 100), ...ids.slice(200)])
  })

  it.each([
    ["an object", { taskId: chatId(1), turn: null }],
    ["an entry with no task id", [{ turn: null }]],
  ])("rejects a turn states answer that is %s", async (_shape, response) => {
    const tasks = createAgentTasksModule(new QueueTransport([response]))

    await expect(tasks.turnStates?.([chatId(1)])).rejects.toBeInstanceOf(SdkCoreResponseError)
  })

  it("answers a null turn for the one entry whose turn it cannot read", async () => {
    const transport = new QueueTransport([
      [
        { taskId: chatId(1), turn: agentTaskTurn },
        { taskId: chatId(2), turn: { state: "IDLE" } },
        { taskId: chatId(3) },
        { taskId: chatId(4), turn: { ...agentTaskTurn, lastTurn: { turnId: 7 } } },
      ],
    ])

    await expect(
      createAgentTasksModule(transport).turnStates?.([chatId(1), chatId(2), chatId(3), chatId(4)]),
    ).resolves.toEqual([
      { taskId: chatId(1), turn: agentTaskTurn },
      { taskId: chatId(2), turn: null },
      { taskId: chatId(3), turn: null },
      { taskId: chatId(4), turn: null },
    ])
  })

  it("rejects the whole call when one batch in the middle fails", async () => {
    const ids = Array.from({ length: 250 }, (_, position) => chatId(position))
    // The transport has no answer for the second request, so that one fails.
    const transport = new QueueTransport([
      ids.slice(0, 100).map((taskId) => ({ taskId, turn: null })),
    ])

    await expect(createAgentTasksModule(transport).turnStates?.(ids)).rejects.toThrow(
      "No response for /api/v1/tasks/turn-states",
    )
    expect(transport.requests).toHaveLength(2)
  })

  it("covers credentials, connections, and workflows", async () => {
    const credentialTransport = new QueueTransport([
      [],
      [],
      undefined,
      undefined,
      oauthStart,
      authentication,
      deviceAuthorization,
      authentication,
    ])
    const credentials = createAgentCredentialsModule(credentialTransport)
    await credentials.list()
    await credentials.listModels("agent-1")
    await credentials.saveApiKey("OPENAI", "secret")
    await credentials.remove("OPENAI")
    await credentials.startOAuth("OPENAI")
    await credentials.exchangeOAuth("OPENAI", { code: "code", state: "state" })
    await credentials.startDeviceAuthorization("OPENAI")
    await credentials.pollDeviceAuthorization("OPENAI", "device/1")
    expect(credentialTransport.requests[0]?.options).toStrictEqual({ method: "GET" })
    expect(credentialTransport.requests[2]?.options).toStrictEqual({
      method: "PUT",
      body: { apiKey: "secret" },
    })
    expect(credentialTransport.requests.map(({ options }) => options.params?.scope)).toEqual(
      Array(8).fill(undefined),
    )

    const connectionTransport = new QueueTransport([
      [],
      connection,
      connection,
      [],
      undefined,
      undefined,
      undefined,
      oauthStart,
      authentication,
      deviceAuthorization,
      authentication,
    ])
    const connections = createAgentConnectionsModule(connectionTransport)
    await connections.list()
    await connections.get("connection/1")
    await connections.create("Primary")
    await connections.bulkCreate([{ name: "Primary" }])
    await connections.delete("connection/1")
    await connections.saveApiKey("connection/1", "OPENAI", "secret")
    await connections.disconnectProvider("connection/1", "OPENAI")
    await connections.startOAuth("connection/1", "OPENAI")
    await connections.exchangeOAuth("connection/1", "OPENAI", { code: "c", state: "s" })
    await connections.startDeviceAuthorization("connection/1", "OPENAI")
    await connections.pollDeviceAuthorization("connection/1", "OPENAI", "device/1")
    expect(connectionTransport.requests[10]?.path).toContain("device%2F1/poll")

    const workflowTransport = new QueueTransport([
      springPage([workflowSummary]),
      workflowDefinition,
      workflowDefinition,
      workflowDefinition,
      undefined,
      workflowExecution,
      page,
      workflowExecution,
      undefined,
    ])
    const workflows = createWorkflowsModule(workflowTransport)
    const workflow = { name: "Flow", definition: { steps: [] } }
    const summaries = await workflows.list()
    expect(summaries.content[0]).not.toHaveProperty("definition")
    await workflows.get("workflow/1")
    await workflows.create(workflow)
    await workflows.update("workflow/1", workflow)
    await workflows.delete("workflow/1")
    await workflows.execute("workflow/1", { value: 1 })
    await workflows.listExecutions("workflow/1")
    await workflows.getExecution("workflow/1", "execution/1")
    await workflows.cancelExecution("workflow/1", "execution/1")
    expect(workflowTransport.requests[8]?.path).toContain("execution%2F1/cancel")
  })
})

describe("credential scope", () => {
  it("sends scope=ACCOUNT on every credential call that asks for it", async () => {
    const transport = new QueueTransport([
      [],
      [],
      undefined,
      undefined,
      oauthStart,
      authentication,
      deviceAuthorization,
      authentication,
    ])
    const credentials = createAgentCredentialsModule(transport)
    const scope = { scope: "ACCOUNT" as const }
    await credentials.list(scope)
    await credentials.listModels("agent-1", scope)
    await credentials.saveApiKey("OPENAI", "secret", scope)
    await credentials.remove("OPENAI", scope)
    await credentials.startOAuth("OPENAI", scope)
    await credentials.exchangeOAuth("OPENAI", { code: "code", state: "state" }, scope)
    await credentials.startDeviceAuthorization("OPENAI", scope)
    await credentials.pollDeviceAuthorization("OPENAI", "device/1", scope)

    expect(transport.requests.map(({ options }) => options.params?.scope)).toEqual(
      Array(8).fill("ACCOUNT"),
    )
    expect(transport.requests[1]?.options.params).toEqual({ agentId: "agent-1", scope: "ACCOUNT" })
    expect(transport.requests[2]).toStrictEqual({
      path: "/api/v1/credentials/OPENAI/api-key",
      options: { method: "PUT", body: { apiKey: "secret" }, params: { scope: "ACCOUNT" } },
    })
  })
})

describe("google api key", () => {
  // CopilotProvider takes any string, so only its named values prove GOOGLE is known.
  type Known<T> = T extends string ? (string extends T ? never : T) : never
  const google: Known<CopilotProvider> = "GOOGLE"

  it("saves the key on the person's account and on the app's connection", async () => {
    const transport = new QueueTransport([undefined, undefined])

    await createAgentCredentialsModule(transport).saveApiKey(google, "gemini-key", {
      scope: "ACCOUNT",
    })
    await createAgentConnectionsModule(transport).saveApiKey("c-1", google, "gemini-key")

    expect(transport.requests).toStrictEqual([
      {
        path: "/api/v1/credentials/GOOGLE/api-key",
        options: { method: "PUT", body: { apiKey: "gemini-key" }, params: { scope: "ACCOUNT" } },
      },
      {
        path: "/api/v1/connections/c-1/providers/GOOGLE/api-key",
        options: { method: "PUT", body: { apiKey: "gemini-key" } },
      },
    ])
  })

  it("connects a Google account on the person, on the app and on a connection", async () => {
    const started = { authUrl: "https://accounts.google.test/o/oauth2", state: "opaque" }
    const code = { code: "4/0A-code", state: "opaque" }
    const verifying = { connected: false, email: null }
    const connected = { connected: true, email: null }
    const transport = new QueueTransport([
      started,
      verifying,
      connected,
      started,
      connected,
      started,
      connected,
    ])
    const credentials = createAgentCredentialsModule(transport)
    const connections = createAgentConnectionsModule(transport)
    const account = { scope: "ACCOUNT" } as const

    await expect(credentials.startOAuth(google)).resolves.toEqual(started)
    await expect(credentials.exchangeOAuth(google, code)).resolves.toEqual(verifying)
    await expect(credentials.exchangeOAuth(google, code)).resolves.toEqual(connected)
    await credentials.startOAuth(google, account)
    await expect(credentials.exchangeOAuth(google, code, account)).resolves.toEqual(connected)
    await expect(connections.startOAuth("c-1", google)).resolves.toEqual(started)
    await expect(connections.exchangeOAuth("c-1", google, code)).resolves.toEqual(connected)

    const personal = { provider: "GOOGLE", ...code }
    const onConnection = "/api/v1/connections/c-1/providers/GOOGLE/oauth"
    expect(
      transport.requests.map(({ path, options }) => [path, options.body, options.params]),
    ).toEqual([
      ["/api/v1/oauth/start", { provider: "GOOGLE" }, undefined],
      ["/api/v1/oauth/exchange", personal, undefined],
      ["/api/v1/oauth/exchange", personal, undefined],
      ["/api/v1/oauth/start", { provider: "GOOGLE" }, account],
      ["/api/v1/oauth/exchange", personal, account],
      [`${onConnection}/start`, undefined, undefined],
      [`${onConnection}/exchange`, code, undefined],
    ])
  })

  it("lists the account, its models and its provider", async () => {
    const status = {
      provider: google,
      connected: true,
      credentialType: "OAUTH",
      accountEmail: null,
      maskedApiKey: null,
    }
    const model = {
      model: "google/gemini-4-neon",
      name: "Gemini 4 Neon",
      provider: google,
      agentType: "GOOGLE_GEMINI_4_NEON",
      reasoningOptions: ["low", "medium", "high"],
      providerName: null,
    }
    const ready = { provider: google, providerName: null, models: [model], usage: null }
    const credentials = createAgentCredentialsModule(
      new QueueTransport([[status], [model], [ready]]),
    )

    await expect(credentials.list()).resolves.toEqual([status])
    await expect(credentials.listModels("a-1")).resolves.toEqual([model])
    await expect(credentials.providers("a-1")).resolves.toEqual([ready])
  })

  it("passes on the refusal of an account that is off", async () => {
    const refusal = new Error("OAUTH_NOT_SUPPORTED")
    const transport: Transport = { request: () => Promise.reject(refusal) }

    await expect(createAgentConnectionsModule(transport).startOAuth("c-1", google)).rejects.toBe(
      refusal,
    )
    await expect(createAgentCredentialsModule(transport).startOAuth(google)).rejects.toBe(refusal)
  })

  it("passes on the refusal of a blank key", async () => {
    const refusal = new Error("VALIDATION_FAILED")
    const transport: Transport = { request: () => Promise.reject(refusal) }

    await expect(
      createAgentConnectionsModule(transport).saveApiKey("c-1", google, " "),
    ).rejects.toBe(refusal)
  })
})

describe("custom providers", () => {
  const customProvider = {
    id: "provider-1",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    maskedApiKey: "gsk_****abcd",
    models: ["llama-3.3-70b"],
  }
  const withCustomProvider: AgentConnection = {
    ...connection,
    customProviders: [customProvider],
  }
  const customModel: AgentModel = {
    model: "custom/provider-1/llama-3.3-70b",
    name: "Groq llama-3.3-70b",
    provider: "CUSTOM",
    agentType: "CUSTOM_AI",
    reasoningOptions: [],
    providerName: "Groq",
  }

  it("creates a custom provider on the connection and reads it back", async () => {
    const transport = new QueueTransport([withCustomProvider])
    const connections = createAgentConnectionsModule(transport)
    const input = {
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "gsk_secret",
      models: ["llama-3.3-70b"],
    }

    await expect(connections.createCustomProvider("connection/1", input)).resolves.toEqual(
      withCustomProvider,
    )
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/connections/connection%2F1/custom-providers",
      options: { method: "POST", body: input },
    })
  })

  it("deletes a custom provider by its encoded id", async () => {
    const transport = new QueueTransport([undefined])
    const connections = createAgentConnectionsModule(transport)

    await expect(
      connections.deleteCustomProvider("connection/1", "provider/1"),
    ).resolves.toBeUndefined()
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/connections/connection%2F1/custom-providers/provider%2F1",
      options: { method: "DELETE" },
    })
  })

  it("rejects a custom provider whose model list is empty or oversized before any request", async () => {
    const transport = new QueueTransport()
    const connections = createAgentConnectionsModule(transport)
    const base = { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk" }

    await expect(
      connections.createCustomProvider("connection-1", { ...base, models: [] }),
    ).rejects.toThrow("models must contain between 1 and 32 items")
    await expect(
      connections.createCustomProvider("connection-1", {
        ...base,
        models: Array.from({ length: 33 }, (_, index) => `model-${index}`),
      }),
    ).rejects.toBeInstanceOf(SdkCoreConfigurationError)
    expect(transport.requests).toEqual([])
  })

  it("accepts a connection without customProviders from an older Copilot", async () => {
    const connections = createAgentConnectionsModule(new QueueTransport([connection]))

    await expect(connections.get("connection-1")).resolves.toEqual(connection)
  })

  it("rejects a custom provider entry missing its models", async () => {
    const incomplete = { ...customProvider, models: undefined }
    const connections = createAgentConnectionsModule(
      new QueueTransport([{ ...connection, customProviders: [incomplete] }]),
    )

    await expect(connections.get("connection-1")).rejects.toBeInstanceOf(SdkCoreResponseError)
  })

  it("preserves providerName on models and tolerates its absence", async () => {
    const builtIn: AgentModel = {
      model: "gpt-5",
      name: "GPT-5",
      provider: "OPENAI",
      agentType: "CODEX",
      reasoningOptions: ["low", "high"],
    }
    const credentials = createAgentCredentialsModule(
      new QueueTransport([[customModel, { ...builtIn, providerName: null }, builtIn]]),
    )

    await expect(credentials.listModels()).resolves.toEqual([
      customModel,
      { ...builtIn, providerName: null },
      builtIn,
    ])
  })

  it("rejects a model whose providerName is not a string", async () => {
    const credentials = createAgentCredentialsModule(
      new QueueTransport([[{ ...customModel, providerName: 1 }]]),
    )

    await expect(credentials.listModels()).rejects.toBeInstanceOf(SdkCoreResponseError)
  })
})

describe("the person's custom providers", () => {
  const customProvider = {
    id: "provider-1",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    maskedApiKey: "gsk_****abcd",
    models: ["llama-3.3-70b"],
  }
  const scope = { scope: "ACCOUNT" as const }

  it("lists the person's custom providers with the credential scope", async () => {
    const transport = new QueueTransport([[customProvider]])
    const credentials = createAgentCredentialsModule(transport)

    await expect(credentials.listCustomProviders(scope)).resolves.toEqual([customProvider])
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/credentials/custom-providers",
      options: { method: "GET", params: { scope: "ACCOUNT" } },
    })
  })

  it("creates a custom provider and returns the person's list after creation", async () => {
    const transport = new QueueTransport([[customProvider]])
    const credentials = createAgentCredentialsModule(transport)
    const input = {
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: "gsk_secret",
      models: ["llama-3.3-70b"],
    }

    await expect(credentials.createCustomProvider(input, scope)).resolves.toEqual([customProvider])
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/credentials/custom-providers",
      options: { method: "POST", body: input, params: { scope: "ACCOUNT" } },
    })
  })

  it("sends no scope on a session token", async () => {
    const transport = new QueueTransport([[], undefined])
    const credentials = createAgentCredentialsModule(transport)

    await credentials.listCustomProviders()
    await credentials.deleteCustomProvider("provider-1")
    expect(transport.requests.map(({ options }) => options.params)).toEqual([undefined, undefined])
  })

  it("deletes a custom provider by its encoded id", async () => {
    const transport = new QueueTransport([undefined])
    const credentials = createAgentCredentialsModule(transport)

    await expect(credentials.deleteCustomProvider("provider/1", scope)).resolves.toBeUndefined()
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/credentials/custom-providers/provider%2F1",
      options: { method: "DELETE", params: { scope: "ACCOUNT" } },
    })
  })

  it("rejects a custom provider whose model list is empty or oversized before any request", async () => {
    const transport = new QueueTransport()
    const credentials = createAgentCredentialsModule(transport)
    const base = { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk" }

    await expect(credentials.createCustomProvider({ ...base, models: [] })).rejects.toThrow(
      "models must contain between 1 and 32 items",
    )
    await expect(
      credentials.createCustomProvider({
        ...base,
        models: Array.from({ length: 33 }, (_, index) => `model-${index}`),
      }),
    ).rejects.toBeInstanceOf(SdkCoreConfigurationError)
    expect(transport.requests).toEqual([])
  })

  it("rejects a list entry missing its masked key or models", async () => {
    await expect(
      createAgentCredentialsModule(
        new QueueTransport([[{ ...customProvider, maskedApiKey: undefined }]]),
      ).listCustomProviders(),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
    await expect(
      createAgentCredentialsModule(
        new QueueTransport([[{ ...customProvider, models: "llama-3.3-70b" }]]),
      ).createCustomProvider({
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: "gsk",
        models: ["llama-3.3-70b"],
      }),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
  })

  it("rejects a create response that is not an array", async () => {
    await expect(
      createAgentCredentialsModule(new QueueTransport([customProvider])).createCustomProvider({
        name: "Groq",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: "gsk",
        models: ["llama-3.3-70b"],
      }),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
  })
})

describe("integration authoring and Messenger", () => {
  it("covers resource and template CRUD", async () => {
    const resourceTransport = new QueueTransport([
      { content: [integrationResourceSummary], totalElements: 1 },
      integrationResource,
      integrationResource,
      integrationResource,
      undefined,
    ])
    const resources = createIntegrationResourcesModule(resourceTransport)
    const create = {
      templateConfigId: "config-1",
      name: "Users",
      method: "GET" as const,
      endpoint: "/users",
    }
    const summaries = await resources.list()
    expect(summaries.content[0]).not.toHaveProperty("templateConfigId")
    await resources.get("resource/1")
    await resources.create(create)
    await resources.update("resource/1", {
      name: "Users",
      method: "GET",
      endpoint: "/users",
    })
    await resources.delete("resource/1")

    const templateTransport = new QueueTransport([
      { content: [integrationTemplateSummary], totalElements: 1 },
      integrationTemplate,
      { content: [templateConfigSummary], totalElements: 1 },
      templateConfig,
    ])
    const templates = createIntegrationTemplatesModule(templateTransport)
    await templates.list()
    await templates.get("template/1")
    await templates.listConfigs()
    await templates.getConfig("config/1")
    expect(templateTransport.requests[1]?.path).toContain("template%2F1")
    expect(templateTransport.requests[0]?.options.params).toEqual({
      page: undefined,
      size: 20,
      sort: "name",
    })
    expect(templateTransport.requests[2]?.options.params).toEqual({
      page: undefined,
      size: 20,
      sort: "alias",
    })

    const messengerTransport = new QueueTransport([{ messageId: "message-1" }])
    await expect(
      createMessengerModule(messengerTransport).notify("Build completed"),
    ).resolves.toEqual({
      messageId: "message-1",
    })
    expect(messengerTransport.requests[0]?.options.body).toEqual({ content: "Build completed" })
  })

  it("covers integration config CRUD and nested execution history", async () => {
    const transport = new QueueTransport([
      templateConfig,
      templateConfig,
      undefined,
      { content: [integrationExecution], totalElements: 1 },
      failedIntegrationExecution,
    ])
    const integration = createIntegrationAdminModule(transport)
    const create = { templateId: "template-1", alias: "primary", values: {} }
    await integration.create(create)
    await integration.update("config/1", { alias: "primary" })
    await integration.delete("config/1")
    await expect(integration.listExecutions("config/1")).resolves.toEqual({
      content: [integrationExecution],
      totalElements: 1,
    })
    await expect(integration.getExecution("config/1", "execution/1")).resolves.toEqual(
      failedIntegrationExecution,
    )
    expect(transport.requests[3]?.path).toContain("config%2F1/executions")
    expect(transport.requests[4]?.path).toContain("execution%2F1")
  })

  it("keeps app ids in IAM paths and outside invitation bodies", async () => {
    const transport = new QueueTransport([
      undefined,
      undefined,
      undefined,
      { revoked: ["user-1"], notFound: [], revokedCount: 1 },
    ])
    const members = createMembersModule(transport)
    await members.invite("app/1", { email: "user@example.com" })
    await members.unsubscribe("app/1", "user/1")
    await members.bulkInvite("app/1", [{ email: "user@example.com" }])
    await members.bulkUnsubscribe("app/1", ["user-1"])
    expect(transport.requests[0]?.path).toBe("/api/v1/apps/app%2F1/users")
    expect(transport.requests[0]?.options.body).not.toHaveProperty("appId")
    expect(transport.requests[1]?.path).toContain("user%2F1")
  })
})

describe("specific response validators", () => {
  interface CompleteResponseContract {
    name: string
    value: Record<string, unknown>
    requiredFields: string[]
    execute: (transport: Transport) => Promise<unknown>
  }

  const withoutField = (value: Record<string, unknown>, field: string): Record<string, unknown> => {
    const result = { ...value }
    delete result[field]
    return result
  }

  const completeResponseContracts: CompleteResponseContract[] = [
    {
      name: "App summary",
      value: appSummary,
      requiredFields: [
        "id",
        "tenantId",
        "shortId",
        "subdomain",
        "brand",
        "domains",
        "legacyId",
        "name",
        "description",
        "color",
        "icon",
        "template",
        "planId",
        "allowSignup",
        "externalAccessEnabled",
        "currentVersion",
        "createdAt",
        "updatedAt",
      ],
      execute: (transport) => createAppsModule(transport).list(),
    },
    {
      name: "App detail",
      value: appDefinition,
      requiredFields: [
        "id",
        "shortId",
        "subdomain",
        "brand",
        "domains",
        "legacyId",
        "name",
        "description",
        "color",
        "icon",
        "dataSourceId",
        "planId",
        "template",
        "allowSignup",
        "externalAccessEnabled",
        "currentVersion",
        "createdAt",
        "updatedAt",
      ],
      execute: (transport) => createAppsModule(transport).get("app-1"),
    },
    {
      name: "App version",
      value: appVersion,
      requiredFields: ["id", "appId", "status", "currentDeploy", "createdAt"],
      execute: (transport) => createAppsModule(transport).listVersions("app-1"),
    },
    {
      name: "Workflow execution",
      value: workflowExecution,
      requiredFields: [
        "id",
        "tenantId",
        "appId",
        "workflowId",
        "triggerType",
        "triggeredBy",
        "status",
        "currentStepId",
        "context",
        "errorMessage",
        "startedAt",
        "finishedAt",
        "createdAt",
      ],
      execute: (transport) =>
        createWorkflowsModule(transport).getExecution("workflow-1", "execution-1"),
    },
    {
      name: "Data Source detail",
      value: dataSourceDefinition,
      requiredFields: [
        "id",
        "legacyId",
        "appId",
        "name",
        "instanceType",
        "dbType",
        "writeConnectionConfig",
        "readConnectionConfig",
        "connectionStatus",
        "lastCheckedAt",
        "storageQuota",
      ],
      execute: (transport) => createDataSourcesModule(transport).get("source-1"),
    },
    {
      name: "Import definition",
      value: importDefinition,
      requiredFields: [
        "id",
        "legacyId",
        "name",
        "source",
        "target",
        "processing",
        "schedule",
        "columnMappings",
        "createdAt",
        "updatedAt",
      ],
      execute: (transport) => createImportsModule(transport).get("import-1"),
    },
    {
      name: "Import execution",
      value: importExecution,
      requiredFields: [
        "id",
        "importDefinitionId",
        "importName",
        "status",
        "triggerType",
        "totalChunks",
        "completedChunks",
        "failedChunks",
        "progressPercent",
        "rowsTotal",
        "rowsProcessed",
        "queuedAt",
        "startedAt",
        "completedAt",
        "durationSeconds",
        "errorMessage",
      ],
      execute: (transport) => createImportsModule(transport).cancelExecution("execution-1"),
    },
    {
      name: "Integration template summary",
      value: integrationTemplateSummary,
      requiredFields: ["id", "name", "baseUrl", "proxyMode", "logoUrl", "templateType"],
      execute: (transport) => createIntegrationTemplatesModule(transport).list(),
    },
    {
      name: "Integration template detail",
      value: integrationTemplate,
      requiredFields: [
        "id",
        "name",
        "baseUrl",
        "proxyMode",
        "logoUrl",
        "templateType",
        "loginConfig",
        "requestConfig",
        "fieldsSchema",
        "documentationUrl",
      ],
      execute: (transport) => createIntegrationTemplatesModule(transport).get("template-1"),
    },
    {
      name: "Template config summary",
      value: templateConfigSummary,
      requiredFields: ["id", "appId", "legacyId", "templateId", "alias", "status", "lastCheckedAt"],
      execute: (transport) => createIntegrationTemplatesModule(transport).listConfigs(),
    },
    {
      name: "Template config detail",
      value: templateConfig,
      requiredFields: [
        "id",
        "tenantId",
        "appId",
        "legacyId",
        "templateId",
        "alias",
        "config",
        "status",
        "lastCheckedAt",
        "lastCheckMessage",
        "createdAt",
        "updatedAt",
      ],
      execute: (transport) => createIntegrationTemplatesModule(transport).getConfig("config-1"),
    },
    {
      name: "Integration resource summary",
      value: integrationResourceSummary,
      requiredFields: ["id", "name", "method", "endpoint"],
      execute: (transport) => createIntegrationResourcesModule(transport).list(),
    },
    {
      name: "Integration resource detail",
      value: integrationResource,
      requiredFields: [
        "id",
        "tenantId",
        "templateConfigId",
        "name",
        "method",
        "endpoint",
        "body",
        "params",
        "createdAt",
        "updatedAt",
      ],
      execute: (transport) => createIntegrationResourcesModule(transport).get("resource-1"),
    },
  ]

  for (const contract of completeResponseContracts) {
    it.each(contract.requiredFields)(`rejects ${contract.name} without %s`, async (field) => {
      const item = withoutField(contract.value, field)
      const response =
        contract.name.includes("summary") || contract.name === "App version"
          ? contract.name.startsWith("Integration")
            ? { content: [item], totalElements: 1 }
            : springPage([item])
          : item
      await expect(contract.execute(new QueueTransport([response]))).rejects.toBeInstanceOf(
        SdkCoreResponseError,
      )
    })
  }

  it.each([
    {
      name: "App color",
      response: { ...appDefinition, color: { type: "SOLID" } },
      execute: (transport: Transport) => createAppsModule(transport).get("app-1"),
    },
    {
      name: "App domain",
      response: { ...appDefinition, domains: [{ hostname: "example.mitralab.io" }] },
      execute: (transport: Transport) => createAppsModule(transport).get("app-1"),
    },
    {
      name: "Integration login config",
      response: {
        ...integrationTemplate,
        loginConfig: withoutField(integrationTemplate.loginConfig, "token_extraction"),
      },
      execute: (transport: Transport) =>
        createIntegrationTemplatesModule(transport).get("template-1"),
    },
    {
      name: "Integration field schema",
      response: {
        ...integrationTemplate,
        fieldsSchema: [withoutField(integrationTemplate.fieldsSchema[0]!, "required")],
      },
      execute: (transport: Transport) =>
        createIntegrationTemplatesModule(transport).get("template-1"),
    },
    {
      name: "Integration resource param",
      response: {
        ...integrationResource,
        params: { id: withoutField(integrationResource.params.id, "defaultValue") },
      },
      execute: (transport: Transport) =>
        createIntegrationResourcesModule(transport).get("resource-1"),
    },
    {
      name: "Data Source write connection",
      response: {
        ...dataSourceDefinition,
        writeConnectionConfig: { ...dataSourceConnection, credential: "secret" },
      },
      execute: (transport: Transport) => createDataSourcesModule(transport).get("source-1"),
    },
    {
      name: "Data Source storage quota",
      response: {
        ...dataSourceDefinition,
        storageQuota: {
          status: "NORMAL",
          usedBytes: 1,
          limitBytes: 10,
          measuredAt: "2026-01-01T00:00:00Z",
          measurementVersion: "1",
        },
      },
      execute: (transport: Transport) => createDataSourcesModule(transport).get("source-1"),
    },
    {
      name: "Import target",
      response: { ...importDefinition, target: { ...importDefinition.target, mode: "INVALID" } },
      execute: (transport: Transport) => createImportsModule(transport).get("import-1"),
    },
    {
      name: "Import execution status",
      response: { ...importExecution, status: "UNKNOWN" },
      execute: (transport: Transport) =>
        createImportsModule(transport).cancelExecution("execution-1"),
    },
  ])("rejects incomplete nested $name", async ({ response, execute }) => {
    await expect(execute(new QueueTransport([response]))).rejects.toBeInstanceOf(
      SdkCoreResponseError,
    )
  })

  const pageOperations: Array<[string, (transport: Transport) => Promise<unknown>]> = [
    ["Function summaries", (transport) => createFunctionsAdminModule(transport).list()],
    [
      "Function versions",
      (transport) => createFunctionsAdminModule(transport).listVersions("function-1"),
    ],
    [
      "Function executions",
      (transport) => createFunctionsAdminModule(transport).listExecutions("function-1"),
    ],
  ]

  for (const [operation, execute] of pageOperations) {
    it.each([{}, "wrong type", { content: [{}], page: { totalElements: 1 } }])(
      `rejects invalid ${operation} page %#`,
      async (response) => {
        await expect(execute(new QueueTransport([response]))).rejects.toBeInstanceOf(
          SdkCoreResponseError,
        )
      },
    )
  }

  const arrayAndObjectOperations: Array<
    [string, (transport: Transport) => Promise<unknown>, unknown[]]
  > = [
    [
      "Function secrets",
      (transport) => createFunctionsAdminModule(transport).listSecrets("function-1"),
      [{}, "wrong type", { secrets: ["VALID", 1] }],
    ],
    [
      "user plans",
      (transport) => createAuthModule(transport).listUserPlans(),
      [{}, "wrong type", [{}]],
    ],
    [
      "bulk unsubscribe result",
      (transport) => createMembersModule(transport).bulkUnsubscribe("app-1", ["user-1"]),
      [{}, "wrong type", { revoked: [1], notFound: [], revokedCount: 1 }],
    ],
  ]

  for (const [operation, execute, responses] of arrayAndObjectOperations) {
    it.each(responses)(`rejects invalid ${operation} response %#`, async (response) => {
      await expect(execute(new QueueTransport([response]))).rejects.toBeInstanceOf(
        SdkCoreResponseError,
      )
    })
  }

  it("rejects invalid Integration connection and Messenger acceptance responses", async () => {
    await expect(
      createIntegrationAdminModule(
        new QueueTransport([
          { status: "ok", durationMs: 1, checkedAt: "2026-01-01T00:00:00Z", message: null },
        ]),
      ).testConfig("config-1"),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
    await expect(
      createMessengerModule(new QueueTransport([{}])).notify("Build completed"),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
  })
})

describe("subscription usage", () => {
  const usage = {
    harness: "claude",
    observedAt: "2026-09-26T12:00:00Z",
    status: "allowed",
    windows: [
      {
        kind: "FIVE_HOUR",
        usedPercent: 42,
        resetsAt: "2026-09-26T15:00:00Z",
        windowSeconds: 18_000,
      },
      { kind: "WEEKLY", usedPercent: 65, resetsAt: "2026-10-01T00:00:00Z", windowSeconds: 604_800 },
    ],
  }

  class FailingTransport implements Transport {
    readonly requests: CapturedRequest[] = []

    constructor(private readonly error: unknown) {}

    async request<T>(path: string, options: TransportRequestOptions = {}): Promise<T> {
      this.requests.push({ path, options })
      throw this.error
    }
  }

  it("reads every window of the credential and the provider status, with the scope", async () => {
    const transport = new QueueTransport([usage])
    const credentials = createAgentCredentialsModule(transport)

    await expect(credentials.usage("ANTHROPIC", { scope: "ACCOUNT" })).resolves.toEqual(usage)
    expect(transport.requests[0]).toStrictEqual({
      path: "/api/v1/credentials/ANTHROPIC/usage",
      options: { method: "GET", params: { scope: "ACCOUNT" } },
    })
  })

  it("reads a connection's windows by its encoded id", async () => {
    const codex = {
      harness: "codex",
      observedAt: "2026-09-26T12:00:00Z",
      status: null,
      windows: [{ kind: "PRIMARY", usedPercent: 7, resetsAt: null, windowSeconds: null }],
    }
    const transport = new QueueTransport([codex])
    const connections = createAgentConnectionsModule(transport)

    await expect(connections.usage("connection/1", "OPENAI")).resolves.toEqual(codex)
    expect(transport.requests[0]?.path).toBe(
      "/api/v1/connections/connection%2F1/providers/OPENAI/usage",
    )
  })

  it("answers null while no turn has reported a window", async () => {
    const notFound = Object.assign(new Error("No subscription usage observed"), {
      status: 404,
      code: "CREDENTIAL_USAGE_NOT_FOUND",
    })

    await expect(
      createAgentCredentialsModule(new FailingTransport(notFound)).usage("ANTHROPIC"),
    ).resolves.toBeNull()
    await expect(
      createAgentConnectionsModule(new FailingTransport(notFound)).usage("c-1", "ANTHROPIC"),
    ).resolves.toBeNull()
  })

  // A Copilot without the route answers a plain 404, which is a deployment problem, not "no
  // reading", and must reach the caller.
  it("rethrows any other failure", async () => {
    const missingRoute = Object.assign(new Error("Not Found"), { status: 404, code: "NOT_FOUND" })

    await expect(
      createAgentCredentialsModule(new FailingTransport(missingRoute)).usage("ANTHROPIC"),
    ).rejects.toBe(missingRoute)
  })

  it.each([
    ["without windows", { ...usage, windows: undefined }],
    ["without the observation time", { ...usage, observedAt: undefined }],
    [
      "with a window whose percentage is text",
      { ...usage, windows: [{ ...usage.windows[0], usedPercent: "42" }] },
    ],
    [
      "with a window without kind",
      { ...usage, windows: [{ ...usage.windows[0], kind: undefined }] },
    ],
  ])("rejects a reading %s", async (_name, response) => {
    await expect(
      createAgentCredentialsModule(new QueueTransport([response])).usage("ANTHROPIC"),
    ).rejects.toBeInstanceOf(SdkCoreResponseError)
  })
})

describe("the providers the next turn can run on", () => {
  const usage = {
    harness: "claude",
    observedAt: "2026-09-26T12:00:00Z",
    status: "allowed",
    windows: [{ kind: "FIVE_HOUR", usedPercent: 42, resetsAt: null, windowSeconds: null }],
  }
  const model = (provider: string, agentType: string, providerName?: string | null) => ({
    model: agentType.toLowerCase(),
    name: agentType,
    provider,
    agentType,
    reasoningOptions: [],
    ...(providerName !== undefined ? { providerName } : {}),
  })

  it("reads the list the Copilot assembles in one call and returns it as is", async () => {
    // The Copilot answers a reading it could not get with usage null, not with a failure.
    const ready = [
      { provider: "ANTHROPIC", providerName: null, models: [model("ANTHROPIC", "OPUS")], usage },
      {
        provider: "CUSTOM",
        providerName: "Groq",
        models: [model("CUSTOM", "CUSTOM_AI", "Groq")],
        usage: null,
      },
      {
        provider: "OPENAI",
        providerName: null,
        models: [model("OPENAI", "GPT", null)],
        usage: null,
      },
    ]
    const transport = new QueueTransport([ready])

    await expect(
      createAgentCredentialsModule(transport).providers("agent-1", { scope: "ACCOUNT" }),
    ).resolves.toEqual(ready)
    expect(transport.requests).toStrictEqual([
      {
        path: "/api/v1/models/providers",
        options: { method: "GET", params: { agentId: "agent-1", scope: "ACCOUNT" } },
      },
    ])
  })

  it("rethrows the Copilot's failure", async () => {
    const failure = Object.assign(new Error("Forbidden"), { status: 403 })
    const transport: Transport = {
      request: () => Promise.reject(failure),
    }

    await expect(createAgentCredentialsModule(transport).providers()).rejects.toBe(failure)
  })

  it("rejects an entry whose reading is not a reading", async () => {
    const transport = new QueueTransport([
      [{ provider: "ANTHROPIC", providerName: null, models: [], usage: { harness: "claude" } }],
    ])

    await expect(createAgentCredentialsModule(transport).providers()).rejects.toThrow(
      "Ready provider response item 0 usage has an invalid observedAt field",
    )
  })
})

describe("turn usage on Agent messages", () => {
  const closing = {
    id: "message-2",
    sender: "AGENT",
    type: "TEXT",
    content: "Done",
    createdAt: "2026-09-30T12:00:01Z",
  }
  const prompt = { ...closing, id: "message-1", sender: "USER", content: "Analyze" }

  async function listWith(...messages: unknown[]) {
    const tasks = createAgentTasksModule(new QueueTransport([springPage(messages)]))
    return (await tasks.listMessages("task-1")).content
  }

  it("keeps the usage the Copilot recorded on the message that closed the turn", async () => {
    const usage = {
      inputTokens: 1_200,
      outputTokens: 340,
      reasoningTokens: 80,
      cacheReadTokens: 900,
      cacheCreationTokens: 100,
      model: "claude-sonnet-4-5",
      provider: "ANTHROPIC",
      costUsd: 0.0123,
      costUsdRaw: 0.5,
      costSource: "provider",
    }

    await expect(listWith(prompt, { ...closing, usage })).resolves.toEqual([
      prompt,
      { ...closing, usage },
    ])
  })

  it("accepts messages without usage, as an older Copilot sends them", async () => {
    const [message] = await listWith(closing)

    expect(message).toEqual(closing)
    expect(message).not.toHaveProperty("usage")
  })

  it("keeps a partial usage, such as Codex with no cost or cache writes", async () => {
    const usage = {
      inputTokens: 500,
      outputTokens: 20,
      cacheReadTokens: 300,
      model: "gpt-5-codex",
      provider: "OPENAI",
    }

    await expect(listWith({ ...closing, usage })).resolves.toEqual([{ ...closing, usage }])
  })

  it("drops only the usage value it cannot read and keeps the rest of the page", async () => {
    const messages = await listWith(
      prompt,
      { ...closing, usage: { inputTokens: 10, outputTokens: 2, costUsd: "0.1", model: 7 } },
      { ...closing, id: "message-3", usage: { outputTokens: 2 } },
      { ...closing, id: "message-4", usage: "lots" },
      { ...closing, id: "message-5", usage: { inputTokens: Number.NaN, outputTokens: 1 } },
    )

    expect(messages).toEqual([
      prompt,
      { ...closing, usage: { inputTokens: 10, outputTokens: 2 } },
      { ...closing, id: "message-3" },
      { ...closing, id: "message-4" },
      { ...closing, id: "message-5" },
    ])
  })

  it("keeps the per-request breakdown, credential mode, duration and opening message", async () => {
    const usage = {
      inputTokens: 1_200,
      outputTokens: 340,
      cacheReadTokens: 900,
      requestCount: 2,
      requests: [
        { model: "claude-sonnet-4-5", inputTokens: 800, outputTokens: 300, cacheReadTokens: 900 },
        {
          model: "claude-haiku-4-5",
          inputTokens: 400,
          outputTokens: 40,
          cacheReadTokens: 0,
          cacheCreationTokens: 50,
        },
      ],
      authMode: "subscription",
      durationMs: 8_450,
      requestMessageId: "message-1",
    }

    await expect(listWith({ ...closing, usage })).resolves.toEqual([{ ...closing, usage }])
  })

  it("keeps partial requests and an authMode this client does not know yet", async () => {
    const usage = {
      inputTokens: 500,
      outputTokens: 20,
      requests: [{ model: "gpt-5-codex" }, { inputTokens: 500, outputTokens: 20 }],
      authMode: "enterprise_pool",
    }

    await expect(listWith({ ...closing, usage })).resolves.toEqual([{ ...closing, usage }])
  })

  it("drops unreadable new fields and bad request items, keeping the rest", async () => {
    const [message] = await listWith({
      ...closing,
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        requestCount: 1.5,
        requests: [
          "call",
          null,
          { model: 7, inputTokens: "10" },
          { model: "claude-sonnet-4-5", inputTokens: 10, outputTokens: Number.NaN },
        ],
        authMode: 3,
        durationMs: "8s",
        requestMessageId: { id: "message-1" },
      },
    })

    expect(message).toEqual({
      ...closing,
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        requests: [{ model: "claude-sonnet-4-5", inputTokens: 10 }],
      },
    })
  })

  it("drops requests that is not a list and a negative requestCount", async () => {
    const [message] = await listWith({
      ...closing,
      usage: { inputTokens: 10, outputTokens: 2, requestCount: -1, requests: { model: "x" } },
    })

    expect(message).toEqual({ ...closing, usage: { inputTokens: 10, outputTokens: 2 } })
  })

  it("keeps the chat context occupancy and drops an invalid one without the rest", async () => {
    const messages = await listWith(
      {
        ...closing,
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: 48_000, contextWindow: 200_000 },
      },
      {
        ...closing,
        id: "message-3",
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: -1, contextWindow: 1.5 },
      },
      {
        ...closing,
        id: "message-4",
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: null, contextWindow: Infinity },
      },
      { ...closing, id: "message-5", usage: { inputTokens: 10, outputTokens: 2 } },
      {
        ...closing,
        id: "message-6",
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: 0, contextWindow: 0 },
      },
    )

    expect(messages).toEqual([
      {
        ...closing,
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: 48_000, contextWindow: 200_000 },
      },
      { ...closing, id: "message-3", usage: { inputTokens: 10, outputTokens: 2 } },
      { ...closing, id: "message-4", usage: { inputTokens: 10, outputTokens: 2 } },
      { ...closing, id: "message-5", usage: { inputTokens: 10, outputTokens: 2 } },
      {
        ...closing,
        id: "message-6",
        usage: { inputTokens: 10, outputTokens: 2, contextTokens: 0 },
      },
    ])
  })

  it("keeps counts only as non-negative integers and costs only as finite numbers", async () => {
    const messages = await listWith(
      {
        ...closing,
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          reasoningTokens: -1,
          cacheReadTokens: 2.5,
          durationMs: -3,
          costUsd: Number.POSITIVE_INFINITY,
          costUsdRaw: 0.25,
          requests: [{ model: "claude-sonnet-4-5", inputTokens: -10, outputTokens: 1.5 }],
        },
      },
      { ...closing, id: "message-3", usage: { inputTokens: 1.5, outputTokens: 2 } },
      { ...closing, id: "message-4", usage: { inputTokens: 10, outputTokens: -2 } },
    )

    expect(messages).toEqual([
      {
        ...closing,
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          costUsdRaw: 0.25,
          requests: [{ model: "claude-sonnet-4-5" }],
        },
      },
      { ...closing, id: "message-3" },
      { ...closing, id: "message-4" },
    ])
  })
})
