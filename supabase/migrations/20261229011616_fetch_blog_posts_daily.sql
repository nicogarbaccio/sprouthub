-- Fetch articles every day at 06:00 UTC from pg_cron, which starts on time. The daily
-- GitHub Actions schedule was starting 6-19 hours late, and this job only ran on Mondays.
-- fetch-blog-posts reads the secret key from the apikey header.
select cron.unschedule(jobid) from cron.job
where jobname in ('fetch-blog-posts-weekly', 'fetch-blog-posts-daily');

select cron.schedule(
  'fetch-blog-posts-daily',
  '0 6 * * *',
  $$
  select net.http_post(
    url := 'https://ufhjudswppdqupjbqbwm.supabase.co/functions/v1/fetch-blog-posts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', k.decrypted_secret,
      'Authorization', 'Bearer ' || k.decrypted_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  )
  from (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key' limit 1) k;
  $$
);
