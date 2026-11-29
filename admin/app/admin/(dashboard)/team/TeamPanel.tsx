"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  UserPlus,
  ShieldCheck,
  UserCog,
  UserMinus,
  Clock,
  ShieldAlert,
  Loader2,
  Plus,
  Pencil,
  Trash2,
  KeySquare,
} from "lucide-react";
import clsx from "clsx";
import { Card, fmtDate } from "@/components/ui";
import type { AdminRole } from "@/lib/auth";
import {
  CAPABILITY_PERMISSIONS,
  PAGE_PERMISSIONS,
  type RoleDefinition,
} from "@/lib/permissions";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import { PagerBar, type QueryParams } from "@/components/TableNav";
import {
  inviteAdminAction,
  changeRoleAction,
  removeAdminAction,
  upsertRoleAction,
  deleteRoleAction,
  type TeamMember,
} from "./actions";

function roleBadgeStyle(slug: string): string {
  if (slug === "owner") {
    return "bg-[var(--primary-050)] text-[var(--primary-strong)] border-[var(--primary-line)]";
  }
  if (slug === "support") {
    return "bg-[var(--blue-tint)] text-[var(--blue-strong)] border-[var(--blue-line)]";
  }
  return "bg-[var(--green-050)] text-[var(--green-strong)] border-[var(--green-line)]";
}

