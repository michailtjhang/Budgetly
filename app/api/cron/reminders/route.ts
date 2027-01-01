import { NextResponse } from "next/server";
import { sendNotification, setVapidDetails } from "web-push";
import { db } from "@/lib/db";
import { calculateDepositInterest, formatDateIndoShort, getTenorLabel, getTodayWibUtc } from "@/lib/deposit";
import { settleMaturedDeposits } from "@/lib/deposit-settlement";
import { applyAccountRules } from "@/lib/account-rules";
import { executeDueAutoTransfers } from "@/lib/auto-transfer";
import {
  buildAutoTransferReminderWhatsappMessage,
  buildDepositReminderWhatsappMessage,
  getWhatsappTargets,
  getWhatsappTargetsForDeposit,
  isFonnteConfigured,
  notifyWhatsappAutoTransferExecuted,
  notifyWhatsappDepositSettled,
  sendFonnteMessage,
} from "@/lib/fonnte";

export const dynamic = "force-dynamic";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_TELEGRAM_ID = process.env.TELEGRAM_ALLOWED_USER_ID;
const DEFAULT_CLERK_USER_ID = process.env.TELEGRAM_DEFAULT_CLERK_USER_ID;

function formatRupiah(amount: number): string {
  return new Intl.NumberFormat("id-ID").format(amount);
}

async function sendTelegramAlert(chatId: string, htmlText: string): Promise<boolean> {
  if (!BOT_TOKEN || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: "HTML",
      }),
    });
    return res.ok;
  } catch (err) {
    console.error("[Cron] Telegram alert error:", err);
    return false;
  }
}

async function getTelegramIdsForUser(userId: string): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const rows = await db.telegramUser.findMany({ where: { clerkUserId: userId } });
    for (const r of rows) {
      if (r.telegramId) ids.add(r.telegramId);
    }
  } catch {
    // ignore if table not ready
  }
  if (ALLOWED_TELEGRAM_ID && DEFAULT_CLERK_USER_ID && userId === DEFAULT_CLERK_USER_ID) {
    ids.add(ALLOWED_TELEGRAM_ID.trim());
  }
  return Array.from(ids);
}

async function sendPushToUser(userId: string, payload: string, canPush: boolean): Promise<number> {
  if (!canPush) return 0;
  const subs = await db.pushSubscription.findMany({ where: { userId } });
  let count = 0;
  for (const sub of subs) {
    try {
      await sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload
      );
      count++;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await db.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
      }
    }
  }
  return count;
}

