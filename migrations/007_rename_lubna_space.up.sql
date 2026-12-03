-- 007_rename_lubna_space.up.sql
-- The platform is now Lubna Space. Updates the default texts that still
-- carry the old name "أنا". Text the admin wrote herself is left as it is,
-- except for the two exact phrases below.
UPDATE public.community_settings
   SET landing_content = replace(replace(landing_content::text,
         'فريق أنا', 'الفريق'),
         'مجتمع أنا', 'المجتمع')::jsonb
 WHERE id = 1;

DO $$
BEGIN
  IF to_regclass('public.landing_quote') IS NOT NULL THEN
    UPDATE public.landing_quote SET author = 'Lubna Space' WHERE author = 'أنا';
  END IF;
END $$;
