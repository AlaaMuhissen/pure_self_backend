-- 011_welcome_text_and_renewal_reminders.up.sql
-- The admin edits the welcome email (subject and text) in Settings, and
-- members get two renewal emails: 3 days before the end and on the last day.

ALTER TABLE public.community_settings
  ADD COLUMN welcome_email_subject text NOT NULL DEFAULT 'Welcome to Our Community! 🤍',
  ADD COLUMN welcome_email_text    text NOT NULL DEFAULT '';
UPDATE public.community_settings SET welcome_email_text = 'عزيزتي،

Welcome to Our Community! 🤍

شكرًا لثقتك وانضمامك إلى الكوميونتي. سعيدة جدًا بأن تكوني جزءًا من هذا المجتمع النسائي الطموح، ومتحمسة لمرافقتك في رحلة التطور والتغيير.

تفاصيل الاشتراك:

- موعد الانطلاق: 1 يناير 2027.
- 4 لقاءات مباشرة شهريًا معي.
- تمارين وتطبيقات عملية.
- فيديوهات مسجلة تدعم موضوع كل شهر.
- مجتمع نسائي داعم وملهم.

رابط الدخول إلى الكوميونتي:
{link}

احرصي على الانضمام لتكوني على اطلاع بجميع مواعيد اللقاءات والمحتويات والأنشطة القادمة.

تذكّري أن انضمامك اليوم هو خطوة جميلة نحو الاستثمار في نفسك وقدراتك، وبداية رحلة جديدة نحو تحقيق أهدافك.

أتطلع إلى لقائك ومشاركتك هذه الرحلة المميزة.

Together, we grow. Together, we thrive.

With love,
Lubna' WHERE id = 1;

-- First reminder 3 days before the end (was 7 by default)
UPDATE public.community_settings SET expiry_warning_days = 3 WHERE id = 1 AND expiry_warning_days = 7;
ALTER TABLE public.community_settings ALTER COLUMN expiry_warning_days SET DEFAULT 3;

ALTER TABLE public.community_member_reminders DROP CONSTRAINT IF EXISTS community_member_reminders_kind_check;
ALTER TABLE public.community_member_reminders ADD CONSTRAINT community_member_reminders_kind_check
  CHECK (kind IN ('expiring_soon', 'last_day', 'expired'));

ALTER TABLE public.community_notifications DROP CONSTRAINT community_notifications_kind_check;
ALTER TABLE public.community_notifications ADD CONSTRAINT community_notifications_kind_check
  CHECK (kind IN (
    'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
    'membership_activated', 'expiring_soon', 'expired', 'custom',
    'event_new', 'event_updated', 'event_cancelled', 'event_reminder',
    'membership_welcome', 'payment_receipt', 'membership_last_day'));
