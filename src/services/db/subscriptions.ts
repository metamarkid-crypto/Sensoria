import { supabase } from './supabase';
import { queueCloudOp } from './sqlite';

/** Fallback when app_settings row is missing/unreachable: 1-Day Free Trial. */
const DEFAULT_TRIAL_DAYS = 1;

export const ensureTrialSubscription = async (childDeviceId: string): Promise<boolean> => {
  const { data: existing, error: existingErr } = await supabase
    .from('subscriptions')
    .select('id')
    .eq('child_device_id', childDeviceId)
    .maybeSingle();

  if (existing) return false;

  let trialDays = DEFAULT_TRIAL_DAYS;
  const { data: settings } = await supabase
    .from('app_settings')
    .select('trial_duration_days')
    .maybeSingle();

  const configured = settings?.trial_duration_days;
  if (typeof configured === 'number' && configured > 0) {
    trialDays = configured;
  }

  const now = new Date();
  const trialEndsAt = new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000);
  const payload = {
    child_device_id: childDeviceId,
    plan_id: null,
    status: 'trial',
    starts_at: now.toISOString(),
    trial_ends_at: trialEndsAt.toISOString(),
    expires_at: trialEndsAt.toISOString(),
  };

  if (existingErr) {
    await queueCloudOp('subscriptions.ensure_trial', payload);
    throw existingErr;
  }

  const { error } = await supabase.from('subscriptions').insert(payload);

  if (error) {
    await queueCloudOp('subscriptions.ensure_trial', payload);
    throw error;
  }
  return true;
};
