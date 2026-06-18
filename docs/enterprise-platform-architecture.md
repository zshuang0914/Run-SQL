# Run SQL Enterprise Platform Architecture

Captured: 2026-06-16 Asia/Shanghai

## Decision

Run SQL should not migrate wholesale to a generic chat or data-agent platform. The product should keep its governed NL2SQL core and adopt proven patterns from three mature open-source products:

- LibreChat for backend chat, agent, tool, stream, and run structure.
- Open WebUI for enterprise authentication, RBAC, groups, admin controls, and resource access patterns.
- LobeHub/LobeChat for frontend interaction quality, agent workspace layout, provider settings, memory/resource management, and modern chat ergonomics.

This keeps the SQL execution boundary under Run SQL control while still borrowing the parts these projects already do well.

## Source Projects

| Project | What to borrow | What not to copy |
|---|---|---|
| LibreChat | Conversation/message model, agent definitions, MCP/tool integration, resumable streams, model/provider abstraction, presets, feedback, usage tracking. | General-purpose assistant feature sprawl, unrestricted tool marketplace, and user-facing tool freedom that bypasses Run SQL's governed execution path. |
| Open WebUI | Roles, additive group permissions, admin-managed users/groups, per-resource ACL, SSO/OIDC/LDAP/SCIM direction, API key governance, observability/admin settings. | Admin privacy assumptions that allow broad chat export without stricter tenant boundaries; Run SQL admins need scoped audit visibility. |
| LobeHub/LobeChat | Polished chat/product layout, model runtime vs agent runtime split, resource/memory/settings surfaces, provider configuration UX, responsive app shell. | Full Next.js/tRPC/Postgres rewrite. Run SQL can keep Vite/React/Express while adopting the product patterns. |

## Target Architecture

```mermaid
flowchart LR
  Web["Run SQL Web App\nLobe-style chat/workbench UX"]
  Admin["Admin Console\nOpen WebUI-style users/groups/resources"]
  API["API/BFF\nExpress today, stable REST contracts"]
  Auth["Auth Service\nlocal now, Logto/OIDC later"]
  Policy["Policy Service\nroles, groups, permissions, ACL"]
  Agent["Agent Runtime\nLibreChat-style runs/messages/tools"]
  NL2SQL["Governed NL2SQL Skill\nschema retrieval, semantic layer, critic"]
  SQLExec["SQL Executor\nper-user DB principal"]
  Repos["Repositories\nMySQL control plane"]
  Vector["Knowledge Index\nQdrant catalog/RAG"]
  Audit["Audit/Feedback/Usage"]
  Warehouse["StarRocks/MySQL Warehouses"]

  Web --> API
  Admin --> API
  API --> Auth
  API --> Policy
  API --> Agent
  Agent --> NL2SQL
  NL2SQL --> Vector
  NL2SQL --> SQLExec
  SQLExec --> Warehouse
  API --> Repos
  Policy --> Repos
  Agent --> Repos
  SQLExec --> Audit
  Audit --> Repos
```

## Core Product Rules

1. User, workspace, memory, conversation, feedback, audit, and usage data are always scoped by `workspace_id` and `user_id`.
2. Catalog/RAG/semantic retrieval may recall broad schema evidence for accuracy, but SQL execution is the hard security boundary.
3. SQL execution must use the current user's mapped database principal, not an application-wide superuser.
4. Permission failures must not expose generated SQL. The user-facing answer should summarize the failure and list the database, table, and column permissions to request.
5. Admins can manage users, groups, data sources, database principals, and permission grants, but admin access to user conversations should be explicit, audited, and preferably tenant-scoped.
6. Agent tools are not arbitrary user-installed tools in the first enterprise cut. Run SQL tools stay allowlisted: catalog, semantic layer, SQL generation, SQL critic, SQL execution, audit, memory, and feedback.

## Backend Model Inspired By LibreChat

Run SQL should make these objects first-class:

| Object | Purpose |
|---|---|
| `conversation` | User-visible thread. Scoped by workspace and owner. |
| `message` | User/assistant/system messages, artifacts, feedback status. |
| `agent` | Configurable Run SQL assistant profile, model, prompt, and allowed skills. |
| `agent_run` | One execution attempt with status, phase, token/cost, trace IDs, and resume metadata. |
| `agent_step` | Ordered skill/tool steps for diagnostics and replay. |
| `tool_call` | Structured invocation and result of catalog, SQL, memory, or audit tools. |
| `artifact` | SQL, table, chart, context evidence, permission request, or error summary. |
| `feedback` | Up/down rating, reason tags, text, message/run linkage. |

Implementation direction:

- Keep `server/agent/runtime.mjs` as the run loop boundary.
- Keep logical tools behind `server/agent/tool-router.mjs`.
- Add repository interfaces for conversations, messages, agent runs, tool calls, feedback, usage, and audit.
- Keep streaming responses resumable by recording run state before sending user-visible chunks.
- Keep all model/provider logic behind a model adapter so DeepSeek/Qwen/OpenAI-compatible providers are interchangeable.

## Enterprise Permissions Inspired By Open WebUI

Run SQL should use a three-layer permission model:

| Layer | Examples | Notes |
|---|---|---|
| Role | `owner`, `admin`, `analyst`, `developer`, `viewer`, `pending` | Baseline trust level. |
| Group | `Finance Analysts`, `Marketing`, `DBA`, `Auditors` | Grants additive capabilities and resource access. |
| Resource ACL | data source, schema, table, semantic metric, memory namespace, trace view | Controls who can view/manage a concrete resource. |

Capabilities should be explicit:

