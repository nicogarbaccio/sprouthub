import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from 'jsr:@supabase/supabase-js@2';
// Imported from the app source on purpose: due-ness must be decided by exactly one
// implementation, or a push notification can contradict what the UI shows. This module is
// dependency-free and safe to bundle into the function.
import { calculateWateringSchedule } from '../../../src/utils/watering/schedule.ts';
import { selectActivePostponement } from '../../../src/utils/watering/postponement.ts';
import { POSTPONEMENT_LIKE_PATTERN } from '../../../src/utils/watering/notesPrefixes.ts';

// Types for our database
interface UserPlant {
  id: string;
  user_id: string;
  nickname: string;
  plant_type: string;
  last_watered_at: string | null;
  suggested_watering_days: number;
  household_id: string | null;
  watering_paused_until: string | null;
}

interface Profile {
  id: string;
  first_name: string;
  push_notifications_enabled: boolean;
  push_notification_time: string;
  push_notification_timezone: string;
}

interface PushToken {
  id: string;
  user_id: string;
  token: string;
  device_type: 'ios' | 'android' | 'web';
  is_active: boolean;
}

// Check if it's the notification time in the user's timezone
function isNotificationTime(
  notificationTime: string, // Format: "07:00:00"
  timezone: string // Format: "America/New_York"
): boolean {
  try {
    const now = new Date();

    // Get current time in user's timezone
    const userTime = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(now);

    // Extract hour from notification time (e.g., "07:00:00" -> "07")
    const [targetHour] = notificationTime.split(':');

    // Extract current hour from formatted time (e.g., "07:30" -> "07")
    const [currentHour] = userTime.split(':');

    // Send notification if we're in the target hour
    return currentHour === targetHour;
  } catch (error) {
    console.error('Error checking notification time:', error);
    return false;
  }
}

// Send push notification via OneSignal (you can swap this for FCM or other services)
async function sendPushNotification(
  tokens: PushToken[],
  title: string,
  message: string,
  data?: Record<string, unknown>
) {
  const oneSignalAppId = Deno.env.get('ONESIGNAL_APP_ID');
  const oneSignalApiKey = Deno.env.get('ONESIGNAL_API_KEY');

  if (!oneSignalAppId || !oneSignalApiKey) {
    console.warn('OneSignal credentials not configured, skipping push notification');
    return { success: false, error: 'OneSignal not configured' };
  }

  try {
    // Collect all player IDs (works for iOS, Android, and Web)
    const playerIds = tokens.map(t => t.token);

    console.log('Sending notification to player IDs:', playerIds);

    const response = await fetch('https://onesignal.com/api/v1/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${oneSignalApiKey}`,
      },
      body: JSON.stringify({
        app_id: oneSignalAppId,
        include_player_ids: playerIds,
        headings: { en: title },
        contents: { en: message },
        data: data || {},
        ios_badgeType: 'Increase',
        ios_badgeCount: 1,
      }),
    });

    const result = await response.json();

    if (!response.ok) {
      console.error('OneSignal API error:', { status: response.status, result });
      return { success: false, error: JSON.stringify(result) };
    }

    return { success: true, result };
  } catch (error) {
    console.error('Error sending push notification:', error);
    return { success: false, error: String(error) };
  }
}

