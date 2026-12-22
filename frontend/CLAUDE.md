# Frontend: TypeScript/React Instructions

## Project Setup
- The frontend uses Vite 8, React 19 and TypeScript 6 (strict mode). It uses `@vitejs/plugin-react` (Vite 8 transforms JSX with Oxc).
- Unit tests run on Vitest 5 with Testing Library. End-to-end tests run on Playwright (`e2e/`, 54 specs). `e2e/global-setup.ts` starts the test stub (`e2e/stub/`).
- Node 22 or later is required. The Dockerfile uses `node:26-alpine`.

## Architecture
- **Entry:** `src/main.tsx`, then `App.tsx`, then `routes.tsx`. `App.tsx` wraps the routes in the providers (theme, branding, notification, auth).
- **Routing:** `react-router-dom` v7 with `<Routes>` and `<Route>` in `src/routes.tsx`. `ProtectedRoute` guards a route and takes an optional `requiredRole`.
- **UI library:** MUI v9 (`@mui/material`). Use MUI components instead of raw HTML.
- **API client:** Axios instance in `src/api/client.ts`. `src/api/refresh.ts` refreshes the access token (one refresh for all tabs, with Web Locks).
- **API config:** `src/api/config.ts`. `API_BASE_URL` is `http://localhost:8081` in dev and `''` (same origin) in production.
  - Endpoints in `client.ts` include the full `/api/v1/...` path. In production, requests go to `/api/v1/...` on the same origin.
  - nginx (`location /api/` to `backend:8081/api/`) and the Vite dev proxy both keep the `/api` prefix.
- **WebSocket:** `reconnecting-websocket`. The hook `useWebSocket` shares one connection for the whole tab. The connection opens at the first subscription and closes after the last unsubscribe. The hook sends `subscribe` and `unsubscribe` messages for instance logs.
- **Contexts** (`src/context/`):
  - `AuthContext.tsx`: authentication state and JWT.
  - `BrandingContext.tsx`: branding from `GET /api/v1/ui-config`.
  - `NotificationContext.tsx`: toasts and snackbars.
  - `UnreadCountContext.tsx`: one unread notification count for the signed-in shell (30 s poll and a refetch on WebSocket `notification.new`; one request at a time).
  - `ThemeContext.tsx`: light and dark toggle.
- **Hooks** (`src/hooks/`): `useCountdown.ts` (countdown timer), `useUnsavedChanges.ts` (unsaved changes warning), `useDeployHistory.ts` (Deployment History paging, filters and highlights; `useRollbackTargets`), `useWebSocket.ts` (real-time updates).
- **Theme** (`src/theme/`): `index.ts` (MUI theme export), `palette.ts`, `typography.ts`, `components.ts` (default props and style overrides, focus rings, 44 px tap targets below md for buttons, icon buttons, toggle buttons, menu items, list buttons, fields, selects, checkboxes and switches; `e2e/mobile.spec.ts` measures them on each page). `__tests__/contrast.test.ts` checks the palette ratios.
- **Types:** `src/types/index.ts` has the shared TypeScript types.
- **Utils** (`src/utils/`):
  - `roles.ts`: role ranking (`hasAtLeastRole`) and `canModifyInstance`.
  - `timeAgo.ts`: relative timestamps ("2m ago", "3h ago").
  - `expiry.ts`: duration text for the instance expiry.
  - `instanceName.ts`: instance name rule (RFC 1123 label, at most 50 characters).
  - `instanceState.ts`, `deployHistory.ts`, `templateVersion.ts`: instance and template helpers.
  - `quantity.ts`: Kubernetes quantity parsing (cores, binary units).
  - `jwt.ts`: JWT payload decoding. `apiError.ts`: server error messages. `download.ts`: save a Blob as a file.
  - `notificationHelpers.tsx`: toast helpers. `notificationEventTypes.ts`: in-app event types.
  - `formatTrigger` (in `notificationHelpers.tsx`): the "by" text of a notification ("by alice", "by you", "by expiry", "by Cleanup policy nightly"). It returns null when the notification has no trigger. `NotificationCenter/NotificationMeta.tsx` shows it after the time, in the bell menu and on the Notifications page.
  - `recentTemplates.ts`: recently used templates in localStorage.
  - `setupWizard.ts`: dismissed flag of the first-run wizard in localStorage.
  - `actionRuns.ts`: action run status chip, parameter text and page merge helpers; `statusColor` of the job status.
  - `stopTime.ts`: fixed stop time helpers (bounds from `max_instance_ttl_days`, `datetime-local` values, "Stops at" text).

