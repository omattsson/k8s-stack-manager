import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { API_BASE, ensureDefaultCluster } from './helpers';
import {
  checkPage,
  forceInstanceFields,
  hoverAndCheck,
  uniqueName,
  type Mode,
  type PageSetup,
  type Seed,
} from './a11y';
import { mockDeployLog, type MockDeployLog } from './deployLogMock';
import type {
  ActionJobLog,
  ActionRunPage,
  APIKey,
  BulkOperationResponse,
  BulkTemplateResponse,
  CreateAPIKeyResponse,
  InstanceQuotaOverride,
  OrphanedNamespace,
  StackDefinition,
  StackInstance,
  StackTemplate,
  TemplateChartDiff,
  TemplateVersion,
  UpgradeCheckResponse,
  VersionDiffResponse,
  VersionDiffSide,
} from '../src/types';

// Every dialog, every menu and the notification popover (#758), in both colour
// modes. Axe measures the surface, limited to it, and must have measured the title
// or, where the dialog shows mocked content, that content, so that a test cannot
// pass on a fallback or an empty state. Mocks stand in where a state needs a cluster
// or a long setup. They carry their API type: `npm run lint` checks them.

export const seed = {} as Seed;

/** Rows that the admin pages need before a row action can open a dialog. */
export interface AdminSeed {
  token: string;
  userName: string;
  userId: string;
  policyName: string;
  policyId: string;
  channelName: string;
  channelId: string;
  clusterId: string;
  clusterName: string;
  sharedName: string;
  sharedId: string;
  teamName: string;
  teamId: string;
}
export const admin = {} as AdminSeed;

export async function createAdminSeed(request: APIRequestContext): Promise<AdminSeed> {
  const headers = { Authorization: `Bearer ${seed.token}` };
  const post = async (path: string, data: unknown): Promise<{ id: string }> => {
    const res = await request.post(`${API_BASE}/api/v1${path}`, { headers, data });
    expect(res.ok(), `POST ${path}: ${await res.text()}`).toBe(true);
    return res.json();
  };
  await ensureDefaultCluster(request, seed.token);
  const clusters = await (await request.get(`${API_BASE}/api/v1/clusters`, { headers })).json();
  const cluster = clusters.find((c: { is_default: boolean }) => c.is_default) ?? clusters[0];
  const userName = uniqueName('a11y-user').slice(0, 30);
  const policyName = uniqueName('a11y-policy');
  const channelName = uniqueName('a11y-channel');
  const sharedName = uniqueName('a11y-shared');
  const teamName = uniqueName('a11y-team');
  const user = await post('/auth/register', { username: userName, password: 'testpass123', role: 'user', display_name: userName });
  const policy = await post('/admin/cleanup-policies', {
    name: policyName, cluster_id: 'all', action: 'stop', condition: 'idle_days:7', schedule: '0 3 * * *', enabled: false, dry_run: true,
  });
  const channel = await post('/admin/notification-channels', { name: channelName, webhook_url: 'https://example.com/a11y', enabled: false, format: 'generic' });
  const team = await post('/teams', { name: teamName, description: 'Accessibility check' });
  const shared = await post(`/clusters/${cluster.id}/shared-values`, { name: sharedName, description: 'Accessibility check', values: 'key: value\n', priority: 10 });
  return {
    token: seed.token,
    userName,
    userId: user.id,
    policyName,
    policyId: policy.id,
    channelName,
    channelId: channel.id,
    clusterId: cluster.id,
    clusterName: cluster.name,
    sharedName,
    sharedId: shared.id,
    teamName,
    teamId: team.id,
  };
}

export async function deleteAdminSeed(request: APIRequestContext): Promise<void> {
  if (!admin.token) return;
  const headers = { Authorization: `Bearer ${admin.token}` };
  for (const url of [
    `/api/v1/users/${admin.userId}`,
    `/api/v1/admin/cleanup-policies/${admin.policyId}`,
    `/api/v1/admin/notification-channels/${admin.channelId}`,
    `/api/v1/clusters/${admin.clusterId}/shared-values/${admin.sharedId}`,
    `/api/v1/teams/${admin.teamId}`,
  ]) {
    await request.delete(`${API_BASE}${url}`, { headers }).catch(() => undefined);
  }
}

