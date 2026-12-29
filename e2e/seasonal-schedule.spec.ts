import { test, expect, type Page } from '@playwright/test';
import { getSupabaseAdmin, findAuthUserId, seasonUnderReview } from './helpers';
import { seasonForEdit } from '../src/utils/watering/seasonalInterval';
import type { Season } from '../src/utils/season';

/**
 * Seasonal schedules come from the species: a Snake Plant is watered every 21 days while it
 * grows and every 42 in winter.
 *
 * The app works from today's date, so each test starts its plant on the schedule from the other
 * half of the year and expects the right one for whenever the suite runs.
 */

test.use({ storageState: 'e2e/.auth/user.json' });
// The review belongs to the account, not to a plant
test.describe.configure({ mode: 'serial' });

const NICKNAME = 'Seasonal Sam';
const ADDED_NICKNAME = 'Seasonal Sue';
const SNAKE_PLANT: Record<Season, number> = { spring: 21, summer: 21, fall: 30, winter: 42 };

const season = seasonUnderReview();
const expectedDays = SNAKE_PLANT[season];
const previous: { season: Season; days: number } =
  expectedDays === 21 ? { season: 'winter', days: 42 } : { season: 'summer', days: 21 };

let userId: string;
let plantId: string;

function admin() {
  const client = getSupabaseAdmin();
  if (!client) throw new Error('seasonal-schedule.spec needs VITE_SUPABASE_SERVICE_ROLE_KEY in .env.test');
  return client;
}

async function scheduleOf(id: string) {
  const { data, error } = await admin()
    .from('user_plants')
    .select('suggested_watering_days, growing_season_days, schedule_season')
    .eq('id', id)
    .single();
  if (error) throw error;
  return data;
}

async function openReview(page: Page) {
  await page.goto('/');
  await page.getByTestId('calendar-seasonal-banner').getByRole('button', { name: 'Review schedules' }).click();
  const card = page.getByTestId(`seasonal-suggestion-${plantId}`);
  await expect(card).toBeVisible();
  return card;
}

test.beforeAll(async () => {
  const email = process.env.TEST_USER_EMAIL;
  if (!email) throw new Error('TEST_USER_EMAIL must be set in .env.test');
  const id = await findAuthUserId(admin(), email);
  if (!id) throw new Error(`No e2e account for ${email}; run the seed project first`);
  userId = id;
});

test.beforeEach(async () => {
  const db = admin();
  await db.from('user_plants').delete().eq('user_id', userId).in('nickname', [NICKNAME, ADDED_NICKNAME]);

  const { data: plant, error } = await db
    .from('user_plants')
    .insert({
      user_id: userId,
      nickname: NICKNAME,
      plant_type: 'Snake Plant',
      room: 'office',
      suggested_watering_days: previous.days,
      growing_season_days: 21,
      schedule_season: previous.season,
    })
    .select('id')
    .single();
  if (error) throw error;
  plantId = plant.id;

  const { error: wateringError } = await db.from('watering_records').insert({
    plant_id: plantId,
    watered_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    record_type: 'watering',
    performed_by: userId,
  });
  if (wateringError) throw wateringError;
});

test.afterAll(async () => {
  await admin().from('user_plants').delete().eq('user_id', userId).in('nickname', [NICKNAME, ADDED_NICKNAME]);
});

test("the seasonal review applies the species' interval and keeps its anchor", async ({ page }) => {
  const card = await openReview(page);
  await expect(card.getByText(`${previous.days} days`, { exact: true })).toBeVisible();
  await expect(card.getByText(`${expectedDays} days`, { exact: true })).toBeVisible();

  await card.getByRole('button', { name: 'Apply Suggestion' }).click();
  await expect.poll(() => scheduleOf(plantId)).toEqual({
    suggested_watering_days: expectedDays,
    growing_season_days: 21,
    schedule_season: season,
  });

  // Nothing more to change this season, even after a reload
  await expect(card).toHaveCount(0);
  await page.goto(`/my-plants/${plantId}`);
  await expect(page.getByText(new RegExp(`^Every ${expectedDays} days`))).toBeVisible({ timeout: 15000 });
  const reloaded = page.waitForResponse((res) => res.url().includes('/plant_seasonal_schedules') && res.ok());
  await page.goto('/');
  await reloaded;
  const banner = page.getByTestId('calendar-seasonal-banner');
  if (await banner.isVisible()) {
    await banner.getByRole('button', { name: 'Review schedules' }).click();
    await expect(page.getByTestId('seasonal-summary-stats')).toBeVisible();
  }
  await expect(page.getByTestId(`seasonal-suggestion-${plantId}`)).toHaveCount(0);
});

test('customizing the suggestion saves the chosen number', async ({ page }) => {
  const card = await openReview(page);
  await card.getByRole('button', { name: 'Customize' }).click();
  await card.getByRole('button', { name: 'More days' }).click();
  await card.getByRole('button', { name: `Apply ${expectedDays + 1} days` }).click();

  await expect
    .poll(() => scheduleOf(plantId))
    .toMatchObject({ suggested_watering_days: expectedDays + 1, schedule_season: season });
});

test("adding a plant starts it on the current season's interval", async ({ page }) => {
  // A plant being added is never moved to the coming season early
  const now = seasonForEdit(null, new Date(), 'northern');
  const days = SNAKE_PLANT[now];

  await page.goto('/my-plants');
  await page.getByTestId('add-plant-button').click();
  const dialog = page.getByTestId('add-plant-dialog');
  await dialog.getByTestId('plant-nickname-input').fill(ADDED_NICKNAME);
  await dialog.getByTestId('plant-type-trigger').click();
  await page.getByRole('option', { name: 'Snake Plant' }).click();
  await expect(dialog.getByTestId('watering-schedule-trigger')).toContainText(`${days} days`);

  await dialog.getByTestId('add-plant-submit-button').click();
  await expect(dialog).toBeHidden({ timeout: 10000 });

  const { data } = await admin()
    .from('user_plants')
    .select('suggested_watering_days, growing_season_days, schedule_season')
    .eq('user_id', userId)
    .eq('nickname', ADDED_NICKNAME)
    .single();
  expect(data).toEqual({ suggested_watering_days: days, growing_season_days: 21, schedule_season: now });
});

test('an app version that only knows the interval clears the anchor instead of leaving it wrong', async () => {
  await admin().from('user_plants').update({ suggested_watering_days: 25 }).eq('id', plantId);
  expect(await scheduleOf(plantId)).toEqual({
    suggested_watering_days: 25,
    growing_season_days: null,
    schedule_season: null,
  });
});
