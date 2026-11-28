-- 001_community_core.up.sql
-- Paid community module: every table is prefixed community_ and only references
-- existing tables through public.users(id). No existing table is altered.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION public.community_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Settings (single row)
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_settings (
  id                     smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  price                  numeric(10,2) NOT NULL DEFAULT 30 CHECK (price >= 0),
  currency               text NOT NULL DEFAULT 'USD' CHECK (char_length(currency) BETWEEN 2 AND 8),
  period_days            integer NOT NULL DEFAULT 30 CHECK (period_days BETWEEN 1 AND 366),
  whatsapp_number        text,
  whatsapp_message       text NOT NULL DEFAULT '',
  renew_whatsapp_message text NOT NULL DEFAULT '',
  expiry_warning_days    integer NOT NULL DEFAULT 7 CHECK (expiry_warning_days BETWEEN 0 AND 60),
  max_concurrent_streams integer NOT NULL DEFAULT 1 CHECK (max_concurrent_streams BETWEEN 1 AND 5),
  landing_content        jsonb NOT NULL DEFAULT '{}'::jsonb,
  terms_text             text NOT NULL DEFAULT '',
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE TRIGGER community_settings_touch BEFORE UPDATE ON public.community_settings
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Membership and payments
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_members (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'active', 'expired', 'suspended', 'revoked')),
  -- Latest end of a non-voided paid period. Content published on or before
  -- this moment stays readable after the membership lapses.
  entitled_until    timestamptz,
  suspend_mode      text CHECK (suspend_mode IN ('keep_past', 'block_all')),
  suspended_at      timestamptz,
  status_reason     text,
  requested_at      timestamptz,
  joined_at         timestamptz,
  terms_accepted_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'suspended' OR suspend_mode IS NOT NULL)
);
CREATE INDEX community_members_status_idx ON public.community_members (status, entitled_until);
CREATE TRIGGER community_members_touch BEFORE UPDATE ON public.community_members
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

CREATE TABLE public.community_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id    uuid NOT NULL REFERENCES public.community_members(id) ON DELETE CASCADE,
  amount       numeric(10,2) NOT NULL CHECK (amount >= 0),
  currency     text NOT NULL,
  method       text NOT NULL DEFAULT 'whatsapp'
               CHECK (method IN ('whatsapp', 'cash', 'bank_transfer', 'other', 'provider')),
  provider     text,
  provider_ref text UNIQUE,
  reference    text,
  notes        text,
  paid_at      timestamptz NOT NULL DEFAULT now(),
  recorded_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  voided_at    timestamptz,
  voided_by    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  void_reason  text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_payments_member_idx ON public.community_payments (member_id, paid_at DESC);
CREATE INDEX community_payments_paid_idx ON public.community_payments (paid_at) WHERE voided_at IS NULL;

-- Periods are never deleted; a correction voids the period and adds a new one.
CREATE TABLE public.community_periods (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   uuid NOT NULL REFERENCES public.community_members(id) ON DELETE CASCADE,
  payment_id  uuid REFERENCES public.community_payments(id) ON DELETE SET NULL,
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  created_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  voided_at   timestamptz,
  voided_by   uuid REFERENCES public.users(id) ON DELETE SET NULL,
  void_reason text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX community_periods_member_idx ON public.community_periods (member_id, ends_at DESC)
  WHERE voided_at IS NULL;

CREATE TABLE public.community_admin_notes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id  uuid NOT NULL REFERENCES public.community_members(id) ON DELETE CASCADE,
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  author_id  uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_admin_notes_member_idx ON public.community_admin_notes (member_id, created_at DESC);

-- Reminders already sent, so the scheduler never sends the same one twice.
CREATE TABLE public.community_member_reminders (
  member_id uuid NOT NULL REFERENCES public.community_members(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('expiring_soon', 'expired')),
  ref_end   timestamptz NOT NULL,
  sent_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, kind, ref_end)
);