export const instancePage = (status: string, fields: Partial<StackInstance> = {}, extra?: (p: Page) => Promise<unknown>): PageSetup => ({
  path: `/stack-instances/${seed.instanceId}`,
  heading: seed.instanceName,
  // A status other than draft makes the page read the pods: 502 without cluster access.
  allowed5xx: [new RegExp(`^GET /api/v1/stack-instances/${seed.instanceId}/pods$`)],
  before: async (p) => {
    await forceInstanceFields(p, seed.instanceId, { status, ...fields });
    await extra?.(p);
  },
});

const deployHistory = (): MockDeployLog[] => [
  { id: 'a11y-d2', stack_instance_id: seed.instanceId, action: 'deploy', status: 'success', branch: 'main',
    started_at: '2026-10-19T10:00:00Z', completed_at: '2026-10-19T10:00:45Z' },
  { id: 'a11y-d1', stack_instance_id: seed.instanceId, action: 'deploy', status: 'success', branch: 'main',
    started_at: '2026-10-19T09:00:00Z', completed_at: '2026-10-19T09:00:45Z' },
];

export const openActions = async (page: Page, item: string | RegExp) => {
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: item }).click();
};

const clickButton = (name: string | RegExp) => (page: Page) => page.getByRole('button', { name, exact: typeof name === 'string' }).click();

const fromMore = (item: string) => async (page: Page) => {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: item, exact: true }).click();
};

/** Paths of the admin pages, for the dialog table. */
const adminPage = (path: string, heading: string, extra?: Partial<PageSetup>): PageSetup => ({ path, heading, ...extra });

/** A real link needs a published template with charts; the dialogs only need the current link. */
const linkedToTemplate = (): Partial<StackDefinition> => ({ source_template_id: seed.templateId, source_template_version: '1.0.0' });

const publishedPreview = (): PageSetup => ({ path: `/templates/${seed.publishedTemplateId}`, heading: seed.publishedTemplateName });

const apiKeyRows = (): APIKey[] => [
  { id: 'k-1', user_id: 'u', name: 'a11y-key', prefix: 'aa', created_at: '2026-01-01T00:00:00Z' },
];

const mockGeneratedKey = (page: Page) => page.route(/\/api\/v1\/users\/[^/]+\/api-keys$/, (route) => (
  route.request().method() === 'POST'
    ? route.fulfill({
      status: 201,
      json: { id: 'k-1', name: 'a11y-key', prefix: 'aa', raw_key: 'sm_a11y_generated_key', created_at: '2026-01-01T00:00:00Z' } satisfies CreateAPIKeyResponse,
    })
    : route.fulfill({ json: apiKeyRows() })
));

/** One changed chart: ChartDiffList shows the diff viewer only for `has_differences`. */
const changedChart: TemplateChartDiff = {
  chart_name: 'web',
  left_values: 'replicaCount: 1\n',
  right_values: 'replicaCount: 3\n',
  has_differences: true,
  change_type: 'modified',
};

/** A line number of the diff viewer: proves that the viewer rendered, and axe measures it. */
const diffLineNumber = (dialog: Locator) => dialog.locator('[class*="line-number"]').filter({ hasText: /\d/ }).first();

const versionSide = (id: string, version: string, values: string): VersionDiffSide => ({
  id,
  version,
  created_at: '2026-10-19T09:00:00Z',
  snapshot: {
    template: {
      name: 'a11y', description: 'a11y', category: 'Web', default_branch: 'main', repository_url: '', is_published: true, version,
    },
    charts: [{ chart_name: 'web', repo_url: 'https://charts.example.com', default_values: values, locked_values: '', is_required: false, sort_order: 0 }],
  },
});

