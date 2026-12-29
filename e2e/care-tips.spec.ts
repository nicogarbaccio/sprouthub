import { test, expect, type Page } from '@playwright/test';
import { getSupabaseAdmin, findAuthUserId, seasonUnderReview } from './helpers';

/**
 * Care tips after accepting a schedule change.
 *
 * Accepting a tip used to produce another one straight away (7 → 10 → 14 days), because the
 * history that justified the first change was re-measured against the new schedule. This gives
 * a plant that history, accepts the tip in the UI, and checks nothing else is suggested: not on
 * the card, not on the details page, and not in the tips that pop up after watering.
 *
 * The plant is created here rather than in the shared seed so other specs don't see a tip badge.
 */

test.use({ storageState: 'e2e/.auth/user.json' });
// One plant, changed by the first test and checked by the rest
test.describe.configure({ mode: 'serial' });

const NICKNAME = 'Rubber Ruby';
/** A second plant, reseeded with a pending tip before each "updates without a reload" test */
const LIVE_NICKNAME = 'Rubber Rita';

/**
 * A ficus watered weekly through the autumn, then held off four times before a late watering
 * where it looked healthy. Times are relative to REFERENCE and shifted to now when seeded.
 */
const REFERENCE = Date.parse('2026-12-07T01:00:00Z');
const HISTORY: { at: string; type: 'watering' | 'postponement'; notes?: string }[] = [
  { at: '2026-12-05T14:32:15Z', type: 'watering', notes: 'LATE_HEALTHY: looked fine' },
  { at: '2026-12-01T14:00:00Z', type: 'postponement' },
  { at: '2026-11-26T14:00:00Z', type: 'postponement' },
  { at: '2026-11-25T14:00:00Z', type: 'postponement' },
  { at: '2026-11-24T14:00:00Z', type: 'postponement' },
  { at: '2026-11-17T13:41:09Z', type: 'watering' },
  { at: '2026-11-10T14:45:43Z', type: 'watering' },
  { at: '2026-11-03T12:48:22Z', type: 'watering' },
  { at: '2026-10-27T20:30:26Z', type: 'watering' },
  { at: '2026-10-21T15:12:02Z', type: 'watering' },
  { at: '2026-10-15T20:31:04Z', type: 'watering' },
  { at: '2026-10-09T01:08:34Z', type: 'watering' },
];

let plantId: string;

function admin() {
  const client = getSupabaseAdmin();
  if (!client) throw new Error('care-tips.spec needs VITE_SUPABASE_SERVICE_ROLE_KEY in .env.test');
  return client;
}

function card(page: Page, nickname = NICKNAME) {
  return page.getByTestId('plant-card').filter({
    has: page.getByRole('heading', { name: nickname, exact: true, level: 3 }),
  });
}

/** The lightbulb tip badge on the plant's card */
function tipBadge(page: Page, nickname = NICKNAME) {
  return card(page, nickname).locator('button', { hasText: /\btips?\b/i });
}

/** Resolves once the tips analysis for this plant has loaded its history */
function analysisLoaded(page: Page, id = plantId) {
  return page.waitForResponse(
    (res) =>
      res.url().includes('/rpc/recent_watering_records') &&
      (res.request().postData() ?? '').includes(id) &&
      res.ok()
  );
}

let userId: string;

/**
 * (Re)creates a plant named `nickname` on a 7-day schedule with HISTORY, which earns it one
 * pending tip: extend to 11 days. Returns its id.
 */
async function seedPlant(nickname: string): Promise<string> {
  const db = admin();
  // Left over from an earlier test or an interrupted run
  await db.from('user_plants').delete().eq('user_id', userId).eq('nickname', nickname);

  const { data: plant, error } = await db
    .from('user_plants')
    .insert({
      user_id: userId,
      nickname,
      plant_type: 'Ficus Elastica Tineke',
      room: 'office',
      suggested_watering_days: 7,
      // Already on this season's schedule, so the seasonal review leaves it to the care tips
      growing_season_days: 7,
      schedule_season: seasonUnderReview(),
    })
    .select('id')
    .single();
  if (error) throw error;

  const shift = Date.now() - REFERENCE;
  const { error: recordsError } = await db.from('watering_records').insert(
    HISTORY.map((r) => ({
      plant_id: plant.id,
      watered_at: new Date(Date.parse(r.at) + shift).toISOString(),
      // Analysis places a postponement in its cycle by when it was made, so a seeded row
      // must not look like it was made today, after every watering
      created_at: new Date(Date.parse(r.at) + shift).toISOString(),
      record_type: r.type,
      notes: r.type === 'postponement' ? "POSTPONEMENT: Watering postponed - plant didn't need water yet" : r.notes ?? null,
      performed_by: userId,
    }))
  );
  if (recordsError) throw recordsError;
  return plant.id;
}