## Component Patterns
- Use functional components only. Do not use class components.
- Use `useState` and `useEffect` for state. Do not use a global state library.
- Use the MUI `sx` prop for styling. Do not use separate CSS files.
- Use TypeScript interfaces for all component props and API response types.
- One directory for each page under `src/pages/`.
  - Simple pages export from `index.tsx`: Login, AuthCallback, AuditLog, Profile, Analytics, CleanupPolicies, ClusterHealth, Notifications, SharedValues, NotFound.
  - Domain pages use named files:
    - `StackInstances/`: `Dashboard.tsx`, `Detail.tsx`, `Form.tsx`, `Compare.tsx`, `CloneDialog.tsx`, `RollbackDialog.tsx`, `ExpiryChip.tsx`, `widgets/`.
    - `StackDefinitions/`: `List.tsx`, `Form.tsx`, `ImportDefinitionDialog.tsx`, `UpgradeDialog.tsx`, `TemplateLinkDialog.tsx`.
    - `Templates/`: `Gallery.tsx`, `Builder.tsx`, `Instantiate.tsx`, `Preview.tsx`, `VersionHistory.tsx`, `PublishDialog.tsx`, `CloneTemplateDialog.tsx`.
    - `Admin/`: `Clusters/`, `NotificationChannels/`, `OrphanedNamespaces/`, `Teams/`, `Users/`.