-- ---------------------------------------------------------------------------
-- Content
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_posts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type               text NOT NULL DEFAULT 'post' CHECK (type IN ('post', 'video', 'announcement')),
  title              text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body               text NOT NULL DEFAULT '',
  status             text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'scheduled', 'published', 'archived')),
  publish_at         timestamptz,
  pinned             boolean NOT NULL DEFAULT false,
  pinned_at          timestamptz,
  comments_enabled   boolean NOT NULL DEFAULT true,
  notify_on_publish  boolean NOT NULL DEFAULT true,
  notified_at        timestamptz,
  author_id          uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  archived_at        timestamptz,
  CHECK (status NOT IN ('scheduled', 'published') OR publish_at IS NOT NULL)
);
CREATE INDEX community_posts_feed_idx ON public.community_posts (status, publish_at DESC);
CREATE INDEX community_posts_pinned_idx ON public.community_posts (pinned_at DESC) WHERE pinned;
CREATE TRIGGER community_posts_touch BEFORE UPDATE ON public.community_posts
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

CREATE TABLE public.community_post_media (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id      uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('image', 'file')),
  storage_path text NOT NULL,
  file_name    text,
  mime_type    text,
  size_bytes   bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  position     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_post_media_post_idx ON public.community_post_media (post_id, position);

-- One-off access to a single post for a single member (exceptions).
CREATE TABLE public.community_grants (
  member_id  uuid NOT NULL REFERENCES public.community_members(id) ON DELETE CASCADE,
  post_id    uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, post_id)
);

CREATE TABLE public.community_video_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 80),
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A video is a post with one video row, so it appears in the feed and the
-- library without being stored twice.
CREATE TABLE public.community_videos (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id           uuid NOT NULL UNIQUE REFERENCES public.community_posts(id) ON DELETE CASCADE,
  provider          text NOT NULL DEFAULT 'bunny',
  provider_video_id text NOT NULL,
  status            text NOT NULL DEFAULT 'uploading'
                    CHECK (status IN ('uploading', 'processing', 'ready', 'failed')),
  duration_seconds  integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  thumbnail_url     text,
  category_id       uuid REFERENCES public.community_video_categories(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_video_id)
);
CREATE INDEX community_videos_category_idx ON public.community_videos (category_id);
CREATE TRIGGER community_videos_touch BEFORE UPDATE ON public.community_videos
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

CREATE TABLE public.community_video_progress (
  user_id          uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  video_id         uuid NOT NULL REFERENCES public.community_videos(id) ON DELETE CASCADE,
  position_seconds integer NOT NULL DEFAULT 0 CHECK (position_seconds >= 0),
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  completed        boolean NOT NULL DEFAULT false,
  completed_at     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, video_id)
);
CREATE INDEX community_video_progress_recent_idx ON public.community_video_progress (user_id, updated_at DESC);

-- One row per play. Used to allow a single active stream per account and to
-- spot account sharing (many IPs or devices).
CREATE TABLE public.community_playback_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  video_id     uuid NOT NULL REFERENCES public.community_videos(id) ON DELETE CASCADE,
  ip           text,
  user_agent   text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  ended_reason text CHECK (ended_reason IN ('closed', 'replaced', 'timeout', 'revoked'))
);
CREATE INDEX community_playback_open_idx ON public.community_playback_sessions (user_id)
  WHERE ended_at IS NULL;
CREATE INDEX community_playback_user_idx ON public.community_playback_sessions (user_id, started_at DESC);

CREATE TABLE public.community_post_views (
  post_id       uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Engagement and moderation
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_comments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id       uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  parent_id     uuid REFERENCES public.community_comments(id) ON DELETE CASCADE,
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  status        text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'deleted')),
  hidden_by     uuid REFERENCES public.users(id) ON DELETE SET NULL,
  hidden_reason text,
  edited_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_comments_post_idx ON public.community_comments (post_id, created_at);
