# Start here: DMS Planner

DMS Planner is a local-first workspace for projects, tasks, calendar, planning blocks and notes ([planner.dmsinstitute.org](https://planner.dmsinstitute.org)). It is a TypeScript monorepo: a Hono + SQLite API (with REST and MCP), a React + Vite PWA, a Tauri desktop shell and an Expo Android scaffold.

## Setup

```bash
npm install
npm run dev:web     # guest / local mode at http://localhost:5173, data in IndexedDB
npm run db:seed     # needed for cloud sign-in and MCP
npm run dev:api     # API at http://localhost:8787
npm run dev         # API + web together
npm run typecheck
npm run build
npm run mcp         # stdio MCP server
```

Copy `.env.example` to `.env` for API settings.

## Read in

- [README.md](README.md): product shape, stack, keyboard shortcuts and modules.
- [AGENTS.md](AGENTS.md) and [AGENT_SETUP.md](AGENT_SETUP.md): conventions and how agents connect via REST / MCP.
- [docs/LOCAL_FIRST.md](docs/LOCAL_FIRST.md) and [docs/PLATFORMS.md](docs/PLATFORMS.md): how local and cloud data relate, and platform targets.
- Layout: `apps/api`, `apps/web`, `apps/ubuntu`, `apps/android`, `packages/shared` (types, Zod schemas, module registry).

## Good first tasks

1. Add automated tests for the API routes in `apps/api` (there is no test script yet); start with tasks and projects.
2. Take the Android app (`apps/android`) from scaffold to a working task list against the API.
3. Accessibility and keyboard-navigation pass on the web client.
4. Improve the guest (local) to cloud flow, which currently keeps separate copies.
5. Document every MCP tool with an example request in `AGENT_SETUP.md`.

## How to contribute

1. Create a branch from `main` (for example `fix/short-description`).
2. Keep each change small and focused on one thing.
3. Run the checks listed above before you push.
4. Open a pull request against `main` on [DMSI Git](https://git.dmsinstitute.org/DMSI) and describe what changed and how you checked it.
5. Run `npm run typecheck` and `npm run build` before pushing. Put shared types and schemas in `packages/shared`.

## Who to ask

David (DMSI). Open an issue on DMSI Git for questions, or mention it in your pull request.
