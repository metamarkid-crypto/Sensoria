-- ============================================================================
-- Sensoria AAC — Preserve Parent Bio (child_devices) on Unlink
--
-- WHY:
--   `20260913_parent_contacts.sql` installed `trg_child_device_on_unlink` which
--   deleted the parent's entire row from `public.child_devices` whenever their
--   last `family_links` row was removed.
--
--   Now that Parent devices own their own profile (`parent_name`, `parent_phone`)
--   via `ParentBioScreen` + `upsert_parent_bio`, unlinking or switching a child
--   must NEVER erase the parent's contact identity. The FK `ON DELETE CASCADE`
--   from `public.devices(id)` already cleans up deleted devices cleanly.
-- ============================================================================

DROP TRIGGER IF EXISTS trg_child_device_on_unlink ON public.family_links;
DROP FUNCTION IF EXISTS public.sync_child_device_on_unlink();