const mockTemplateVersions = async (page: Page, fields: Partial<StackTemplate> = {}) => {
  const id = seed.publishedTemplateId;
  await page.route(new RegExp(`/api/v1/templates/${id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    return route.fulfill({ response: res, json: { ...(await res.json()), ...fields } });
  });
  await page.route(new RegExp(`/api/v1/templates/${id}/versions(\\?.*)?$`), (route) => route.fulfill({
    json: [
      { id: 'v2', template_id: id, version: '2.0.0', change_summary: 'Second', created_by: 'u', created_at: '2026-10-19T10:00:00Z' },
      { id: 'v1', template_id: id, version: '1.0.0', change_summary: 'First', created_by: 'u', created_at: '2026-10-19T09:00:00Z' },
    ] satisfies TemplateVersion[],
  }));
  await page.route(new RegExp(`/api/v1/templates/${id}/versions/diff(\\?.*)?$`), (route) => route.fulfill({
    json: {
      left: versionSide('v1', '1.0.0', 'replicaCount: 1\n'),
      right: versionSide('v2', '2.0.0', 'replicaCount: 3\n'),
      chart_diffs: [changedChart],
    } satisfies VersionDiffResponse,
  }));
};

export interface DialogState {
  name: string;
  setup: () => PageSetup;
  open: (page: Page, dialog: Locator) => Promise<unknown>;
  /** The element that axe must measure. Default: the title. */
  checked?: (dialog: Locator) => Locator;
  /** On a phone axe cannot read the diff gutter (KNOWN_UNDECIDED): measure this element instead. */
  phoneChecked?: (dialog: Locator) => Locator;
  /** Hover this element and check again. */
  hover?: (dialog: Locator) => Locator;
}

export const DIALOGS: DialogState[] = [
  // Instance page
  {
    name: 'instance: delete',
    setup: () => instancePage('running'),
    // The typed name enables the delete button, so it can be hovered.
    open: async (page) => {
      await openActions(page, 'Delete');
      await page.getByRole('dialog').getByLabel(`Type "${seed.instanceName}" to confirm`).fill(seed.instanceName);
    },
    hover: (d) => d.getByRole('button', { name: 'Delete stack and namespace' }),
  },
  {
    name: 'instance: stop',
    setup: () => instancePage('running'),
    open: clickButton('Stop'),
    hover: (d) => d.getByRole('button', { name: 'Stop' }),
  },
  {
    name: 'instance: clean namespace',
    setup: () => instancePage('running'),
    open: (page) => openActions(page, 'Clean namespace'),
  },
  {
    name: 'instance: clone, with the error text of a field',
    setup: () => instancePage('running'),
    open: async (page, dialog) => {
      await openActions(page, 'Clone');
      await dialog.getByRole('textbox', { name: 'Name' }).fill('NOT_VALID');
    },
    checked: (d) => d.locator('.MuiFormHelperText-root.Mui-error'),
  },
  {
    name: 'instance: rollback',
    setup: () => instancePage('running', {}, (p) => mockDeployLog(p, seed.instanceId, deployHistory)),
    open: clickButton('Rollback'),
    checked: (d) => d.locator('.MuiAlert-message').first(),
    hover: (d) => d.getByRole('button', { name: 'Roll Back' }),
  },
  {
    name: 'instance: extend until',
    setup: () => instancePage('running', { ttl_minutes: 600, expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
    open: async (page) => {
      await page.getByRole('button', { name: /^Extend/ }).first().click();
      await page.getByRole('menuitem', { name: 'Custom...' }).click();
    },
  },
  {
    name: 'instance: deploy preview',
    // Previous values make it a diff; a first deploy shows only the values (#755).
    setup: () => instancePage('draft', {}, (p) => p.route(new RegExp(`/api/v1/stack-instances/${seed.instanceId}/deploy-preview$`), (route) => route.fulfill({ json: {
      instance_id: seed.instanceId,
      instance_name: seed.instanceName,
      charts: [{ chart_name: 'app', previous_values: 'replicaCount: 1\n', pending_values: 'replicaCount: 2\n', has_changes: true }],
    } }))),
    open: clickButton('Deploy'),
    checked: diffLineNumber,
  },
  {
    name: 'instance: deploy preview, first deploy',
    setup: () => instancePage('draft'),
    open: clickButton('Deploy'),
    checked: (dialog) => dialog.locator('pre').first(),
  },
  {
    name: 'instance: unsaved changes',
    setup: () => instancePage('draft'),
    open: async (page) => {
      await page.getByRole('combobox', { name: /^Branch/ }).first().fill('a11y-changed');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    },
  },
  {
    name: 'instance: quota override',
    setup: () => instancePage('running'),
    open: clickButton('Edit override'),
  },
  {
    name: 'instance: remove the quota override',
    setup: () => instancePage('running', {}, (p) => p.route(
      new RegExp(`/api/v1/stack-instances/${seed.instanceId}/quota$`),
      async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        return route.fulfill({
          response: res,
          json: {
            ...body,
            can_modify: true,
            override: {
              stack_instance_id: seed.instanceId,
              cpu_request: '500m',
              cpu_limit: '1',
              memory_request: '256Mi',
              memory_limit: '512Mi',
              storage_limit: '1Gi',
              pod_limit: 10,
            } satisfies InstanceQuotaOverride,
          },
        });
      },
    )),
    open: clickButton('Remove override'),
    hover: (d) => d.getByRole('button', { name: 'Remove' }),
  },
  {
    name: 'instance: custom action',
    setup: () => instancePage('running'),
    open: (page) => openActions(page, /^E2E echo/),
  },
  {
    name: 'instance: job log',
    setup: () => instancePage('running', {}, async (p) => {
      await p.route(new RegExp(`/api/v1/stack-instances/${seed.instanceId}/action-runs(\\?.*)?$`), (route) => route.fulfill({
        json: {
          instance_id: seed.instanceId,
          can_view_logs: true,
          data: [{
            id: 'a11y-run', instance_id: seed.instanceId, action: 'e2e-job', action_label: 'E2E job', user_id: 'u',
            started_by: 'admin', started_at: '2026-10-19T10:00:00Z', finished_at: '2026-10-19T10:00:05Z',
            parameters: {}, status_code: 200, job_id: 'a11y-job', job_status: 'succeeded', has_job_log: true,
          }],
        } satisfies ActionRunPage,
      }));
      await p.route(/\/api\/v1\/stack-instances\/[^/]+\/actions\/[^/]+\/jobs\/[^/]+\/log/, (route) => route.fulfill({
        json: {
          action: 'e2e-job',
          instance_id: seed.instanceId,
          job_id: 'a11y-job',
          status: 'succeeded',
          log: 'Forced log line\n',
          offset: 0,
          next_offset: 16,
          done: true,
          truncated: false,
        } satisfies ActionJobLog,
      }));
    }),
    open: (page) => page.getByRole('button', { name: /^Show log of E2E job/ }).click(),
    // The real log text, not the "Waiting for log output" placeholder of the same box.
    checked: (d) => d.getByTestId('job-log').filter({ hasText: 'Forced log line' }),
  },
  // Definitions
  {
    name: 'definition: template link',
    setup: () => ({
      path: `/stack-definitions/${seed.definitionId}/edit`,
      heading: 'Edit definition',
      // A real link needs a published template with charts; the dialog only needs the current link.
      before: (p) => p.route(new RegExp(`/api/v1/stack-definitions/${seed.definitionId}(\\?.*)?$`), async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const res = await route.fetch();
        return route.fulfill({ response: res, json: { ...(await res.json()), ...linkedToTemplate() } });
      }),
    }),
    open: fromMore('Change link'),
    checked: (d) => d.getByRole('button', { name: 'Remove link' }),
    hover: (d) => d.getByRole('button', { name: 'Remove link' }),
  },
  {
    name: 'definition: template upgrade',
    setup: () => ({
      path: `/stack-definitions/${seed.definitionId}/edit`,
      heading: 'Edit definition',
      before: async (p) => {
        await p.route(new RegExp(`/api/v1/stack-definitions/${seed.definitionId}(\\?.*)?$`), async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const res = await route.fetch();
          return route.fulfill({ response: res, json: { ...(await res.json()), ...linkedToTemplate() } });
        });
        await p.route(new RegExp(`/api/v1/stack-definitions/${seed.definitionId}/check-upgrade$`), (route) => route.fulfill({
          json: {
            upgrade_available: true,
            current_version: '1.0.0',
            latest_version: '2.0.0',
            changes: { charts_added: ['added'], charts_removed: ['removed'], charts_modified: ['web'], charts_unchanged: [] },
            chart_diffs: [changedChart],
          } satisfies UpgradeCheckResponse,
        }));
      },
    }),
    open: clickButton('Review upgrade'),
    checked: diffLineNumber,
    phoneChecked: (d) => d.locator('h2').first(),
  },
  {
    name: 'definitions: template upgrade, from the list',
    setup: () => adminPage('/stack-definitions', 'Stack Definitions', {
      before: async (p) => {
        // The upgrade button shows only for a definition that has a template link.
        await p.route(/\/api\/v1\/stack-definitions(\?.*)?$/, async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const res = await route.fetch();
          const body = await res.json() as { data: StackDefinition[] };
          return route.fulfill({ response: res, json: { ...body, data: body.data.map((d) => ({ ...d, ...linkedToTemplate() })) } });
        });
        await p.route(/\/api\/v1\/stack-definitions\/[^/]+\/check-upgrade$/, (route) => route.fulfill({
          json: {
            upgrade_available: true,
            current_version: '1.0.0',
            latest_version: '2.0.0',
            changes: { charts_added: ['added'], charts_removed: ['removed'], charts_modified: ['web'], charts_unchanged: [] },
            chart_diffs: [changedChart],
          } satisfies UpgradeCheckResponse,
        }));
      },
    }),
    open: (page) => page.getByRole('button', { name: /^Check upgrades for / }).first().click(),
    checked: diffLineNumber,
    phoneChecked: (d) => d.locator('h2').first(),
  },
  {
    name: 'definitions: import',
    setup: () => adminPage('/stack-definitions', 'Stack Definitions'),
    open: clickButton(/^Import/),
  },
  // Templates
  { name: 'template: publish', setup: publishedPreview, open: fromMore('Publish') },
  {
    name: 'template: publish, from the builder',
    setup: () => ({ path: `/templates/${seed.templateId}/edit`, heading: 'Edit template' }),
    // The save bar shows from the first edit.
    open: async (page) => {
      await page.getByLabel('Description').fill(`Changed ${Date.now()}`);
      await clickButton('Save and publish')(page);
    },
  },
  { name: 'template: clone', setup: publishedPreview, open: fromMore('Clone as template') },
  { name: 'template: unpublish', setup: publishedPreview, open: fromMore('Unpublish') },
  {
    name: 'template: changes since the release',
    setup: () => ({
      ...publishedPreview(),
      before: (p) => mockTemplateVersions(p, { has_unpublished_changes: true, published_version: '1.0.0' }),
    }),
    open: clickButton('Show changes'),
    checked: diffLineNumber,
  },
  {
    name: 'template: version comparison',
    setup: () => ({ ...publishedPreview(), before: (p) => mockTemplateVersions(p) }),
    open: async (page) => {
      await page.getByRole('tab', { name: /^Versions/ }).click();
      await page.getByRole('checkbox', { name: /version 1\.0\.0/ }).check();
      await page.getByRole('checkbox', { name: /version 2\.0\.0/ }).check();
      await page.getByRole('button', { name: 'Compare Selected Versions' }).click();
    },
    checked: diffLineNumber,
  },
  {
    name: 'gallery: quick deploy',
    setup: () => adminPage('/templates', 'Templates'),
    open: async (page) => {
      await page.locator('.MuiCard-root').filter({ hasText: seed.publishedTemplateName }).getByRole('button', { name: 'Quick Deploy' }).click();
    },
  },
  {
    name: 'gallery: bulk delete',
    setup: () => adminPage('/templates', 'Templates'),
    open: async (page) => {
      await page.getByRole('tab', { name: 'My Templates' }).click();
      await page.getByRole('checkbox', { name: `Select ${seed.templateName}` }).check();
      await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: /^Delete/ }).click();
    },
  },
  {
    name: 'gallery: bulk result',
    setup: () => adminPage('/templates', 'Templates', {
      before: (p) => p.route(/\/api\/v1\/templates\/bulk\/delete$/, (route) => route.fulfill({
        json: { total: 2, succeeded: 1, failed: 1, results: [
          { template_id: seed.templateId, template_name: 'Worked', status: 'success' },
          { template_id: 'other', template_name: 'Refused', status: 'error', error: 'Forced error' },
        ] } satisfies BulkTemplateResponse,
      })),
    }),
    open: async (page, dialog) => {
      await page.getByRole('tab', { name: 'My Templates' }).click();
      await page.getByRole('checkbox', { name: `Select ${seed.templateName}` }).check();
      await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: /^Delete/ }).click();
      await dialog.getByRole('button', { name: /^(Confirm|Delete)/ }).click();
      await expect(dialog.getByText('Forced error')).toBeVisible();
    },
    checked: (d) => d.getByText('Forced error'),
  },
  // Dashboard
  {
    name: 'dashboard: bulk confirm',
    setup: () => adminPage('/', 'Stacks', { allowed5xx: [/^GET \/api\/v1\/stack-instances\/[^/]+\/status$/] }),
    open: async (page) => {
      await page.getByRole('checkbox', { name: 'Select all stacks' }).check();
      await page.getByRole('toolbar', { name: 'Bulk actions' }).getByRole('button', { name: 'Stop', exact: true }).click();
    },
  },
  {
    name: 'dashboard: bulk delete',
    setup: () => adminPage('/', 'Stacks', { allowed5xx: [/^GET \/api\/v1\/stack-instances\/[^/]+\/status$/] }),
    open: async (page, dialog) => {
      await page.getByRole('checkbox', { name: 'Select all stacks' }).check();
      await page.getByRole('toolbar', { name: 'Bulk actions' }).getByRole('button', { name: 'Delete', exact: true }).click();
      await dialog.getByLabel('Type "delete" to confirm').fill('delete');
    },
  },
  {
    name: 'dashboard: bulk result',
    setup: () => adminPage('/', 'Stacks', {
      allowed5xx: [/^GET \/api\/v1\/stack-instances\/[^/]+\/status$/],
      before: (p) => p.route(/\/api\/v1\/stack-instances\/bulk\/stop$/, (route) => route.fulfill({
        json: { total: 2, succeeded: 1, failed: 1, results: [
          { instance_id: seed.instanceId, instance_name: 'Worked', status: 'success' },
          { instance_id: 'other', instance_name: 'Refused', status: 'error', error: 'Forced error' },
        ] } satisfies BulkOperationResponse,
      })),
    }),
    open: async (page, dialog) => {
      await page.getByRole('checkbox', { name: 'Select all stacks' }).check();
      await page.getByRole('toolbar', { name: 'Bulk actions' }).getByRole('button', { name: 'Stop', exact: true }).click();
      await dialog.getByRole('button', { name: /Stop/ }).click();
      await expect(dialog.getByText('Forced error')).toBeVisible();
    },
    checked: (d) => d.getByText('Forced error'),
  },
  // Cleanup policies
  {
    name: 'policies: create',
    setup: () => adminPage('/admin/cleanup-policies', 'Cleanup policies'),
    open: clickButton(/^(Add|Create|New)/),
  },
  {
    name: 'policies: edit',
    setup: () => adminPage('/admin/cleanup-policies', 'Cleanup policies'),
    open: (page) => page.getByRole('button', { name: `Edit ${admin.policyName}` }).click(),
  },
  {
    name: 'policies: delete',
    setup: () => adminPage('/admin/cleanup-policies', 'Cleanup policies'),
    open: (page) => page.getByRole('button', { name: `Delete ${admin.policyName}` }).click(),
  },
  {
    name: 'policies: run',
    setup: () => adminPage('/admin/cleanup-policies', 'Cleanup policies'),
    open: (page) => page.getByRole('button', { name: `Run ${admin.policyName}` }).click(),
  },
  {
    name: 'policies: run results',
    setup: () => adminPage('/admin/cleanup-policies', 'Cleanup policies'),
    open: async (page) => {
      await page.getByRole('button', { name: `Run ${admin.policyName}` }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Dry run', exact: true }).click();
      await expect(dialog.getByText('No stacks match this policy.').or(dialog.getByRole('region', { name: 'Run results' })))
        .toBeVisible({ timeout: 15_000 });
    },
  },
  // Shared values
  {
    name: 'shared values: edit',
    setup: () => adminPage('/admin/shared-values', 'Shared values'),
    open: (page) => page.getByRole('button', { name: `Edit ${admin.sharedName}` }).click(),
  },
  {
    name: 'shared values: add',
    setup: () => adminPage('/admin/shared-values', 'Shared values'),
    open: clickButton(/^Add/),
  },
  {
    name: 'shared values: delete',
    setup: () => adminPage('/admin/shared-values', 'Shared values'),
    open: (page) => page.getByRole('button', { name: `Delete ${admin.sharedName}` }).click(),
  },
  // Clusters
  {
    name: 'clusters: add',
    setup: () => adminPage('/admin/clusters', 'Clusters'),
    open: clickButton(/^Add/),
  },
  {
    name: 'clusters: edit',
    setup: () => adminPage('/admin/clusters', 'Clusters'),
    open: (page) => page.getByRole('button', { name: `Edit ${admin.clusterName}` }).click(),
  },
  {
    name: 'clusters: delete',
    setup: () => adminPage('/admin/clusters', 'Clusters'),
    open: async (page) => {
      await page.getByRole('button', { name: `Edit ${admin.clusterName}` }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Delete cluster' }).click();
      await expect(page.getByRole('dialog', { name: 'Delete cluster' })).toBeVisible();
    },
  },
  {
    name: 'clusters: resource quotas',
    setup: () => adminPage('/admin/clusters', 'Clusters'),
    open: (page) => page.getByRole('button', { name: `Quotas ${admin.clusterName}` }).click(),
  },
  // Notification channels
  {
    name: 'channels: create',
    setup: () => adminPage('/admin/notification-channels', 'Notification channels'),
    open: clickButton('New channel'),
  },
  {
    name: 'channels: edit',
    setup: () => adminPage('/admin/notification-channels', 'Notification channels'),
    open: (page) => page.getByRole('button', { name: `Edit ${admin.channelName}` }).click(),
  },
  {
    name: 'channels: delete',
    setup: () => adminPage('/admin/notification-channels', 'Notification channels'),
    open: (page) => page.getByRole('button', { name: `Delete ${admin.channelName}` }).click(),
  },
  {
    name: 'channels: subscriptions',
    setup: () => adminPage('/admin/notification-channels', 'Notification channels'),
    open: async (page) => {
      await page.getByRole('button', { name: `Show details ${admin.channelName}` }).click();
      await page.getByRole('button', { name: `Edit events ${admin.channelName}` }).click();
    },
  },
  // Teams
  {
    name: 'teams: create',
    setup: () => adminPage('/admin/teams', 'Teams'),
    open: clickButton('New team'),
  },
  {
    name: 'teams: edit',
    setup: () => adminPage('/admin/teams', 'Teams'),
    open: (page) => page.getByRole('button', { name: `Edit ${admin.teamName}` }).click(),
  },
  {
    name: 'teams: delete',
    setup: () => adminPage('/admin/teams', 'Teams'),
    open: (page) => page.getByRole('button', { name: `Delete ${admin.teamName}` }).click(),
  },
  {
    name: 'teams: members',
    setup: () => adminPage('/admin/teams', 'Teams'),
    open: (page) => page.getByRole('button', { name: `Manage members of ${admin.teamName}` }).click(),
  },
  // Users
  {
    name: 'users: add',
    setup: () => adminPage('/admin/users', 'Users'),
    open: clickButton('New local user'),
  },
  {
    name: 'users: disable',
    setup: () => adminPage('/admin/users', 'Users'),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `Disable ${admin.userName}` }).click();
    },
  },
  {
    name: 'users: delete',
    setup: () => adminPage('/admin/users', 'Users'),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `Delete ${admin.userName}` }).click();
    },
  },
  {
    name: 'users: reset password',
    setup: () => adminPage('/admin/users', 'Users'),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `Reset password ${admin.userName}` }).click();
    },
  },
  {
    name: 'users: edit role',
    setup: () => adminPage('/admin/users', 'Users'),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `Change role ${admin.userName}` }).click();
    },
  },
  {
    name: 'users: generate API key',
    setup: () => adminPage('/admin/users', 'Users'),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `API keys ${admin.userName}` }).click();
      await page.getByRole('button', { name: 'Generate API key' }).click();
    },
  },
  {
    name: 'users: API key generated',
    setup: () => adminPage('/admin/users', 'Users', { before: mockGeneratedKey }),
    open: async (page, dialog) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `API keys ${admin.userName}` }).click();
      await page.getByRole('button', { name: 'Generate API key' }).click();
      await dialog.getByRole('textbox', { name: /Name/ }).fill('a11y-key');
      await dialog.getByRole('button', { name: /^(Generate|Create)/ }).click();
      await expect(page.getByRole('heading', { name: 'API Key Generated' })).toBeVisible();
    },
    checked: (d) => d.getByText('sm_a11y_generated_key'),
  },
  {
    name: 'users: revoke API key',
    setup: () => adminPage('/admin/users', 'Users', { before: mockGeneratedKey }),
    open: async (page) => {
      await page.getByRole('textbox', { name: 'Search username or name' }).fill(admin.userName);
      await page.getByRole('button', { name: `API keys ${admin.userName}` }).click();
      await page.getByRole('button', { name: 'Revoke a11y-key' }).click();
    },
    checked: (d) => d.getByText('a11y-key'),
  },
  // Orphaned namespaces
  {
    name: 'orphaned namespaces: delete',
    setup: () => adminPage('/admin/orphaned-namespaces', 'Orphaned namespaces', {
      before: (p) => p.route(/\/api\/v1\/admin\/orphaned-namespaces(\?.*)?$/, (route) => route.fulfill({
        json: [{ name: 'stack-a11y', created_at: '2026-10-19T09:00:00Z', phase: 'Active', helm_releases: ['web'], managed: true, resource_counts: null }] satisfies OrphanedNamespace[],
      })),
    }),
    open: (page) => page.getByRole('button', { name: 'Delete stack-a11y' }).click(),
    checked: (d) => d.getByText('stack-a11y', { exact: true }),
    hover: (d) => d.getByRole('button', { name: 'Cancel' }),
  },
  // Profile
  {
    name: 'profile: generate API key',
    setup: () => adminPage('/profile', 'My Profile'),
    open: clickButton(/^Generate/),
  },
  {
    name: 'profile: API key generated',
    setup: () => adminPage('/profile', 'My Profile', { before: mockGeneratedKey }),
    open: async (page, dialog) => {
      await page.getByRole('button', { name: /^Generate/ }).first().click();
      await dialog.getByRole('textbox', { name: /Name/ }).fill('a11y-key');
      await dialog.getByRole('button', { name: /^(Generate|Create)/ }).click();
      await expect(page.getByRole('heading', { name: 'API Key Generated' })).toBeVisible();
    },
    checked: (d) => d.getByText('sm_a11y_generated_key'),
  },
  {
    name: 'profile: revoke API key',
    setup: () => adminPage('/profile', 'My Profile', { before: mockGeneratedKey }),
    open: (page) => page.getByRole('button', { name: /^Revoke/ }).first().click(),
    checked: (d) => d.getByText('a11y-key'),
  },
  {
    name: 'audit log: filters',
    setup: () => ({ path: '/audit-log', heading: 'Audit log' }),
    open: clickButton('Filters'),
    hover: (d) => d.getByRole('button', { name: 'Done' }),
  },
];

/**
 * Open a page, open one dialog of DIALOGS, and run axe on it. The phone spec runs
 * the same list (#760), so a dialog cannot be added for the desktop only.
 */
export async function checkDialog(page: Page, mode: Mode, state: DialogState, phone = false): Promise<void> {
  const { setup, open, hover } = state;
  const checked = phone ? state.phoneChecked ?? state.checked : state.checked;
  await checkPage(page, mode, {
    ...setup(),
    phone: phone && setup().sidebar !== false,
    ready: async (p, runAxe) => {
      const dialog = p.getByRole('dialog');
      await open(p, dialog);
      await expect(dialog, 'the dialog did not open').toBeVisible();
      await expect(dialog.locator('[role=progressbar]:not([aria-valuenow])'), 'the dialog is still loading').toHaveCount(0, { timeout: 15_000 });
      const measured = checked ? checked(dialog) : dialog.locator('h2').first();
      await expect(measured, 'the element to measure is not visible').toBeVisible();
      await runAxe({ selector: '[role=dialog]', checked: measured });
      // A touch screen has no hover: MUI drops its hover styles there.
      if (hover && !phone) await hoverAndCheck(p, hover(dialog), '[role=dialog]', runAxe);
    },
  });
}
