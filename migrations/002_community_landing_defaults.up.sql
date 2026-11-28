-- 002_community_landing_defaults.up.sql
-- Default landing page text for the community. Only fills it in when the
-- admin has not written her own yet.
UPDATE public.community_settings
   SET landing_content = jsonb_build_object(
         'title', 'مجتمع أنا',
         'subtitle', 'مساحة خاصة وآمنة للمشتركات: محتوى جديد كل شهر، فيديوهات حصرية، ونقاشات هادئة مع فريق أنا.',
         'benefits', jsonb_build_array(
           'منشورات وإعلانات حصرية من فريق أنا',
           'مكتبة فيديوهات قصيرة تُضاف شهريًا',
           'تعليقات ونقاشات مع فريق أنا',
           'تكملين المشاهدة من حيث توقفتِ على أي جهاز',
           'تنبيهات بكل جديد'
         )
       )
 WHERE id = 1 AND landing_content = '{}'::jsonb;
