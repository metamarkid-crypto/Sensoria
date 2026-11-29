"use server";

import { redirect } from "next/navigation";
import { changeOwnPassword } from "@/lib/account";

const PAGE = "/admin/account";

/** Self-service password change for the signed-in admin. */
export async function changeAdminPasswordAction(formData: FormData) {
  const result = await changeOwnPassword("admin", {
    current: String(formData.get("current") ?? ""),
    next: String(formData.get("next") ?? ""),
    confirm: String(formData.get("confirm") ?? ""),
  });

  if (!result.ok) redirect(`${PAGE}?err=${result.code}`);

  // No ?force=1 left to point at — the temporary-password flag is cleared.
  redirect("/admin?ok=password");
}