export default function TeamPanel({
  initialMembers,
  initialRoles,
  rolesMigrated,
  total,
  page,
  pageSize,
  params,
  loadError,
  dashboardOwner,
}: {
  initialMembers: TeamMember[];
  initialRoles: RoleDefinition[];
  rolesMigrated: boolean;
  total: number;
  page: number;
  pageSize: number;
  params: QueryParams;
  loadError: string | null;
  dashboardOwner: boolean;
}) {
  const router = useRouter();
  const [members, setMembers] = useState(initialMembers);
  const [roles, setRoles] = useState(initialRoles);
  useEffect(() => {
    setMembers(initialMembers);
  }, [initialMembers]);
  useEffect(() => {
    setRoles(initialRoles);
  }, [initialRoles]);

  const roleMap = new Map(roles.map((r) => [r.slug, r]));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<AdminRole>("support");
  const [tempPassword, setTempPassword] = useState("");
  const [pending, startTransition] = useTransition();
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<TeamMember | null>(null);

  const [editingRole, setEditingRole] = useState<{
    mode: "create" | "edit";
    slug: string;
    label: string;
    description: string;
    allowedPages: string[];
    allowedCapabilities: string[];
  } | null>(null);
  const [deleteRoleTarget, setDeleteRoleTarget] = useState<RoleDefinition | null>(null);

  function run(fn: () => Promise<{ ok: boolean; message: string }>, emailKey?: string) {
    setMessage(null);
    if (emailKey) setBusyEmail(emailKey);
    startTransition(async () => {
      const res = await fn();
      setMessage({ ok: res.ok, text: res.message });
      if (emailKey) setBusyEmail(null);
      if (res.ok) router.refresh();
    });
  }

  function openNewRole() {
    setEditingRole({
      mode: "create",
      slug: "",
      label: "",
      description: "",
      allowedPages: ["executive", "lookup", "devices"],
      allowedCapabilities: [],
    });
  }

  function openEditRole(role: RoleDefinition) {
    setEditingRole({
      mode: "edit",
      slug: role.slug,
      label: role.label,
      description: role.description ?? "",
      allowedPages: [...role.allowedPages],
      allowedCapabilities: [...role.allowedCapabilities],
    });
  }

  function toggleList(list: string[], val: string): string[] {
    return list.includes(val) ? list.filter((x) => x !== val) : [...list, val];
  }

  return (
    <div className="space-y-6">
      {!rolesMigrated ? (
        <div className="rounded-[16px] border border-[var(--amber-line)] bg-[var(--amber-tint)] px-4 py-3 text-sm font-medium text-[var(--amber-strong)]">
          Tabel <code className="font-mono font-bold">admin_roles</code> belum dimigrasi di database.
          Role <code className="font-mono font-bold">owner</code> dan{" "}
          <code className="font-mono font-bold">support</code> memakai preset default sampai Anda
          menjalankan migrasi SQL{" "}
          <code className="font-mono font-bold">20261128_rbac_roles_and_agency_applications.sql</code>.
        </div>
      ) : null}

      {loadError ? (
        <div className="rounded-[16px] border border-[var(--red-line)] bg-[var(--red-tint)] px-4 py-3 text-sm font-semibold text-[var(--red-strong)]">
          Gagal memuat tim: {loadError}
        </div>
      ) : null}

      {message ? (
        <div
          className={clsx(
            "rounded-[16px] border px-4 py-3 text-sm font-semibold",
            message.ok
              ? "border-[var(--green-line)] bg-[var(--green-050)] text-[var(--green-strong)]"
              : "border-[var(--amber-line)] bg-[var(--amber-tint)] text-[var(--amber-strong)]",
          )}
          role="status"
        >
          {message.text}
        </div>
      ) : null}

      {/* 1) Anggota Tim */}
      <Card
        title={`Anggota Tim (${total})`}
        action={
          dashboardOwner ? (
            <button
              type="button"
              onClick={() => setInviteOpen(true)}
              className="btn-primary text-xs"
            >
              <UserPlus size={14} /> Tambah Anggota
            </button>
          ) : (
            <span className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
              Dikelola oleh Owner
            </span>
          )
        }
      >
        <PagerBar
          basePath="/admin/team"
          params={params}
          page={page}
          pageSize={pageSize}
          total={total}
          label="admins"
        />

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="table-head">Admin</th>
                <th className="table-head">Role</th>
                <th className="table-head hidden md:table-cell">Login Terakhir</th>
                <th className="table-head hidden lg:table-cell">Ditambahkan</th>
                <th className="table-head text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line-on-white)]">
              {members.map((m) => {
                const rDef = roleMap.get(m.role);
                return (
                  <tr key={m.email} className="hover:bg-[var(--row-hover)]">
                    <td className="table-cell font-semibold text-ink">{m.email}</td>
                    <td className="table-cell">
                      <span
                        className={clsx(
                          "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide",
                          roleBadgeStyle(m.role),
                        )}
                      >
                        {m.role === "owner" ? (
                          <ShieldCheck size={12} className="mr-1" />
                        ) : (
                          <UserCog size={12} className="mr-1" />
                        )}
                        {rDef?.label ?? m.role}
                      </span>
                    </td>
                    <td className="table-cell hidden md:table-cell">
                      {m.lastSignInAt ? (
                        <span className="inline-flex items-center gap-1.5 text-ink-soft">
                          <Clock size={13} className="text-ink-3" />
                          {fmtDate(m.lastSignInAt)}
                        </span>
                      ) : (
                        <span className="text-ink-3">belum pernah login</span>
                      )}
                      {!m.hasPassword ? (
                        <span className="ml-2 rounded-full border border-[var(--amber-line)] bg-[var(--amber-tint)] px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--amber-strong)]">
                          tanpa sandi
                        </span>
                      ) : m.mustChangePassword ? (
                        <span className="ml-2 rounded-full border border-[var(--blue-line)] bg-[var(--blue-tint)] px-2 py-0.5 text-[10px] font-bold uppercase text-[var(--blue-strong)]">
                          sandi sementara
                        </span>
                      ) : null}
                    </td>
                    <td className="table-cell hidden text-ink-2 lg:table-cell">
                      {fmtDate(m.createdAt)}
                    </td>
                    <td className="table-cell text-right">
                      {dashboardOwner && m.role !== "owner" ? (
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <select
                            aria-label={`Ubah role untuk ${m.email}`}
                            disabled={pending}
                            value={m.role}
                            onChange={(e) => {
                              const nextRole = e.target.value;
                              if (nextRole && nextRole !== m.role) {
                                run(() => changeRoleAction(m.email, nextRole), m.email);
                              }
                            }}
                            className="h-8 rounded-full border border-[var(--line-on-cream)] bg-surface-2 px-3 text-xs font-semibold text-ink-soft outline-none focus:border-primary-light"
                          >
                            {roles
                              .filter((r) => r.slug !== "owner")
                              .map((r) => (
                                <option key={r.slug} value={r.slug}>
                                  {r.label}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => run(() => changeRoleAction(m.email, "owner"), m.email)}
                            className="btn-ghost"
                            title="Alihkan hak Owner"
                          >
                            {busyEmail === m.email ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <ShieldCheck size={13} />
                            )}
                            Jadikan Owner
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => setRemoveTarget(m)}
                            className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--red-line)] bg-[var(--red-tint)] px-3 text-xs font-semibold text-[var(--red-strong)] transition hover:opacity-85"
                          >
                            <UserMinus size={13} />
                            Hapus
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-3">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="table-cell text-center text-ink-3">
                    Belum ada anggota tim admin.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>

      {/* 2) RBAC Role Manager */}
      <Card
        title={
          <h2 className="flex items-center gap-2 font-display text-[17px] font-bold text-ink">
            <KeySquare size={18} className="text-primary" />
            Role &amp; Hak Akses Halaman (RBAC)
          </h2>
        }
        action={
          dashboardOwner && rolesMigrated ? (
            <button type="button" onClick={openNewRole} className="btn-primary text-xs">
              <Plus size={15} /> Tambah Role Baru
            </button>
          ) : null
        }
      >
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {roles.map((role) => (
            <div
              key={role.slug}
              className="flex flex-col justify-between rounded-[18px] border border-[var(--line-on-cream)] bg-surface-2 p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={clsx(
                      "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase",
                      roleBadgeStyle(role.slug),
                    )}
                  >
                    {role.label}
                  </span>
                  <span className="font-mono text-[11px] text-ink-3">{role.slug}</span>
                </div>
                {role.description ? (
                  <p className="mt-2 text-xs leading-relaxed text-ink-2">{role.description}</p>
                ) : null}

                <div className="mt-3">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
                    Halaman Diizinkan (
                    {role.slug === "owner" ? PAGE_PERMISSIONS.length : role.allowedPages.length})
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {(role.slug === "owner" ? ["Semua halaman"] : role.allowedPages).map(
                      (pKey) => (
                        <span
                          key={pKey}
                          className="rounded-full border border-[var(--line-on-white)] bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink-soft"
                        >
                          {pKey}
                        </span>
                      ),
                    )}
                    {role.allowedPages.length === 0 && role.slug !== "owner" ? (
                      <span className="text-xs text-ink-3">Tidak ada halaman</span>
                    ) : null}
                  </div>
                </div>

                {role.allowedCapabilities.length > 0 && role.slug !== "owner" ? (
                  <div className="mt-2.5">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-ink-3">
                      Izin Aksi Khusus ({role.allowedCapabilities.length})
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {role.allowedCapabilities.map((c) => (
                        <span
                          key={c}
                          className="rounded-full bg-[var(--primary-050)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--primary-strong)]"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              {dashboardOwner && role.slug !== "owner" ? (
                <div className="mt-4 flex items-center gap-2 border-t border-[var(--line-on-white)] pt-3">
                  <button
                    type="button"
                    disabled={pending || !rolesMigrated}
                    onClick={() => openEditRole(role)}
                    className="btn-ghost flex-1"
                  >
                    <Pencil size={13} /> Atur Akses
                  </button>
                  {!role.isSystem ? (
                    <button
                      type="button"
                      disabled={pending || !rolesMigrated}
                      onClick={() => setDeleteRoleTarget(role)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--red-line)] bg-[var(--red-tint)] text-[var(--red-strong)] transition hover:opacity-85"
                      title={`Hapus role ${role.label}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </div>
              ) : (
                <p className="mt-4 border-t border-[var(--line-on-white)] pt-3 text-[11px] font-semibold text-ink-3">
                  Akses penuh permanen (terkunci sistem)
                </p>
              )}
            </div>
          ))}
        </div>

        <p className="mt-4 flex items-start gap-2 text-xs text-ink-2">
          <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--amber-strong)]" />
          Setiap role dapat dibuka/dibatasi per halaman (sekaligus tombol aksi sensitif seperti Extend,
          Approve Mitra, Export CSV, maupun Payout). Perubahan langsung aktif pada request berikutnya.
        </p>
      </Card>

      {/* Modal Tambah / Reset Anggota Admin */}
      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        busy={pending}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <UserPlus size={18} className="text-primary" /> Tambah Admin / Reset Password
          </span>
        }
        subtitle="Jika email sudah terdaftar, submit form ini mereset sandinya dan mencabut sesi aktif."
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const submittedEmail = email;
            const submittedRole = inviteRole;
            const submittedPw = tempPassword;
            setTempPassword("");
            setInviteOpen(false);
            run(async () => {
              const res = await inviteAdminAction(submittedEmail, submittedRole, submittedPw);
              if (res.ok) setEmail("");
              return res;
            });
          }}
        >
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-ink-soft">Email *</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staf@aacsensoria.id"
              className="glass-input"
              autoFocus
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-ink-soft">Role RBAC</span>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
              className="glass-input"
            >
              {roles.map((r) => (
                <option key={r.slug} value={r.slug}>
                  {r.label} ({r.slug})
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-ink-soft">
              Sandi Sementara *
            </span>
            <input
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              value={tempPassword}
              onChange={(e) => setTempPassword(e.target.value)}
              placeholder="min. 12 karakter, Aa1 simbol"
              className="glass-input"
            />
          </label>
          <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
            <button
              type="button"
              onClick={() => setInviteOpen(false)}
              disabled={pending}
              className="btn-ghost"
            >
              Batal
            </button>
            <button type="submit" disabled={pending} className="btn-primary">
              {pending ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />}
              Simpan Anggota
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal Editor Role RBAC */}
      <Modal
        open={Boolean(editingRole)}
        onClose={() => setEditingRole(null)}
        busy={pending}
        size="xl"
        title={
          editingRole?.mode === "create"
            ? "Buat Role RBAC Baru"
            : `Atur Izin Role: ${editingRole?.label ?? ""}`
        }
        subtitle="Pilih halaman dashboard dan aksi yang diizinkan untuk semua admin dengan role ini."
      >
        {editingRole ? (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              const payload = { ...editingRole };
              setEditingRole(null);
              run(() => upsertRoleAction(payload));
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-soft">
                  Slug Role (huruf kecil)
                </span>
                <input
                  required
                  disabled={editingRole.mode === "edit"}
                  value={editingRole.slug}
                  onChange={(e) =>
                    setEditingRole({
                      ...editingRole,
                      slug: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""),
                    })
                  }
                  placeholder="mis. finance / verifikator"
                  className="glass-input font-mono"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-soft">
                  Nama Tampilan
                </span>
                <input
                  required
                  value={editingRole.label}
                  onChange={(e) => setEditingRole({ ...editingRole, label: e.target.value })}
                  placeholder="mis. Tim Verifikator Mitra"
                  className="glass-input"
                />
              </label>
            </div>

            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-ink-soft">Deskripsi</span>
              <input
                value={editingRole.description}
                onChange={(e) => setEditingRole({ ...editingRole, description: e.target.value })}
                placeholder="Ringkasan tugas role ini..."
                className="glass-input"
              />
            </label>

            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-2">
                Akses Halaman Dashboard
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {PAGE_PERMISSIONS.map((p) => {
                  const checked = editingRole.allowedPages.includes(p.key);
                  return (
                    <label
                      key={p.key}
                      className={clsx(
                        "flex cursor-pointer items-start gap-2.5 rounded-[14px] border p-3 transition",
                        checked
                          ? "border-[var(--primary-line)] bg-[var(--primary-050)]/60"
                          : "border-[var(--line-on-cream)] bg-surface-2 hover:bg-[var(--hover-soft)]",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditingRole({
                            ...editingRole,
                            allowedPages: toggleList(editingRole.allowedPages, p.key),
                          })
                        }
                        className="mt-0.5 h-4 w-4 accent-[#7C5AE8]"
                      />
                      <span>
                        <span className="block text-xs font-bold text-ink">{p.label}</span>
                        <span className="block text-[11px] text-ink-2">{p.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-ink-2">
                Izin Aksi / Mutasi Sensitif
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {CAPABILITY_PERMISSIONS.map((c) => {
                  const checked = editingRole.allowedCapabilities.includes(c.key);
                  return (
                    <label
                      key={c.key}
                      className={clsx(
                        "flex cursor-pointer items-start gap-2.5 rounded-[14px] border p-3 transition",
                        checked
                          ? "border-[var(--primary-line)] bg-[var(--primary-050)]/60"
                          : "border-[var(--line-on-cream)] bg-surface-2 hover:bg-[var(--hover-soft)]",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditingRole({
                            ...editingRole,
                            allowedCapabilities: toggleList(editingRole.allowedCapabilities, c.key),
                          })
                        }
                        className="mt-0.5 h-4 w-4 accent-[#7C5AE8]"
                      />
                      <span>
                        <span className="block text-xs font-bold text-ink">{c.label}</span>
                        <span className="block text-[11px] text-ink-2">{c.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--line-on-white)] pt-4">
              <button
                type="button"
                onClick={() => setEditingRole(null)}
                className="btn-ghost"
              >
                Batal
              </button>
              <button type="submit" disabled={pending} className="btn-primary">
                Simpan Pengaturan Role
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      {removeTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={pending}
          title="Hapus anggota admin?"
          body={
            <span>
              <strong>{removeTarget.email}</strong> akan langsung kehilangan akses dashboard dan
              seluruh sesi loginnya dicabut.
            </span>
          }
          confirmLabel="Hapus admin"
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => {
            const target = removeTarget;
            setRemoveTarget(null);
            run(() => removeAdminAction(target.email), target.email);
          }}
        />
      ) : null}

      {deleteRoleTarget ? (
        <ConfirmDialog
          open
          tone="danger"
          busy={pending}
          title={`Hapus role "${deleteRoleTarget.label}"?`}
          body={
            <span>
              Role <strong>{deleteRoleTarget.slug}</strong> akan dihapus permanen. Pastikan tidak ada
              anggota tim yang masih memakai role ini.
            </span>
          }
          confirmLabel="Hapus role"
          onCancel={() => setDeleteRoleTarget(null)}
          onConfirm={() => {
            const target = deleteRoleTarget;
            setDeleteRoleTarget(null);
            run(() => deleteRoleAction(target.slug));
          }}
        />
      ) : null}
    </div>
  );
}
