import { test, expect, type Page } from '@playwright/test';
import { getSupabaseAdmin, findAuthUserId } from './helpers';

/**
 * Postponing asks why, and only "soil's still moist" counts toward a longer schedule.
 *
 * One plant is pushed for being away: it's postponed with that reason and nothing is offered.
 * The other already had the soil checked once on its due day; checking again and finding it
 * still moist offers a longer schedule right in the dialog, which accepting applies.
 *
 * The plants are created here rather than in the shared seed so other specs don't see them.
 */

test.use({ storageState: 'e2e/.auth/user.json' });

const DAY = 24 * 60 * 60 * 1000;
const PREFIX = 'Postpone e2e';

let userId: string;
/** Plants this test created. Tests run in parallel workers, so each cleans up only its own. */
let created: string[] = [];

function admin() {
  const client = getSupabaseAdmin();
  if (!client) throw new Error('postpone.spec needs VITE_SUPABASE_SERVICE_ROLE_KEY in .env.test');
  return client;
}

const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** A unique name, so parallel runs of a test never touch each other's plant */
const uniqueNickname = (name: string) => `${PREFIX} ${name} ${Math.random().toString(36).slice(2, 6)}`;

/** A 7-day plant last watered `daysAgo` days ago, plus any extra records. Returns its id. */
async function seedPlant(
  nickname: string,
  daysAgo: number,
  extra: Record<string, unknown>[] = []
): Promise<string> {
  const db = admin();

  const { data: plant, error } = await db
    .from('user_plants')
    .insert({
      user_id: userId,
      nickname,
      plant_type: 'Ficus Elastica Tineke',
      room: 'office',
      suggested_watering_days: 7,
    })
    .select('id')
    .single();
  if (error) throw error;
  created.push(plant.id);

  const { error: recordsError } = await db.from('watering_records').insert([
    {
      plant_id: plant.id,
      watered_at: ago(daysAgo),
      created_at: ago(daysAgo),
      record_type: 'watering',
      performed_by: userId,
    },
    ...extra.map((r) => ({ plant_id: plant.id, performed_by: userId, ...r })),
  ]);
  if (recordsError) throw recordsError;
  return plant.id;
}

async function latestPostponement(plantId: string) {
  const { data } = await admin()
    .from('watering_records')
    .select('postpone_reason, watered_at')
    .eq('plant_id', plantId)
    .eq('record_type', 'postponement')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

async function openPostponeDialog(page: Page, plantId: string) {
  await page.goto(`/my-plants/${plantId}`);
  await page.getByTestId('plant-postpone-button').click();
  const dialog = page.getByTestId('postpone-confirmation-dialog');
  await expect(dialog.getByText('Why are you holding off?')).toBeVisible();
  return dialog;
}

test.beforeAll(async () => {
  const email = process.env.TEST_USER_EMAIL;
  if (!email) throw new Error('TEST_USER_EMAIL must be set in .env.test');
  const id = await findAuthUserId(admin(), email);
  if (!id) throw new Error(`No e2e account for ${email}; run the seed project first`);
  userId = id;
  // Left over from an interrupted run; old enough that no running test still owns it
  await admin()
    .from('user_plants')
    .delete()
    .eq('user_id', userId)
    .like('nickname', `${PREFIX} %`)
    .lt('created_at', new Date(Date.now() - 60 * 60 * 1000).toISOString());
});

test.afterEach(async () => {
  if (created.length) await admin().from('user_plants').delete().in('id', created);
  created = [];
});

test('postponing for being away records the reason and offers no schedule change', async ({ page }) => {
  // Due yesterday
  const plantId = await seedPlant(uniqueNickname('Pip'), 8);
  const dialog = await openPostponeDialog(page, plantId);

  await dialog.getByTestId('postpone-days-2').click();
  await dialog.getByTestId('postpone-reason-away').click();

  await expect(dialog).toBeHidden();
  await expect.poll(() => latestPostponement(plantId)).toMatchObject({ postpone_reason: 'away' });
  const landsOn = new Date((await latestPostponement(plantId))!.watered_at).getTime();
  expect(landsOn).toBeGreaterThan(Date.now() + 1 * DAY);
  expect(landsOn).toBeLessThan(Date.now() + 3 * DAY);
});

test('finding the soil still moist again offers a longer schedule, and accepting applies it', async ({ page }) => {
  // Watered 10 days ago, so due 3 days ago. The soil was checked then and was still moist
  // ("tomorrow"); checking now makes it fine 3 days past due, twice confirmed: 7 + 3 days.
  const nickname = uniqueNickname('Moss');
  const plantId = await seedPlant(nickname, 10, [
    {
      watered_at: ago(2),
      created_at: ago(3),
      record_type: 'postponement',
      postpone_reason: 'not_needed',
      notes: 'POSTPONEMENT: Soil was still moist',
    },
  ]);
  const dialog = await openPostponeDialog(page, plantId);

  await dialog.getByTestId('postpone-days-3').click();
  await dialog.getByTestId('postpone-reason-not_needed').click();

  await expect(dialog.getByTestId('schedule-offer-title')).toHaveText(`${nickname} is lasting longer`, {
    timeout: 15000,
  });
  await expect(dialog.getByTestId('schedule-offer-accept')).toHaveText('Water every 10 days');
  expect(await latestPostponement(plantId)).toMatchObject({ postpone_reason: 'not_needed' });

  await dialog.getByTestId('schedule-offer-accept').click();
  await expect(dialog).toBeHidden();

  await expect
    .poll(async () => {
      const { data } = await admin().from('user_plants').select('suggested_watering_days').eq('id', plantId).single();
      return data?.suggested_watering_days;
    })
    .toBe(10);
});
