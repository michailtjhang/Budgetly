import { db } from "@/lib/db";
import {
  calculateDepositInterest,
  formatDateIndoShort,
  getTenorLabel,
} from "@/lib/deposit";
import type { SettledDepositInfo } from "@/lib/deposit-settlement";
import type { ExecutedAutoTransferInfo } from "@/lib/auto-transfer";

const FONNTE_API_URL = "https://api.fonnte.com/send";

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat("id-ID").format(Math.round(amount));
}

export function isFonnteConfigured(): boolean {
  return Boolean(process.env.FONNTE_TOKEN?.trim());
}

/**
 * Normalisasi nomor WhatsApp Indonesia ke format internasional tanpa `+` (contoh: 628123456789).
 * Mengembalikan null jika format tidak valid (harus 10-15 digit).
 */
export function normalizeIndoPhoneNumber(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (!digits) return null;

  let normalized = digits;
  if (normalized.startsWith("0")) {
    normalized = `62${normalized.slice(1)}`;
  } else if (normalized.startsWith("8")) {
    normalized = `62${normalized}`;
  }

  if (normalized.length < 10 || normalized.length > 15) {
    return null;
  }

  return normalized;
}

export async function sendFonnteMessage(params: {
  target: string;
  message: string;
  countryCode?: string;
}): Promise<{ ok: boolean; reason?: string }> {
  const token = process.env.FONNTE_TOKEN?.trim();
  if (!token) {
    return {
      ok: false,
      reason: "FONNTE_TOKEN belum dikonfigurasi di environment server.",
    };
  }

  const target = params.target.trim();
  if (!target) {
    return { ok: false, reason: "Nomor tujuan WhatsApp kosong." };
  }

  try {
    const body = new URLSearchParams({
      target,
      message: params.message,
      countryCode: params.countryCode ?? "62",
    });

    const res = await fetch(FONNTE_API_URL, {
      method: "POST",
      headers: {
        Authorization: token,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });

    let data: { status?: boolean; reason?: string; detail?: string } | null = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok) {
      return {
        ok: false,
        reason: data?.reason || data?.detail || `HTTP ${res.status} dari Fonnte.`,
      };
    }

    // Fonnte bisa mengembalikan HTTP 200 dengan { status: false, reason: "..." }
    if (data && data.status === false) {
      return {
        ok: false,
        reason: data.reason || data.detail || "Fonnte menolak pengiriman pesan.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("[Fonnte] Error mengirim pesan WhatsApp:", err);
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Gagal terhubung ke API Fonnte.",
    };
  }
}

export async function getWhatsappTargets(
  userId: string,
  kind: "matured" | "reminder" | "autoTransfer"
): Promise<string[]> {
  const targets = new Set<string>();

  try {
    const setting = await db.whatsappSetting.findUnique({ where: { userId } });
    if (setting && setting.active) {
      const enabled =
        kind === "matured"
          ? setting.notifyOnMatured
          : kind === "reminder"
            ? setting.notifyBeforeMatured
            : setting.notifyAutoTransfer;
      if (enabled) {
        const normalized = normalizeIndoPhoneNumber(setting.phoneNumber);
        if (normalized) targets.add(normalized);
      }
    }
  } catch {
    // ignore if table not ready yet
  }

  const envTarget = process.env.FONNTE_DEFAULT_TARGET?.trim();
  const envUserId =
    process.env.FONNTE_DEFAULT_CLERK_USER_ID?.trim() ||
    process.env.TELEGRAM_DEFAULT_CLERK_USER_ID?.trim();

  if (envTarget && (!envUserId || userId === envUserId)) {
    const normalized = normalizeIndoPhoneNumber(envTarget);
    if (normalized) targets.add(normalized);
  }

  return Array.from(targets);
}

export async function getWhatsappTargetsForDeposit(
  userId: string,
  kind: "matured" | "reminder"
): Promise<string[]> {
  return getWhatsappTargets(userId, kind);
}

export function buildDepositSettledWhatsappMessage(s: SettledDepositInfo): string {
  const tenorText = s.tenor ? getTenorLabel(s.tenor) : "-";
  const interestLine =
    s.netInterest > 0
      ? `\n📈 *Bunga Bersih:* +Rp ${formatRupiah(s.netInterest)}${s.interestRate ? ` (${s.interestRate}% p.a.)` : ""}`
      : "";

  return (
    `💰 *Deposito cair & masuk ke akun!*\n\n` +
    `🏦 *Bank Digital:* ${s.platform}\n` +
    `📝 *Nama Deposito:* ${s.name}\n` +
    `⏳ *Tenor:* ${tenorText}\n` +
    `💰 *Pokok Masuk:* +Rp ${formatRupiah(s.principalAmount)}` +
    interestLine +
    `\n💵 *Total Masuk ke ${s.payoutAccount}:* +Rp ${formatRupiah(s.totalPayout)}\n` +
    `🎯 *Tanggal Cair:* ${formatDateIndoShort(s.maturityDate)}\n\n` +
    `✅ _Saldo akun *${s.payoutAccount}* di Budgetly sudah otomatis bertambah!_`
  );
}

export function buildDepositReminderWhatsappMessage(params: {
  name: string;
  platform: string;
  amount: number;
  tenor?: string | null;
  startDate?: Date | null;
  maturityDate: Date;
  interestRate?: number | null;
  taxRate?: number | null;
  diffDays: number;
}): string {
  const statusLabel =
    params.diffDays === 0
      ? "💰 Deposito cair hari ini!"
      : params.diffDays === 1
        ? "⏰ Deposito cair besok!"
        : `🔔 Deposito cair ${params.diffDays} hari lagi`;

  const tenorText = params.tenor ? getTenorLabel(params.tenor) : "-";
  const interest = calculateDepositInterest({
    amount: params.amount,
    interestRate: params.interestRate,
    startDate: params.startDate,
    maturityDate: params.maturityDate,
    tenor: params.tenor,
    taxRate: params.taxRate,
  });

  const interestLines = interest
    ? `\n📈 *Bunga:* ${params.interestRate}% p.a. (${interest.durationDays} hr)` +
      `\n✨ *Bunga Bersih${interest.taxRate > 0 ? ` (setelah pajak ${interest.taxRate}%)` : ""}:* +Rp ${formatRupiah(interest.netInterest)}` +
      `\n💵 *Estimasi Total Cair:* Rp ${formatRupiah(interest.totalMaturityAmount)}`
    : "";

  return (
    `*${statusLabel}*\n\n` +
    `🏦 *Bank Digital:* ${params.platform}\n` +
    `📝 *Nama Deposito:* ${params.name}\n` +
    `⏳ *Tenor:* ${tenorText}\n` +
    `💰 *Pokok:* Rp ${formatRupiah(params.amount)}` +
    interestLines +
    `\n📅 *Mulai:* ${params.startDate ? formatDateIndoShort(params.startDate) : "-"}\n` +
    `🎯 *Tanggal Cair:* ${formatDateIndoShort(params.maturityDate)}\n\n` +
    `💡 _Cek aplikasi ${params.platform} jika ingin mencairkan atau mematikan perpanjangan otomatis (ARO)._`
  );
}

export async function notifyWhatsappDepositSettled(
  settled: SettledDepositInfo[]
): Promise<number> {
  if (!settled.length || !isFonnteConfigured()) return 0;

  let sentCount = 0;
  for (const s of settled) {
    try {
      const targets = await getWhatsappTargetsForDeposit(s.userId, "matured");
      if (!targets.length) continue;

      const message = buildDepositSettledWhatsappMessage(s);
      for (const target of targets) {
        const res = await sendFonnteMessage({ target, message });
        if (res.ok) {
          sentCount++;
        } else {
          console.error(
            `[Fonnte] Gagal kirim notif pencairan deposito #${s.investmentId} ke ${target}:`,
            res.reason
          );
        }
      }
    } catch (err) {
      console.error(
        `[Fonnte] Exception notif pencairan deposito #${s.investmentId}:`,
        err
      );
    }
  }

  return sentCount;
}

export function buildAutoTransferExecutedWhatsappMessage(
  t: ExecutedAutoTransferInfo
): string {
  const typeLabel =
    t.transferType === "internal" ? "Antar Akun (Internal)" : "Transfer Keluar";
  const route =
    t.transferType === "internal"
      ? `${t.fromAccount} → ${t.toAccount}`
      : `${t.fromAccount} → ${t.toAccount} (${t.category})`;

  return (
    `💸 *Auto Transfer Berhasil Dicatat!*\n\n` +
    `📌 *Nama:* ${t.name}\n` +
    `🔄 *Transfer:* ${route}\n` +
    `💰 *Nominal:* Rp ${formatRupiah(t.amount)}\n` +
    `🏷️ *Tipe:* ${typeLabel}\n` +
    `📅 *Jadwal:* Tgl ${t.dayOfMonth} (Periode ${t.periodKey})\n\n` +
    `✅ _Saldo akun di Budgetly sudah otomatis diperbarui!_`
  );
}

export function buildAutoTransferReminderWhatsappMessage(params: {
  name: string;
  fromAccount: string;
  toAccount: string;
  amount: number;
  dayOfMonth: number;
  transferType?: string | null;
}): string {
  const typeLabel =
    params.transferType === "external" ? "Transfer Keluar" : "Antar Akun";

  return (
    `🔔 *Pengingat Auto Transfer Besok!*\n\n` +
    `📌 *Nama:* ${params.name}\n` +
    `🔄 *Transfer:* ${params.fromAccount} → ${params.toAccount}\n` +
    `💰 *Nominal:* Rp ${formatRupiah(params.amount)}\n` +
    `🏷️ *Tipe:* ${typeLabel}\n` +
    `📅 *Jadwal:* Setiap tanggal ${params.dayOfMonth}\n\n` +
    `💡 _Pastikan saldo *${params.fromAccount}* mencukupi & lakukan transfer di aplikasi bank jika diperlukan._`
  );
}

export async function notifyWhatsappAutoTransferExecuted(
  executed: ExecutedAutoTransferInfo[]
): Promise<number> {
  if (!executed.length || !isFonnteConfigured()) return 0;

  let sentCount = 0;
  for (const t of executed) {
    try {
      const targets = await getWhatsappTargets(t.userId, "autoTransfer");
      if (!targets.length) continue;

      const message = buildAutoTransferExecutedWhatsappMessage(t);
      for (const target of targets) {
        const res = await sendFonnteMessage({ target, message });
        if (res.ok) {
          sentCount++;
        } else {
          console.error(
            `[Fonnte] Gagal kirim notif auto-transfer #${t.scheduleId} ke ${target}:`,
            res.reason
          );
        }
      }
    } catch (err) {
      console.error(
        `[Fonnte] Exception notif auto-transfer #${t.scheduleId}:`,
        err
      );
    }
  }

  return sentCount;
}
