import { createServiceClient } from "@/lib/supabase/server";
import type { EmergencyLocation } from "./types";
import { UUID_RE } from "./shared";

/**
 * EMERGENCY TRACKING ONLY — missing-child / safety emergency.
 *
 * The single deliberate exception to the privacy contract: raw coordinates
 * leave the database here and nowhere else. Call sites MUST be Owner-gated
 * and MUST audit every access with a human reason.
 */
export async function getEmergencyLocation(
  deviceId: string,
): Promise<EmergencyLocation | null> {
  if (!UUID_RE.test(deviceId)) return null;
  const db = createServiceClient();

  const { data: dev, error: devErr } = await db
    .from("devices")
    .select("latitude, longitude, last_address, last_seen")
    .eq("id", deviceId)
    .maybeSingle();
  if (!devErr && dev && typeof dev.latitude === "number" && typeof dev.longitude === "number") {
    return {
      lat: dev.latitude,
      lng: dev.longitude,
      accuracy: null,
      address: dev.last_address,
      recordedAt: dev.last_seen,
      source: "live",
    };
  }

  const { data: hist, error: histErr } = await db
    .from("locations")
    .select("latitude, longitude, accuracy, address, recorded_at")
    .eq("child_device_id", deviceId)
    .order("recorded_at", { ascending: false })
    .limit(1);
  const row = (hist ?? [])[0] as
    | {
        latitude: number;
        longitude: number;
        accuracy: number | null;
        address: string | null;
        recorded_at: string;
      }
    | undefined;
  if (histErr || !row) return null;
  return {
    lat: row.latitude,
    lng: row.longitude,
    accuracy: row.accuracy,
    address: row.address,
    recordedAt: row.recorded_at,
    source: "history",
  };
}