Deno.serve(async (req: Request) => {
  try {
    // Verify request is from Supabase Cron or authorized source
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Initialize Supabase client with service role
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    console.log('Starting plant notification job...');

    // Get all active users with push notifications enabled
    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('id, first_name, push_notifications_enabled, push_notification_time, push_notification_timezone')
      .eq('push_notifications_enabled', true);

    if (profilesError) {
      console.error('Error fetching profiles:', profilesError);
      throw profilesError;
    }

    console.log(`Found ${profiles?.length || 0} users with push notifications enabled`);

    let notificationsSent = 0;
    let notificationsFailed = 0;

    // Process each user
    for (const profile of profiles || []) {
      try {
        // Check if it's notification time for this user
        const shouldNotify = isNotificationTime(
          profile.push_notification_time,
          profile.push_notification_timezone
        );

        if (!shouldNotify) {
          console.log(`Skipping user ${profile.id} - not their notification time yet`);
          continue;
        }

        // Read user_plants directly, not plants_with_watering_info: that view filters on
        // auth.uid(), which is null for this service-role client, so it returns no rows.
        const { data: plantRows, error: plantsError } = await supabase
          .from('user_plants')
          .select('id, user_id, nickname, plant_type, suggested_watering_days, household_id, watering_paused_until')
          .eq('user_id', profile.id);

        if (plantsError) {
          console.error(`Error fetching plants for user ${profile.id}:`, plantsError);
          continue;
        }

        if (!plantRows || plantRows.length === 0) {
          console.log(`User ${profile.id} has no plants, skipping`);
          continue;
        }

        // Latest real watering per plant, matching the view's last_watered_at
        // (excludes postponements and future-dated records).
        const nowIso = new Date().toISOString();
        const lastWaterings = await Promise.all(
          plantRows.map(p =>
            supabase
              .from('watering_records')
              .select('watered_at')
              .eq('plant_id', p.id)
              .neq('record_type', 'postponement')
              .lte('watered_at', nowIso)
              .order('watered_at', { ascending: false })
              .limit(1)
          )
        );
        const wateringError = lastWaterings.find(r => r.error)?.error;
        if (wateringError) {
          console.error(`Error fetching watering history for user ${profile.id}:`, wateringError);
          continue;
        }

        const plants: UserPlant[] = plantRows.map((p, i) => ({
          ...p,
          last_watered_at: lastWaterings[i].data?.[0]?.watered_at ?? null,
        }));

        // Load postponements. Without these the job would push "overdue" reminders for
        // plants the user has explicitly deferred, contradicting the UI.
        const { data: postponementRows, error: postponementError } = await supabase
          .from('watering_records')
          .select('plant_id, watered_at, notes, created_at')
          .in('plant_id', plants.map(p => p.id))
          .like('notes', POSTPONEMENT_LIKE_PATTERN)
          .order('watered_at', { ascending: false });

        if (postponementError) {
          console.error(`Error fetching postponements for user ${profile.id}:`, postponementError);
          // Continue without postponement data rather than skipping the user entirely,
          // but log it — the result may be noisier than the UI.
        }

        const postponementsByPlant = new Map<string, { watered_at: string; notes: string | null; created_at: string | null }[]>();
        for (const row of postponementRows || []) {
          const list = postponementsByPlant.get(row.plant_id) || [];
          // created_at decides which watering cycle a postponement belongs to; see selectActivePostponement
          list.push({ watered_at: row.watered_at, notes: row.notes, created_at: row.created_at });
          postponementsByPlant.set(row.plant_id, list);
        }

        // Analyze plants for watering needs
        const overduePlants: UserPlant[] = [];
        const dueTodayPlants: UserPlant[] = [];

        for (const plant of plants) {
          const activePostponement = selectActivePostponement(
            postponementsByPlant.get(plant.id) || [],
            plant.last_watered_at
          );

          const schedule = calculateWateringSchedule(
            {
              latest_watering: plant.last_watered_at,
              suggested_watering_days: plant.suggested_watering_days,
              postponement_date: activePostponement?.watered_at ?? null,
              // Paused for a rest period: never due or overdue until the pause ends.
              watering_paused_until: plant.watering_paused_until,
            },
            // Resolve calendar days in the user's timezone. The edge runtime is UTC, so
            // without this every user west of UTC would be told their plant is due a day
            // early.
            { timeZone: profile.push_notification_timezone }
          );

          // A plant with no watering history has no derivable due date. The UI shows
          // "Unknown schedule" for these, so pushing "overdue" would be wrong.
          if (schedule.hasUnknownWateringDate || schedule.isPostponed || schedule.isResting) continue;

          if (schedule.isOverdue) {
            overduePlants.push(plant);
          } else if (schedule.daysUntilWatering === 0) {
            dueTodayPlants.push(plant);
          }
        }

        // Skip if no plants need attention
        if (overduePlants.length === 0 && dueTodayPlants.length === 0) {
          console.log(`User ${profile.id} has no plants needing water, skipping`);
          continue;
        }

        // Get user's active push tokens
        const { data: tokens, error: tokensError } = await supabase
          .from('push_notification_tokens')
          .select('id, user_id, token, device_type, is_active')
          .eq('user_id', profile.id)
          .eq('is_active', true);

        if (tokensError || !tokens || tokens.length === 0) {
          console.log(`User ${profile.id} has no active push tokens, skipping`);
          continue;
        }

        // Build notification message
        let title = '🌱 Plant Watering Reminder';
        let message = '';
        const plantIds: string[] = [];

        if (overduePlants.length > 0) {
          title = '🚨 Overdue Plant Watering';
          if (overduePlants.length === 1) {
            message = `${overduePlants[0].nickname} is overdue for watering!`;
          } else {
            message = `${overduePlants.length} plants are overdue for watering`;
          }
          plantIds.push(...overduePlants.map(p => p.id));
        } else if (dueTodayPlants.length > 0) {
          title = '💧 Plants Need Watering Today';
          if (dueTodayPlants.length === 1) {
            message = `${dueTodayPlants[0].nickname} needs watering today`;
          } else {
            message = `${dueTodayPlants.length} plants need watering today`;
          }
          plantIds.push(...dueTodayPlants.map(p => p.id));
        }

        // Send push notification
        const result = await sendPushNotification(
          tokens,
          title,
          message,
          {
            type: overduePlants.length > 0 ? 'overdue_watering' : 'due_today',
            plant_ids: plantIds,
            count: overduePlants.length + dueTodayPlants.length,
          }
        );

        // Log notification attempt
        const logStatus = result.success ? 'sent' : 'failed';

        for (const plantId of plantIds) {
          await supabase
            .from('notification_logs')
            .insert({
              user_id: profile.id,
              notification_type: overduePlants.length > 0 ? 'overdue_watering' : 'due_today',
              plant_id: plantId,
              status: logStatus,
              error_message: result.success ? null : String(result.error),
              metadata: {
                title,
                message,
                token_count: tokens.length,
              },
            });
        }

        if (result.success) {
          notificationsSent++;
          console.log(`✓ Sent notification to user ${profile.id} (${profile.first_name})`);
        } else {
          notificationsFailed++;
          console.error(`✗ Failed to send notification to user ${profile.id}:`, result.error);
        }

        // Update last_used_at for tokens
        await supabase
          .from('push_notification_tokens')
          .update({ last_used_at: new Date().toISOString() })
          .in('id', tokens.map(t => t.id));

      } catch (userError) {
        console.error(`Error processing user ${profile.id}:`, userError);
        notificationsFailed++;
      }
    }

    console.log(`Notification job completed: ${notificationsSent} sent, ${notificationsFailed} failed`);

    return new Response(
      JSON.stringify({
        success: true,
        notifications_sent: notificationsSent,
        notifications_failed: notificationsFailed,
        users_processed: profiles?.length || 0,
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      }
    );

  } catch (error) {
    console.error('Fatal error in notification function:', error);
    return new Response(
      JSON.stringify({
        error: String(error),
        success: false,
      }),
      {
        headers: { 'Content-Type': 'application/json' },
        status: 500,
      }
    );
  }
});
