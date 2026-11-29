-- ============================================================================
-- Sensoria AAC — Dynamic Role-Based Access Control (admin_roles)
--                & Public Agency Applications (agency_applications)
--
-- Companion to:
--   • 20260913_admin_roles.sql (preserves single-Owner invariant)
--   • 20261029_agency_referrals.sql (agencies, agency_users, trg_agency_issue_code)
--   • qris-api POST /api/public/agency-apply
--   • admin /admin/team (Role Manager) & /admin/agencies (Application Approval)
--
-- Safe to re-run (idempotent). Review and run manually in Supabase SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) admin_roles — configurable roles for dynamic page & capability RBAC
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_roles (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9_-]{1,31}$'),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 2 AND 48),
  description text,
  is_system boolean NOT NULL DEFAULT false,
  allowed_pages text[] NOT NULL DEFAULT '{}',
  allowed_capabilities text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.admin_roles (
  slug, label, description, is_system, allowed_pages, allowed_capabilities
) VALUES
(
  'owner',
  'Owner',
  'Full control across all dashboard modules, pricing, payouts, settings, and RBAC roles.',
  true,
  ARRAY[
    'executive', 'lookup', 'devices', 'transactions', 'subscriptions',
    'agencies', 'payment', 'about', 'settings', 'team', 'audit'
  ],
  ARRAY[
    'devices:entitlement', 'transactions:refund', 'transactions:export',
    'subscriptions:pricing', 'agencies:approve', 'agencies:payout',
    'settings:edit'
  ]
),
(
  'support',
  'Support',
  'Operational support team — customizable pages & capabilities from /admin/team.',
  true,
  ARRAY[
    'executive', 'lookup', 'devices', 'transactions', 'subscriptions', 'agencies'
  ],
  ARRAY[
    'devices:entitlement', 'agencies:approve'
  ]
)
ON CONFLICT (slug) DO NOTHING;

-- Ensure any legacy role string in admin_users is present in admin_roles first.
INSERT INTO public.admin_roles (slug, label, description, is_system, allowed_pages, allowed_capabilities)
SELECT DISTINCT
  u.role,
  initcap(replace(u.role, '_', ' ')),
  'Auto-migrated legacy role',
  false,
  ARRAY['executive', 'lookup', 'devices'],
  ARRAY[]::text[]
FROM public.admin_users u
WHERE u.role IS NOT NULL
  AND u.role ~ '^[a-z][a-z0-9_-]{1,31}$'
ON CONFLICT (slug) DO NOTHING;

-- Drop rigid inline CHECK constraint on admin_users.role so Owner can add custom roles.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.admin_users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.admin_users DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE public.admin_users
  DROP CONSTRAINT IF EXISTS admin_users_role_fkey;

ALTER TABLE public.admin_users
  ADD CONSTRAINT admin_users_role_fkey
  FOREIGN KEY (role) REFERENCES public.admin_roles(slug)
  ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_roles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_roles TO service_role;

-- ---------------------------------------------------------------------------
-- 2) agency_applications — public registrations from aacsensoria.id/become-agency/
--    Kept strictly separate from `agencies` so unapproved/spam rows never trigger
--    automatic discount_codes creation or agency_users logins until approved.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  kind text NOT NULL DEFAULT 'school'
    CHECK (kind IN ('school', 'therapist', 'clinic', 'other')),
  contact_name text NOT NULL CHECK (char_length(btrim(contact_name)) BETWEEN 2 AND 120),
  contact_email text NOT NULL CHECK (contact_email = lower(btrim(contact_email))),
  contact_phone text NOT NULL CHECK (char_length(btrim(contact_phone)) BETWEEN 6 AND 40),
  city text NOT NULL CHECK (char_length(btrim(city)) BETWEEN 2 AND 80),
  website_or_social text,
  estimated_reach text,
  notes text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason text,
  approved_agency_id uuid REFERENCES public.agencies(id) ON DELETE SET NULL,
  reviewed_by_email text,
  reviewed_at timestamptz,
  source_ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_applications_pending_email
  ON public.agency_applications (contact_email)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_agency_applications_status_created
  ON public.agency_applications (status, created_at DESC);

ALTER TABLE public.agency_applications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agency_applications FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.agency_applications TO service_role;