// Dipanggil harian oleh Vercel Cron (lihat vercel.json). Dilindungi CRON_SECRET.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const canPush = Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
  if (canPush) {
    setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:admin@budgetly.app",
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!
    );
  }

  // Tanggal hari ini dalam WIB (UTC midnight)
  const todayWibUtc = getTodayWibUtc();
  const tomorrowUtc = new Date(todayWibUtc.getTime() + 86400_000);
  const tomorrowYear = tomorrowUtc.getUTCFullYear();
  const tomorrowMonth = tomorrowUtc.getUTCMonth() + 1;
  const tomorrowDay = tomorrowUtc.getUTCDate();
  const tomorrowPeriodKey = `${tomorrowYear}-${String(tomorrowMonth).padStart(2, "0")}`;
  const lastDayOfTomorrowMonth = new Date(
    Date.UTC(tomorrowYear, tomorrowMonth, 0)
  ).getUTCDate();

  // 1a) Eksekusi Auto Transfer yang jatuh tempo hari ini (<= today WIB)
  const executedTransfers = await executeDueAutoTransfers();
  let schedulePushSent = 0;
  let scheduleTeleSent = 0;
  let scheduleWaSent = await notifyWhatsappAutoTransferExecuted(executedTransfers);

  for (const t of executedTransfers) {
    const title = "💸 Auto Transfer berhasil!";
    const body = `${t.name}: ${t.fromAccount} → ${t.toAccount} • Rp ${formatRupiah(t.amount)} (${t.periodKey})`;

    schedulePushSent += await sendPushToUser(
      t.userId,
      JSON.stringify({
        title,
        body,
        url: "/dashboard",
        tag: `auto-tf-${t.scheduleId}-${t.periodKey}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(t.userId);
    const typeLabel =
      t.transferType === "internal" ? "Antar Akun (Internal)" : "Transfer Keluar";
    const teleText =
      `<b>💸 Auto Transfer Berhasil Dicatat!</b>\n\n` +
      `📌 <b>${t.name}</b>\n` +
      `🔄 ${t.fromAccount} → ${t.toAccount}\n` +
      `💰 <code>Rp ${formatRupiah(t.amount)}</code>\n` +
      `🏷️ <b>Tipe:</b> ${typeLabel}\n` +
      `📅 <b>Jadwal:</b> Tgl ${t.dayOfMonth} (${t.periodKey})\n\n` +
      `✅ <i>Saldo akun di Budgetly sudah otomatis diperbarui.</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) scheduleTeleSent++;
    }
  }

  // 1b) Pengingat H-1 (Auto Transfer besok)
  const candidateTomorrow = await db.schedule.findMany({
    where: {
      active: true,
      OR: [{ lastRunPeriod: null }, { lastRunPeriod: { not: tomorrowPeriodKey } }],
    },
  });
  const tomorrowSchedules = candidateTomorrow.filter((s) => {
    const effectiveDay = Math.min(Math.max(1, s.dayOfMonth), lastDayOfTomorrowMonth);
    return effectiveDay === tomorrowDay;
  });

  for (const s of tomorrowSchedules) {
    const title = "🔔 Pengingat Auto TF besok";
    const body = `${s.name}: ${s.fromAccount} → ${s.toAccount} • Rp ${formatRupiah(s.amount)}`;

    schedulePushSent += await sendPushToUser(
      s.userId,
      JSON.stringify({
        title,
        body,
        url: "/dashboard",
        tag: `schedule-${s.id}-h1-${tomorrowPeriodKey}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(s.userId);
    const teleText =
      `<b>${title}</b>\n\n` +
      `📌 <b>${s.name}</b>\n` +
      `🔄 ${s.fromAccount} → ${s.toAccount}\n` +
      `💰 <code>Rp ${formatRupiah(s.amount)}</code>\n` +
      `📅 <b>Jadwal:</b> Setiap tanggal ${s.dayOfMonth}\n\n` +
      `💡 <i>Pastikan saldo ${s.fromAccount} mencukupi besok.</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) scheduleTeleSent++;
    }

    const waTargets = await getWhatsappTargets(s.userId, "autoTransfer");
    if (waTargets.length > 0 && isFonnteConfigured()) {
      const waMessage = buildAutoTransferReminderWhatsappMessage({
        name: s.name,
        fromAccount: s.fromAccount,
        toAccount: s.toAccount,
        amount: s.amount,
        dayOfMonth: s.dayOfMonth,
        transferType: s.transferType,
      });
      for (const target of waTargets) {
        const waRes = await sendFonnteMessage({ target, message: waMessage });
        if (waRes.ok) scheduleWaSent++;
      }
    }
  }

  // 2) Otomatis cairkan deposito yang sudah jatuh tempo (<= hari ini WIB) & kirim notif
  const settledDeposits = await settleMaturedDeposits();
  let depositPushSent = 0;
  let depositTeleSent = 0;
  let depositWaSent = await notifyWhatsappDepositSettled(settledDeposits);
  let depositMatched = 0;

  for (const s of settledDeposits) {
    depositMatched++;
    const tenorText = s.tenor ? getTenorLabel(s.tenor) : "-";
    const title = "💰 Deposito cair & masuk ke akun!";
    const body = s.netInterest > 0
      ? `${s.name} (${s.platform} • ${tenorText}) • +Rp ${formatRupiah(s.totalPayout)} masuk ke ${s.payoutAccount} (bunga bersih +Rp ${formatRupiah(s.netInterest)})`
      : `${s.name} (${s.platform} • ${tenorText}) • +Rp ${formatRupiah(s.principalAmount)} masuk kembali ke ${s.payoutAccount}`;

    depositPushSent += await sendPushToUser(
      s.userId,
      JSON.stringify({
        title,
        body,
        url: "/dashboard",
        tag: `deposit-settled-${s.investmentId}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(s.userId);
    const interestLines = s.netInterest > 0
      ? `📈 <b>Bunga Bersih:</b> <code>+Rp ${formatRupiah(s.netInterest)}</code>${s.interestRate ? ` (${s.interestRate}% p.a.)` : ""}\n`
      : "";
    const teleText =
      `<b>${title}</b>\n\n` +
      `🏦 <b>Bank Digital:</b> ${s.platform}\n` +
      `📝 <b>Nama Deposito:</b> ${s.name}\n` +
      `⏳ <b>Tenor:</b> ${tenorText}\n` +
      `💰 <b>Pokok Masuk:</b> <code>+Rp ${formatRupiah(s.principalAmount)}</code>\n` +
      interestLines +
      `💵 <b>Total Masuk ke ${s.payoutAccount}:</b> <code>+Rp ${formatRupiah(s.totalPayout)}</code>\n` +
      `🎯 <b>Tanggal Cair:</b> <b>${formatDateIndoShort(s.maturityDate)}</b>\n\n` +
      `✅ <i>Saldo akun <b>${s.payoutAccount}</b> di Budgetly sudah otomatis bertambah!</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) depositTeleSent++;
    }
  }

  // 3) Pengingat Deposito Akan Cair (H-3 & H-1 WIB)
  const targetOffsets = [1, 3];
  const dayStart = new Date(todayWibUtc.getTime() + 86400_000);
  const dayEnd = new Date(todayWibUtc.getTime() + 4 * 86400_000); // eksklusif sampai akhir H+3

  const deposits = await db.investment.findMany({
    where: {
      type: "Deposito",
      maturedAt: null,
      maturityDate: { gte: dayStart, lt: dayEnd },
    },
  });

  for (const d of deposits) {
    if (!d.maturityDate) continue;
    const maturityUtc = new Date(
      Date.UTC(
        d.maturityDate.getUTCFullYear(),
        d.maturityDate.getUTCMonth(),
        d.maturityDate.getUTCDate()
      )
    );
    const diffDays = Math.round((maturityUtc.getTime() - todayWibUtc.getTime()) / 86400_000);
    if (!targetOffsets.includes(diffDays)) continue;
    depositMatched++;

    const statusLabel =
      diffDays === 0
        ? "💰 Deposito cair hari ini!"
        : diffDays === 1
          ? "⏰ Deposito cair besok!"
          : `🔔 Deposito cair ${diffDays} hari lagi`;

    const tenorText = d.tenor ? getTenorLabel(d.tenor) : "-";
    const interest = calculateDepositInterest({
      amount: d.amount,
      interestRate: d.interestRate,
      startDate: d.startDate,
      maturityDate: d.maturityDate,
      tenor: d.tenor,
      taxRate: d.taxRate,
    });
    const body = interest
      ? `${d.name} (${d.platform} • ${tenorText}) • Total cair Rp ${formatRupiah(interest.totalMaturityAmount)} (bunga bersih +Rp ${formatRupiah(interest.netInterest)})`
      : `${d.name} (${d.platform} • ${tenorText}) • Rp ${formatRupiah(d.amount)} • Cair ${formatDateIndoShort(d.maturityDate)}`;

    depositPushSent += await sendPushToUser(
      d.userId,
      JSON.stringify({
        title: statusLabel,
        body,
        url: "/dashboard",
        tag: `deposit-${d.id}-d${diffDays}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(d.userId);
    const interestLines = interest
      ? `📈 <b>Bunga:</b> ${d.interestRate}% p.a. (${interest.durationDays} hr)\n` +
        `✨ <b>Bunga Bersih${interest.taxRate > 0 ? ` (setelah pajak ${interest.taxRate}%)` : ""}:</b> <code>+Rp ${formatRupiah(interest.netInterest)}</code>\n` +
        `💵 <b>Estimasi Total Cair:</b> <code>Rp ${formatRupiah(interest.totalMaturityAmount)}</code>\n`
      : "";
    const teleText =
      `<b>${statusLabel}</b>\n\n` +
      `🏦 <b>Bank Digital:</b> ${d.platform}\n` +
      `📝 <b>Nama Deposito:</b> ${d.name}\n` +
      `⏳ <b>Tenor:</b> ${tenorText}\n` +
      `💰 <b>Pokok:</b> <code>Rp ${formatRupiah(d.amount)}</code>\n` +
      interestLines +
      `📅 <b>Mulai:</b> ${d.startDate ? formatDateIndoShort(d.startDate) : "-"}\n` +
      `🎯 <b>Tanggal Cair:</b> <b>${formatDateIndoShort(d.maturityDate)}</b>\n\n` +
      `💡 <i>Cek aplikasi ${d.platform} jika ingin mencairkan atau mematikan perpanjangan otomatis (ARO).</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) depositTeleSent++;
    }

    const waTargets = await getWhatsappTargetsForDeposit(d.userId, "reminder");
    if (waTargets.length > 0 && isFonnteConfigured()) {
      const waMessage = buildDepositReminderWhatsappMessage({
        name: d.name,
        platform: d.platform,
        amount: d.amount,
        tenor: d.tenor,
        startDate: d.startDate,
        maturityDate: d.maturityDate,
        interestRate: d.interestRate,
        taxRate: d.taxRate,
        diffDays,
      });
      for (const target of waTargets) {
        const waRes = await sendFonnteMessage({ target, message: waMessage });
        if (waRes.ok) depositWaSent++;
      }
    }
  }

  // 4) Jalankan aturan bunga tabungan bank digital & biaya admin bulanan akun
  const appliedAccountRules = await applyAccountRules();
  let accountRulePushSent = 0;
  let accountRuleTeleSent = 0;

  for (const r of appliedAccountRules) {
    const isInterest = r.interestAdded > 0 && r.adminDeducted === 0;
    const title = isInterest
      ? `🌱 Bunga tabungan ${r.accountName} masuk!`
      : r.adminDeducted > 0 && r.interestAdded === 0
        ? `💸 Biaya admin ${r.accountName} terpotong`
        : `🏦 Pembaruan bulanan ${r.accountName}`;

    const parts: string[] = [];
    if (r.interestAdded > 0) parts.push(`Bunga +Rp ${formatRupiah(r.interestAdded)}`);
    if (r.adminDeducted > 0) parts.push(`Admin -Rp ${formatRupiah(r.adminDeducted)}`);
    const body = `${r.accountName} (${r.periodKey}) • ${parts.join(" • ")}`;

    accountRulePushSent += await sendPushToUser(
      r.userId,
      JSON.stringify({
        title,
        body,
        url: "/dashboard",
        tag: `account-rule-${r.settingId}-${r.periodKey}`,
      }),
      canPush
    );

    const teleIds = await getTelegramIdsForUser(r.userId);
    const teleText =
      `<b>${title}</b>\n\n` +
      `🏦 <b>Akun:</b> ${r.accountName}\n` +
      (r.interestAdded > 0 ? `🌱 <b>Bunga Bersih (${r.interestRate}% p.a.):</b> <code>+Rp ${formatRupiah(r.interestAdded)}</code>\n` : "") +
      (r.adminDeducted > 0 ? `💸 <b>Biaya Admin:</b> <code>-Rp ${formatRupiah(r.adminDeducted)}</code>\n` : "") +
      `📅 <b>Periode:</b> ${r.periodKey} (tgl ${r.billingDay})\n\n` +
      `✅ <i>Saldo akun <b>${r.accountName}</b> di Budgetly sudah otomatis diperbarui.</i>`;
    for (const tid of teleIds) {
      if (await sendTelegramAlert(tid, teleText)) accountRuleTeleSent++;
    }
  }

  return NextResponse.json({
    schedules: executedTransfers.length + tomorrowSchedules.length,
    autoTransfersExecuted: executedTransfers.length,
    scheduleReminders: tomorrowSchedules.length,
    schedulePushSent,
    scheduleTeleSent,
    scheduleWaSent,
    deposits: depositMatched,
    depositPushSent,
    depositTeleSent,
    depositWaSent,
    accountRulesApplied: appliedAccountRules.length,
    accountRulePushSent,
    accountRuleTeleSent,
    pushEnabled: canPush,
    telegramEnabled: Boolean(BOT_TOKEN),
    whatsappEnabled: isFonnteConfigured(),
  });
}
