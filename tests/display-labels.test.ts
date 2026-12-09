import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { humanizeCodes, labelForCode, labelForUnit } from '@/lib/display-labels';

describe('display labels (plain-language UI codes)', () => {
  it('maps enum codes to their configured labels', () => {
    assert.equal(labelForCode('LIMITED_OVERS'), 'Limited Overs');
    assert.equal(labelForCode('BOX_TURF'), 'Box / Turf');
    assert.equal(labelForCode('ELIGIBLE_WITH_LIMITATIONS'), 'Eligible (with limitations)');
    assert.equal(labelForCode('needs_attention'), 'At Risk');
    assert.equal(labelForCode('batting_strike_rate'), 'Batting strike rate');
    assert.equal(labelForCode('T20'), 'T20');
    assert.equal(labelForCode('some_new_metric'), 'Some new metric');
    assert.equal(labelForCode(null), '');
    assert.equal(labelForCode('  '), '');
  });

  it('maps units without losing ordinary unit strings', () => {
    assert.equal(labelForUnit('minutes_per_week'), 'min/week');
    assert.equal(labelForUnit('runs_per_100_balls'), 'runs per 100 balls');
    assert.equal(labelForUnit('hours'), 'hours');
    assert.equal(labelForUnit('km_per_hour'), 'km per hour');
    assert.equal(labelForUnit(undefined), '');
  });

  it('humanizes code tokens inside free text', () => {
    assert.equal(
      humanizeCodes('Target: 210 minutes_per_week (Monitor: batting_strike_rate)'),
      'Target: 210 min/week (Monitor: batting strike rate)'
    );
    assert.equal(humanizeCodes('Rating: 6 scale_1_10'), 'Rating: 6 (1–10 scale)');
    assert.equal(humanizeCodes('[TENNIS · BOX_TURF · LIMITED_OVERS]'), '[Tennis · Box / Turf · Limited Overs]');
    assert.equal(humanizeCodes('A TEST match at the GROUND today'), 'A TEST match at the GROUND today');
    assert.equal(humanizeCodes('status: in_progress'), 'status: in progress');
    assert.equal(humanizeCodes(''), '');
    assert.equal(humanizeCodes(null), null);
  });

  it('legacy /report route redirects to the performance weekly report', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/app/report/page.tsx'), 'utf8');
    assert.match(src, /redirect\('\/performance\?view=reports&range=7'\)/);
  });

  it('profile page is split into tabs and no longer embeds the goals workspace', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/app/profile/page.tsx'), 'utf8');
    assert.ok(!src.includes('GoalsWorkspace'));
    for (const tab of ['profile', 'intelligence', 'data', 'account']) {
      assert.ok(src.includes(`${tab}: '`), `missing tab ${tab}`);
    }
    assert.ok(src.includes("aria-current={tab === key ? 'page' : undefined}"));
  });
});