- Shared components are in `src/components/`:
  - Layout, AccessUrls, BranchSelector, BrandLogo, ConfirmDialog, EmptyState, EntityLink, ErrorBoundary, LoadingState, ProtectedRoute, StatusChip (the status word of a stack or deploy log, `kind="deploy"`), StopTimePicker, TeamBadge (the team chip of a stack, definition or template), TtlSelector, YamlEditor.
  - Design A parts (#822); build pages from these, not page-local copies:
    - PageHeader (one `h1`, one line of purpose, breadcrumbs, actions that wrap on a phone).
    - BottomBar (the inverted bar for save, create and bulk actions: a named region, sticky at the bottom, `scroll-padding-bottom` while it shows; below 900 px the other actions go into More; an action can be `disabled`). The stack page mounts it while there are unsaved changes (#755).
    - RowAction (a labelled text action; the accessible name is "<label> <row>", for example "Edit dev-east"; `destructive` for the error colour).
    - Note (a quiet bordered line: neutral, warning, error; the tone is in hidden text and an icon, not only colour).
    - TableScrollBox (a wide table scrolls sideways in its own box; a named region and a Tab stop).
    - ConfirmDialog `requireText` (typed confirmation). Dialogs are full screen below 900 px.
  - ChartDiffList and TemplateFieldDiffList (template version diff).
  - ThemedDiffViewer (the diff viewer in the app colour mode, with readable line numbers). Use it instead of `react-diff-viewer-continued` directly.
  - DeployPreviewDialog (merged values before deploy, `GET /stack-instances/:id/deploy-preview`).
  - DeploymentHistory (pinned rows, filters, compact rows, folded deploy runs, "Show more", output loaded on open), PodStatusDisplay, QuickDeployDialog, QuotaConfigDialog (`quotaFields.ts`: field list and validation).
  - InstanceQuota (Resource quota section of the instance page: effective values, source chips, override dialog).
  - ExtendTtlMenu, FavoriteButton, FollowButton, NotificationCenter (`variant`: `row` in the expanded sidebar, `rail` with a badge in the collapsed sidebar, `bar` in the phone app bar; the name is "Notifications, 3 new", on the rail "Notifications, 99+ new" over 99; `NotificationTitle.tsx`: row title that also says "unread" to a screen reader).
  - InstanceActionsMenu (custom actions of the instance "Actions" menu; `useJobLog`, `JobLogPanel`, `JobLogDialog`), JsonResultView.
  - ActionRunHistory (Action runs of the instance page: result chips, parameters, "Show more", "Show log").
  - SetupWizard (first-run checklist: cluster, template, instance).

## UX Patterns

### Keyboard Shortcuts
A page can register keyboard shortcuts with `useEffect` and a `keydown` listener. The shortcut must check `document.activeElement`, so it does not fire when an input or textarea has focus:
```typescript
useEffect(() => {
  const handler = (e: KeyboardEvent) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes((document.activeElement?.tagName || ''))) return;
    if (e.key === 'r') handleRefresh();
  };
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}, []);
```
The Dashboard uses `/` (focus the search) and `Escape` (clear the selection or the search).

### Relative Timestamps
Use `timeAgo(date)` from `src/utils/timeAgo.ts` for relative time. It returns strings like "just now", "2m ago", "3h ago", "5d ago". Add an MUI `Tooltip` with the full absolute date for accessibility.

### Recently Used Tracking
Keep recently used items in `localStorage` for quick access. Use a validated array of IDs with a maximum size. Parse it safely: validate the JSON and check the shape. Example: the key `recentTemplates` in the Templates gallery. Use `trackRecentTemplate()` from `src/utils/recentTemplates.ts` to add entries.

### Bulk Operations UI
Use checkboxes for multi-select and a `BottomBar` for the bulk actions.
- Mount a `BottomBar` with the selection count as the summary while items are selected. Older pages still use a `Toolbar` until their design A issue (#754) moves them.
- Use `ConfirmDialog` before a destructive action.
- Show the results in a dialog with a success or error status for each item.

### Role-Based UI
Hide or disable controls that the backend refuses, for example Create Definition and Add/Remove Chart for the role `user` (`hasAtLeastRole(user?.role, 'devops')`). The backend stays the authority.

- Register new pages in `src/routes.tsx`. Add navigation in `src/components/Layout/index.tsx`.

## Accessibility
The specs run in both colour modes. `e2e/a11y.ts` holds the shared axe run, measurements and seed data.
- `accessibility.spec.ts`: pages (`pageList` in `a11y.ts`) and their states: selected row, menus on hover and focus, toasts.
- `accessibility-dialogs.spec.ts`: dialogs. The dialog list is in `e2e/a11yDialogs.ts`, and the phone spec runs it too.
- `accessibility-phone.spec.ts`: the phone layout, and the sideways scroll of tables (`KNOWN_UNDECIDED` relies on it).
- `accessibility-signals.spec.ts`: what axe does not judge: focus rings, tooltips, bars, colour as the only signal.

Rules:
- Add a new page to `pageList`, and open a new dialog in `accessibility-dialogs.spec.ts`.
- A node that axe leaves undecided fails. Add it to `KNOWN_UNDECIDED` only with a selector and a reason.
- Behind text, use a theme token such as `action.hover`, not a fixed `grey.*`: dark mode keeps its white text on the fixed grey (1.09:1).
- Never show a state by colour alone. Add a shape, a weight or text, as `PodHealthIcon` does in `StackInstances/Dashboard.tsx`.
- An accessible name must contain the visible text, in the same order (`label-content-name-mismatch`).
- In `sx`, a `width` or `height` of 1 means 100%. Write `'1px'` for one pixel.

## Page Pattern
- Show a loading state: a centered `CircularProgress` in a `Box`.
- Show an error state: an `Alert` with `severity="error"`.
- Render in this order: loading, then error, then content.
- Page titles: `Typography variant="h4" component="h1"`.
- Wrap the content in MUI `Box` and `Paper` components.

## API Services
Define service objects in `src/api/client.ts` next to the Axios instance. Use `try/catch` and `console.error` for error handling. Each service object and method needs a TSDoc comment with `@param`, `@returns` and `@see` (HTTP method and route).

## TypeScript Config
- Target: ES2020, strict mode.
- `noUnusedLocals` and `noUnusedParameters` are enforced.
- JSX: `react-jsx` (automatic runtime).

## Development
- Dev server: `npm run dev` (port 3000, HMR).
- Build: `npm run build` (`tsc`, then `vite build`).
- Lint: `npm run lint`.
- Tests: Vitest and Testing Library (unit), Playwright (e2e).
- Create a `__tests__/` directory next to each page. Add at least one render test.