CREATE INDEX community_comments_parent_idx ON public.community_comments (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX community_comments_status_idx ON public.community_comments (status, created_at DESC);

CREATE TABLE public.community_comment_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id  uuid NOT NULL REFERENCES public.community_comments(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  UNIQUE (comment_id, reporter_id)
);
CREATE INDEX community_comment_reports_open_idx ON public.community_comment_reports (created_at DESC)
  WHERE resolved_at IS NULL;

CREATE TABLE public.community_likes (
  post_id    uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE public.community_comment_likes (
  comment_id uuid NOT NULL REFERENCES public.community_comments(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

-- Blocks commenting and liking only; reading follows the membership.
CREATE TABLE public.community_bans (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reason     text,
  until      timestamptz,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at  timestamptz,
  lifted_by  uuid REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX community_bans_active_idx ON public.community_bans (user_id) WHERE lifted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN (
               'new_post', 'new_video', 'announcement', 'comment_reply', 'admin_reply',
               'membership_activated', 'expiring_soon', 'expired', 'custom')),
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_notifications_user_idx ON public.community_notifications (user_id, created_at DESC);
CREATE INDEX community_notifications_unread_idx ON public.community_notifications (user_id)
  WHERE read_at IS NULL;

CREATE TABLE public.community_notification_prefs (
  user_id       uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  in_app        boolean NOT NULL DEFAULT true,
  email         boolean NOT NULL DEFAULT true,
  push          boolean NOT NULL DEFAULT true,
  new_posts     boolean NOT NULL DEFAULT true,
  announcements boolean NOT NULL DEFAULT true,
  replies       boolean NOT NULL DEFAULT true,
  reminders     boolean NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER community_notification_prefs_touch BEFORE UPDATE ON public.community_notification_prefs
  FOR EACH ROW EXECUTE FUNCTION public.community_touch_updated_at();

CREATE TABLE public.community_push_subscriptions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  endpoint     text NOT NULL UNIQUE,
  p256dh       text NOT NULL,
  auth         text NOT NULL,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX community_push_subscriptions_user_idx ON public.community_push_subscriptions (user_id);

CREATE TABLE public.community_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.community_notifications(id) ON DELETE CASCADE,
  channel         text NOT NULL CHECK (channel IN ('email', 'push')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempts        integer NOT NULL DEFAULT 0,
  error           text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, channel)
);
CREATE INDEX community_deliveries_due_idx ON public.community_deliveries (next_attempt_at)
  WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- Audit log
-- ---------------------------------------------------------------------------
CREATE TABLE public.community_audit_log (
  id          bigserial PRIMARY KEY,
  actor_id    uuid REFERENCES public.users(id) ON DELETE SET NULL,
  action      text NOT NULL,
  target_type text NOT NULL,
  target_id   text,
  before      jsonb,
  after       jsonb,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX community_audit_log_target_idx ON public.community_audit_log (target_type, target_id, created_at DESC);
CREATE INDEX community_audit_log_created_idx ON public.community_audit_log (created_at DESC);

-- ---------------------------------------------------------------------------
-- The API connects with the service role / database owner. Row level security
-- is enabled with no policies so the public anon key can never read these
-- tables directly through Supabase's REST API.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename LIKE 'community\_%'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END;
$$;

-- Default settings row (editable from the admin Settings screen)
INSERT INTO public.community_settings (
  id, price, currency, period_days, whatsapp_message, renew_whatsapp_message, terms_text
) VALUES (
  1, 30, 'USD', 30,
  'مرحبًا، أرغب بالانضمام إلى مجتمع ANA. البريد الإلكتروني لحسابي: {email}',
  'مرحبًا، أرغب بتجديد اشتراكي في مجتمع ANA. البريد الإلكتروني لحسابي: {email}',
  'محتوى المجتمع للاستخدام الشخصي فقط. يُمنع تسجيل الفيديوهات أو تنزيلها أو مشاركتها أو مشاركة الحساب مع أي شخص آخر. أي مخالفة تؤدي إلى إيقاف العضوية دون استرداد المبلغ.'
);
