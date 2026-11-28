-- 002_community_landing_defaults.down.sql
-- Clears the landing text only if it is still exactly the default.
UPDATE public.community_settings
   SET landing_content = '{}'::jsonb
 WHERE id = 1 AND landing_content->>'title' = 'مجتمع أنا'
   AND landing_content->'benefits'->>0 = 'منشورات وإعلانات حصرية من فريق أنا';