```text
can_query_data
can_manage_users
can_manage_groups
can_manage_data_sources
can_manage_db_principals
can_manage_permission_grants
can_view_trace
can_view_audit
can_manage_memory
can_manage_eval
can_export_conversations
```

Data permissions should be represented separately from UI permissions:

```text
db_principal:
  user_id, workspace_id, data_source_id, db_username, encrypted_db_password

permission_grant:
  subject_type=user|group
  subject_id
  data_source_id
  database_name
  table_name nullable
  column_name nullable
  action=select
```

These grants drive the admin UI and user-facing permission explanations. They do not replace database enforcement; the SQL executor still connects with the user's database principal.

## Frontend Interaction Inspired By LobeHub/LobeChat

Run SQL should keep a workbench-first UI instead of becoming a generic chat clone:

| Surface | Behavior |
|---|---|
| Left rail | Conversations, agents, data sources, saved views. |
| Main chat | User question, assistant answer, result cards, feedback toolbar. |
| Result workspace | Tabs for chart/table/context; SQL hidden on permission failure. |
| Right panel | Schema evidence, permission request, run diagnostics for authorized users. |
| Settings | Profile, model provider, workspace, memory, data source credentials. |
| Admin | Users, groups, roles, data sources, DB principals, permission grants, feedback, audit. |

UX rules:

- Normal users should not see internal trace machinery unless they have `can_view_trace`.
- Permission errors should be actionable: show required database/table/columns and an "申请权限" action later.
- Feedback buttons should be reversible and visually lightweight.
- Conversation memory should be visibly scoped to the logged-in user/workspace.
- Model/provider switching should be an admin or workspace setting first, not a per-message distraction.

## Repository Plan

The repository boundary should support both the current JSONL development mode and a MySQL production mode.

```text
server/repositories/
  json/
    auth-repository.mjs
    conversation-repository.mjs
    feedback-repository.mjs
    audit-repository.mjs
  mysql/
    connection.mjs
    schema.mjs
    auth-repository.mjs
    conversation-repository.mjs
    permission-repository.mjs
    feedback-repository.mjs
    audit-repository.mjs
  index.mjs
```

First MySQL tables:

```text
workspaces
users
workspace_members
groups
group_members
roles
role_permissions
resource_acl
data_sources
db_principals
permission_grants
conversations
messages
agent_runs
agent_steps
tool_calls
artifacts
feedback
usage_events
audit_events
memory_items
```

## Migration Phases

### Phase 1: Control Plane Persistence

- Move auth, users, sessions, feedback, audit, and usage from JSON/JSONL into repository interfaces.
- Add MySQL provider behind the same repository contracts.
- Add migrations and seed local users/groups.

### Phase 2: Admin Console

- Add an admin route in the existing React app.
- Manage users, groups, data sources, DB principals, and permission grants.
- Keep the first version simple and table-driven.

### Phase 3: Enterprise Auth

- Add optional OIDC/Logto-compatible auth adapter while keeping local password auth for development.
- Preserve `workspace_id`, `user_id`, roles, groups, and permissions as internal claims.
- Add SCIM/group sync later if needed.

### Phase 4: Agent Runtime Hardening

- Persist conversations, messages, agent runs, steps, tool calls, artifacts, and resumable stream state.
- Add run replay and failure recovery.
- Keep SQL execution isolated through the governed executor.

### Phase 5: Product UX Polish

- Evolve the chat/workbench UI toward LobeHub-style navigation, settings, resource management, and responsive behavior.
- Add permission request workflows and audit review surfaces.

## Current Cut

Implemented in the first enterprise-platform cut:

- Repository provider switch via `RUNSQL_REPOSITORY_PROVIDER=json|mysql`.
- MySQL schema initialization for users, sessions, groups, data sources, DB principals, permission grants, audit, feedback, usage, and repository events.
- Auth, audit, feedback, learning/reflection, and usage paths now go through repository interfaces.
- `/api/admin/control-plane` exposes a sanitized control-plane snapshot for admins.
- Admin APIs can create/update/delete data sources, groups, group memberships, DB principals, and permission grants.
- DB principal passwords are encrypted with `RUNSQL_CREDENTIAL_SECRET` and never returned to the UI.
- SQL execution now prefers the current user's control-plane DB principal, then an active group DB principal, before falling back to `.env` credentials.
- Permission-denied responses include the required databases, tables, and columns; users can submit permission requests without seeing the SQL.
- Admin APIs and the settings drawer can review permission requests; approving a request creates least-privilege permission grants.
- Admin reviewers can approve a request to the requester or to a user group, and optionally bind the created grants to a data source.
- Admins can create reusable permission templates and apply them to user groups to create least-privilege grants.
- Permission requests can be assigned to reviewers, prioritized, given due dates, and flagged when overdue.
- MySQL control-plane schema is now versioned through `schema_migrations`; `npm run db:migrate` can be used for explicit migration runs.
- DB principal credential encryption can be rotated with `npm run secrets:rotate -- --from <old-secret> --to <new-secret> --yes`.
- User-visible conversations, messages, and message artifacts are persisted through repository-backed APIs and isolated by workspace/user.
- Settings drawer includes an audit review surface that aggregates audit events, agent runs, failures, usage, feedback, trace links, and checkpoint retry actions.
- Individual agent runs now have a replay/detail page at `/admin/runs/:run_id`, with step timeline, trace events, SQL/result artifacts, failure node, retry history, audit/feedback context, and JSON export.
- Optional OIDC/SSO login can auto-provision users into the default workspace while preserving internal roles and permissions.
- Settings drawer shows the control-plane provider, counts, CRUD forms, current group/data source/principal/grant records, and the permission request queue.

Next implementation step: add SCIM/group sync for enterprise identity, then automate real database grants from approved permission requests.
