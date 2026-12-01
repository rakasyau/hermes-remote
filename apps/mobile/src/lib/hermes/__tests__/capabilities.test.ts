import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCronSubmitParams,
  inspectInstalledOrHubSkill,
  installHubSkill,
  loadPluginsList,
  parseSkillFrontmatter,
  reloadMcpServers,
  searchOrBrowseHubSkills,
  togglePluginState,
} from '../capabilities.ts';

test('inspectInstalledOrHubSkill reads installed skill via learning.detail without extra profile param', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const conn = {
    async request(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === 'learning.detail') {
        assert.deepEqual(params, { id: 'airtable' });
        return {
          ok: true,
          kind: 'skill',
          id: 'airtable',
          label: 'airtable',
          content: '---\nname: airtable\ndescription: Manage bases and tables\n---\n\n# Airtable\n\nUse the CLI cleanly.',
        };
      }
      throw new Error(`unexpected rpc ${method}`);
    },
  };

  const detail = await inspectInstalledOrHubSkill(
    conn,
    { name: 'airtable', category: 'productivity', description: '' },
    { hubMode: false, profile: 'work' },
  );
  assert.equal(calls.length, 1);
  assert.equal(detail.name, 'airtable');
  assert.equal(detail.description, 'Manage bases and tables');
  assert.match(detail.content, /# Airtable/);
  assert.doesNotMatch(detail.content, /^---\n/);
});

test('inspectInstalledOrHubSkill falls back to skills.manage inspect with query (never name)', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const conn = {
    async request(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === 'skills.manage') {
        assert.equal('name' in params, false);
        assert.equal(params.action, 'inspect');
        assert.equal(params.query, 'official/my-skill');
        assert.equal(params.profile, 'work');
        return {
          info: {
            name: 'my-skill',
            description: 'From hub',
            source: 'official',
            tags: ['dev', 'qa'],
            skill_md_preview: '# Preview\n\nLine 1',
          },
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };

  const detail = await inspectInstalledOrHubSkill(
    conn,
    { name: 'my-skill', identifier: 'official/my-skill', category: 'official', description: '' },
    { hubMode: true, profile: 'work' },
  );
  assert.equal(calls.length, 1);
  assert.equal(detail.name, 'my-skill');
  assert.match(detail.content, /Tags: dev, qa/);
  assert.match(detail.content, /# Preview/);
});

test('installHubSkill and searchOrBrowseHubSkills send query instead of name', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const conn = {
    async request(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      return { items: [{ name: 'foo', identifier: 'skills-sh/a/b/foo', source: 'skills-sh' }], results: [] };
    },
  };

  const browsed = await searchOrBrowseHubSkills(conn, '   ', 'p1');
  assert.equal(browsed.length, 1);
  assert.equal(browsed[0].identifier, 'skills-sh/a/b/foo');
  assert.deepEqual(calls[0].params, { action: 'browse', page: 1, page_size: 25, profile: 'p1' });

  await searchOrBrowseHubSkills(conn, 'react', 'p1');
  assert.deepEqual(calls[1].params, { action: 'search', query: 'react', profile: 'p1' });

  await installHubSkill(conn, browsed[0], 'p1');
  assert.equal('name' in calls[2].params, false);
  assert.deepEqual(calls[2].params, { action: 'install', query: 'skills-sh/a/b/foo', profile: 'p1' });
});

test('plugins, mcp reload, and cron.submit strictly follow gateway schemas', async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const conn = {
    async request(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === 'plugins.manage' && params.action === 'list') {
        return {
          plugins: [
            { name: 'hermes-remote', key: 'hermes-remote', version: '1.2.0', status: 'enabled', tools: ['remote_pair_status'] },
            { name: 'other', key: 'other', version: '0.1.0', status: 'not enabled', tools: [] },
          ],
        };
      }
      return { ok: true };
    },
  };

  const plugins = await loadPluginsList(conn, 'dev');
  assert.equal(plugins[0].enabled, true);
  assert.equal(plugins[0].tools, 1);
  assert.equal(plugins[1].enabled, false);

  await togglePluginState(conn, plugins[1], 'dev');
  assert.deepEqual(calls[1].params, {
    action: 'toggle',
    key: 'other',
    name: 'other',
    enable: true,
    profile: 'dev',
  });

  await reloadMcpServers(conn);
  assert.deepEqual(calls[2].params, { confirm: true });

  const cronParams = buildCronSubmitParams('job-abc', 'req-1');
  assert.deepEqual(cronParams, { job_id: 'job-abc', request_id: 'req-1', extra_prompt: null });

  const fm = parseSkillFrontmatter('---\nname: "x"\ndescription: \'desc\'\n---\n\nBody text');
  assert.equal(fm.title, 'x');
  assert.equal(fm.description, 'desc');
  assert.equal(fm.body, 'Body text');
});