async function scheduleOf(id: string) {
  const { data } = await admin().from('user_plants').select('suggested_watering_days').eq('id', id).single();
  return data?.suggested_watering_days;
}

test.beforeAll(async () => {
  const email = process.env.TEST_USER_EMAIL;
  if (!email) throw new Error('TEST_USER_EMAIL must be set in .env.test');
  const id = await findAuthUserId(admin(), email);
  if (!id) throw new Error(`No e2e account for ${email}; run the seed project first`);
  userId = id;
  plantId = await seedPlant(NICKNAME);
});

test.afterAll(async () => {
  await admin().from('user_plants').delete().eq('user_id', userId).in('nickname', [NICKNAME, LIVE_NICKNAME]);
});

test('accepting a schedule tip applies it once and records the change', async ({ page }) => {
  const loaded = analysisLoaded(page);
  await page.goto('/my-plants');
  await loaded;

  await expect(tipBadge(page)).toBeVisible({ timeout: 15000 });
  await tipBadge(page).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Schedule Extension Suggested')).toBeVisible();
  await expect(sheet.getByText('7d', { exact: true })).toBeVisible();
  await expect(sheet.getByText('11d', { exact: true })).toBeVisible();
  // One change on offer, not a second differently-computed one
  await expect(sheet.getByRole('button', { name: 'Apply Change' })).toHaveCount(1);

  await sheet.getByRole('button', { name: 'Apply Change' }).click();
  await expect(sheet).toBeHidden();

  // The badge goes as soon as the change is applied, without reloading the page
  await expect(tipBadge(page)).toHaveCount(0);

  // The trigger records when and from what the schedule changed
  await expect
    .poll(async () => {
      const { data } = await admin()
        .from('user_plants')
        .select('suggested_watering_days, previous_watering_days, schedule_changed_at')
        .eq('id', plantId)
        .single();
      return data;
    })
    .toMatchObject({ suggested_watering_days: 11, previous_watering_days: 7, schedule_changed_at: expect.any(String) });
});

test('no further schedule tip appears on the card after the change', async ({ page }) => {
  const loaded = analysisLoaded(page);
  await page.goto('/my-plants');
  await expect(card(page)).toBeVisible({ timeout: 15000 });
  await loaded;

  // Give the card time to render whatever the analysis produced, then check repeatedly
  await expect(async () => {
    await expect(tipBadge(page)).toHaveCount(0);
  }).toPass({ timeout: 3000, intervals: [500, 1000, 1500] });
});

test('the details page waits for waterings on the new schedule', async ({ page }) => {
  const loaded = analysisLoaded(page);
  await page.goto(`/my-plants/${plantId}`);
  await loaded;

  await expect(page.getByText(/^Every 11 days/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Learning your rhythm')).toBeVisible();
  await expect(page.locator('button', { hasText: /\btips?\b/i })).toHaveCount(0);
});

test('watering on the new schedule does not pop up another schedule tip', async ({ page }) => {
  await page.goto('/my-plants');
  await expect(card(page)).toBeVisible({ timeout: 15000 });

  await card(page).getByRole('button', { name: 'Plant actions menu' }).click();
  await page.getByRole('menuitem', { name: 'Water Now' }).click();
  await expect(page.getByTestId('water-confirmation-dialog')).toBeVisible();

  // The post-watering analysis runs 2s after confirming and loads the plant's history again
  const reanalyzed = analysisLoaded(page);
  await page.getByTestId('water-confirm-button').click();
  await expect(page.getByTestId('water-confirmation-dialog')).toBeHidden();
  await reanalyzed;

  await expect(async () => {
    await expect(page.getByText('Schedule Extension Suggested')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Apply Change' })).toHaveCount(0);
  }).toPass({ timeout: 3000, intervals: [500, 1000, 1500] });

  const { data } = await admin().from('user_plants').select('suggested_watering_days').eq('id', plantId).single();
  expect(data?.suggested_watering_days).toBe(11);
});

test.describe('tips update without a reload', () => {
  let liveId: string;

  test.beforeEach(async () => {
    liveId = await seedPlant(LIVE_NICKNAME);
  });

  test('dismissing the tip on the card removes its badge', async ({ page }) => {
    const loaded = analysisLoaded(page, liveId);
    await page.goto('/my-plants');
    await loaded;
    await expect(tipBadge(page, LIVE_NICKNAME)).toBeVisible({ timeout: 15000 });

    await tipBadge(page, LIVE_NICKNAME).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Not Now' }).click();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    await expect(tipBadge(page, LIVE_NICKNAME)).toHaveCount(0);
    expect(await scheduleOf(liveId)).toBe(7);
  });

  test('applying the tip on the details page removes its tips button and shows the new schedule', async ({ page }) => {
    const loaded = analysisLoaded(page, liveId);
    await page.goto(`/my-plants/${liveId}`);
    await loaded;

    const tipsButton = page.locator('button', { hasText: /\btips?\b/i });
    await expect(tipsButton).toBeVisible({ timeout: 15000 });
    await tipsButton.click();

    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Apply Change' }).click();
    await expect(sheet).toBeHidden();

    await expect(page.getByText(/^Every 11 days/)).toBeVisible();
    await expect(tipsButton).toHaveCount(0);
    expect(await scheduleOf(liveId)).toBe(11);
  });

  test('applying the tip from the dashboard removes it from the suggestions', async ({ page }) => {
    const loaded = analysisLoaded(page, liveId);
    await page.goto('/');
    await loaded;

    await page.getByTestId('review-suggestions-button').click();
    const sheet = page.getByRole('dialog');
    const dismissThisPlant = sheet.getByRole('button', { name: `Dismiss suggestions for ${LIVE_NICKNAME}` });
    await expect(dismissThisPlant).toBeVisible();

    // Each plant is its own section, headed by its name
    const entry = sheet.locator('section').filter({ has: page.getByRole('heading', { name: LIVE_NICKNAME, exact: true }) });
    await entry.getByRole('button', { name: 'Apply Change' }).click();

    await expect.poll(() => scheduleOf(liveId)).toBe(11);
    await expect(dismissThisPlant).toHaveCount(0);
  });

  test('the dashboard holds the tip back while the plant is in the seasonal review', async ({ page }) => {
    // On another season's schedule, so today's review has a different number for it
    const otherSeason = ['spring', 'summer'].includes(seasonUnderReview())
      ? { suggested_watering_days: 7, growing_season_days: 4, schedule_season: 'winter' }
      : { suggested_watering_days: 7, growing_season_days: 7, schedule_season: 'summer' };
    await admin().from('user_plants').update(otherSeason).eq('id', liveId);

    const loaded = analysisLoaded(page, liveId);
    await page.goto('/');
    await loaded;

    await page.getByTestId('calendar-seasonal-banner').getByRole('button', { name: 'Review schedules' }).click();
    await expect(page.getByTestId(`seasonal-suggestion-${liveId}`)).toBeVisible();
    await page.getByTestId('close-seasonal-review-button').click();

    const review = page.getByTestId('review-suggestions-button');
    if (await review.isVisible()) {
      await review.click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
    await expect(page.getByRole('button', { name: `Dismiss suggestions for ${LIVE_NICKNAME}` })).toHaveCount(0);
  });

  test('applying the tip on the card re-analyzes it against the new schedule', async ({ page }) => {
    const loaded = analysisLoaded(page, liveId);
    await page.goto('/my-plants');
    await loaded;
    await expect(tipBadge(page, LIVE_NICKNAME)).toBeVisible({ timeout: 15000 });

    // The badge must go because the card re-analyzed the plant on its new schedule, not
    // because something merely hid it
    const reanalyzed = analysisLoaded(page, liveId);
    await tipBadge(page, LIVE_NICKNAME).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply Change' }).click();
    await reanalyzed;

    await expect(tipBadge(page, LIVE_NICKNAME)).toHaveCount(0);
    expect(await scheduleOf(liveId)).toBe(11);
  });
});
